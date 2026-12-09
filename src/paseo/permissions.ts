/**
 * Independent session permission level (`ask` vs `full-access`) across every Paseo
 * harness (`router`, `opencode`, `claude`, `codex`, `antigravity`, `vibe`), decoupled
 * from the active OpenCode agent (`Orchestrator`, `Build`, `Plan`).
 */
import type { PaseoAgent } from "@getpaseo/client";
import { currentAgent } from "./agents";

export type PermissionLevel = "ask" | "full-access";

export interface PermissionChoice {
  id: PermissionLevel;
  label: string;
  description: string;
}

export const PERMISSION_CHOICES: PermissionChoice[] = [
  {
    id: "full-access",
    label: "Full access",
    description: "Run tools, edits, and commands automatically without approval prompts.",
  },
  {
    id: "ask",
    label: "Ask",
    description: "Ask for approval before running commands or edits outside read-only access.",
  },
];

export interface PermissionRuntime {
  setMode(agentId: string, modeId: string): Promise<unknown>;
  setOptions(agentId: string, patch: Record<string, unknown>): Promise<unknown>;
  configureRouter(agentId: string, patch: { permissions?: PermissionLevel; thinkingOptionId?: string | null }): Promise<unknown>;
}

/** Reads the effective permission level of an active session. */
export function currentPermissions(agent: PaseoAgent | undefined): PermissionLevel {
  if (!agent) return "ask";
  const role = currentAgent(agent);
  if (role?.id === "plan") return "ask";

  const opts = (agent.options ?? {}) as Record<string, unknown>;

  if (agent.provider === "router") {
    const metric = agent.sessionMetrics?.find((m) => m.label === "Permissions")?.value;
    if (metric === "ask" || metric === "full-access") return metric;
    const persisted = (agent.persistence?.metadata?.pluginProviderPersistence as { data?: { permissions?: string } } | undefined)?.data?.permissions;
    if (persisted === "ask" || persisted === "full-access") return persisted;
    return "full-access";
  }

  if (agent.provider === "opencode") {
    return opts.auto_accept === true ? "full-access" : "ask";
  }

  if (agent.provider === "claude") {
    return agent.currentModeId === "bypassPermissions" ? "full-access" : "ask";
  }

  if (agent.provider === "codex") {
    return agent.currentModeId === "full-access" || opts.sandbox_mode === "danger-full-access"
      ? "full-access"
      : "ask";
  }

  if (agent.provider === "antigravity") {
    return agent.currentModeId === "full-access" ? "full-access" : "ask";
  }

  if (agent.provider === "vibe") {
    return agent.currentModeId === "auto-approve" && opts.auto_accept !== false
      ? "full-access"
      : "ask";
  }

  const modeEntry = agent.availableModes?.find((m) => m.id === agent.currentModeId) as { isUnattended?: boolean } | undefined;
  return modeEntry?.isUnattended ? "full-access" : "ask";
}

export function permissionLabel(level: PermissionLevel): string {
  return level === "full-access" ? "Full access" : "Ask";
}

/** Switches `ask` <-> `full-access` without changing the session's logical Agent. */
export async function setPermissions(runtime: PermissionRuntime, agent: PaseoAgent, level: PermissionLevel): Promise<void> {
  const role = currentAgent(agent);
  if (role?.id === "plan" && level === "full-access") {
    throw new Error("Plan agent is read-only; switch to Build or Orchestrator for full access.");
  }

  if (agent.provider === "router") {
    await runtime.configureRouter(agent.id, { permissions: level });
    return;
  }

  if (agent.provider === "opencode") {
    await runtime.setOptions(agent.id, { auto_accept: level === "full-access" });
    return;
  }

  if (agent.provider === "claude") {
    await runtime.setMode(agent.id, level === "full-access" ? "bypassPermissions" : "default");
    return;
  }

  if (agent.provider === "codex") {
    const full = level === "full-access";
    await runtime.setMode(agent.id, full ? "full-access" : "auto");
    await runtime.setOptions(agent.id, {
      plan_mode: false,
      sandbox_mode: full ? "danger-full-access" : "workspace-write",
    });
    return;
  }

  if (agent.provider === "antigravity") {
    await runtime.setMode(agent.id, level === "full-access" ? "full-access" : "default");
    return;
  }

  if (agent.provider === "vibe") {
    const full = level === "full-access";
    await runtime.setMode(agent.id, full ? "auto-approve" : "accept-edits");
    await runtime.setOptions(agent.id, { auto_accept: full });
    return;
  }

  throw new Error(`Provider ${agent.provider} does not expose independent permission switching.`);
}
