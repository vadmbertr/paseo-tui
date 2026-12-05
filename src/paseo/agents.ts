/**
 * Maps Paseo's provider-specific `modeId` + `options` into OpenCode's logical `Agent`
 * abstraction (`Orchestrator`, `Build`, `Plan`, or native OpenCode agents) so sessions
 * never expose raw harness permission modes (`bypassPermissions`, `auto-approve`, etc.)
 * as agents.
 */
import type { PaseoAgent } from "@getpaseo/client";

export interface LogicalAgent {
  id: string;
  label: string;
  description?: string;
}

export interface AgentModeRuntime {
  setMode(agentId: string, modeId: string): Promise<unknown>;
  setOptions?(agentId: string, patch: Record<string, unknown>): Promise<unknown>;
}

const PRETTY_LABELS: Record<string, string> = {
  orchestrator: "Orchestrator",
  router: "Orchestrator",
  build: "Build",
  plan: "Plan",
};

export function prettyAgentLabel(id: string, fallback?: string): string {
  const key = id.toLowerCase();
  if (PRETTY_LABELS[key]) return PRETTY_LABELS[key]!;
  if (fallback && fallback !== id) return fallback;
  return id.charAt(0).toUpperCase() + id.slice(1);
}

const ROUTER_AGENTS: LogicalAgent[] = [
  { id: "orchestrator", label: "Orchestrator", description: "Plan and coordinate scoped work across specialist subagents." },
  { id: "build", label: "Build", description: "Implement changes directly on the resilient fallback chain." },
  { id: "plan", label: "Plan", description: "Inspect and plan in read-only mode." },
];

const DIRECT_BUILD: LogicalAgent = {
  id: "build",
  label: "Build",
  description: "Read, edit files, and run commands in this workspace.",
};

const DIRECT_PLAN: LogicalAgent = {
  id: "plan",
  label: "Plan",
  description: "Inspect and plan in read-only mode without modifying files.",
};

function isOrchestratorTagged(agent: PaseoAgent): boolean {
  return agent.labels?.["paseo.router-role"] === "orchestrator"
    || agent.labels?.["paseo.agent-role"] === "orchestrator";
}

/** Logical OpenCode agents selectable on this session via Shift+Tab or /agents. */
export function availableAgents(agent: PaseoAgent | undefined): LogicalAgent[] {
  if (!agent) return [];
  const modes = agent.availableModes ?? [];

  if (agent.provider === "router") {
    const legacyOnly = modes.some((m) => m.id === "router") && !modes.some((m) => m.id === "orchestrator");
    if (legacyOnly) {
      return [
        { id: "router", label: "Orchestrator", description: ROUTER_AGENTS[0]!.description },
        { id: "plan", label: "Plan", description: ROUTER_AGENTS[2]!.description },
      ];
    }
    if (modes.length > 0) {
      return modes.map((m) => ({
        id: m.id,
        label: prettyAgentLabel(m.id, m.label),
        description: m.description,
      }));
    }
    return ROUTER_AGENTS;
  }

  if (agent.provider === "opencode") {
    if (modes.length > 0) {
      return modes.map((m) => ({
        id: m.id,
        label: prettyAgentLabel(m.id, m.label),
        description: m.description,
      }));
    }
    return ROUTER_AGENTS;
  }

  if (["claude", "codex", "antigravity", "vibe"].includes(agent.provider)) {
    const list: LogicalAgent[] = [];
    if (isOrchestratorTagged(agent)) {
      list.push({ id: "orchestrator", label: "Orchestrator", description: "Coordinate scoped work across specialist subagents." });
    }
    list.push(DIRECT_BUILD, DIRECT_PLAN);
    return list;
  }

  return modes.map((m) => ({ id: m.id, label: m.label || m.id, description: m.description }));
}

/** The active logical OpenCode agent on this session. */
export function currentAgent(agent: PaseoAgent | undefined): LogicalAgent | null {
  if (!agent) return null;
  const list = availableAgents(agent);
  const mode = agent.currentModeId;
  const opts = (agent.options ?? {}) as Record<string, unknown>;

  if (agent.provider === "router") {
    if (mode === "plan") return list.find((a) => a.id === "plan") ?? { id: "plan", label: "Plan" };
    if (mode === "build") return list.find((a) => a.id === "build") ?? { id: "build", label: "Build" };
    return list[0] ?? { id: "orchestrator", label: "Orchestrator" };
  }

  if (!mode && !agent.options && !isOrchestratorTagged(agent)) return null;

  if (agent.provider === "opencode") {
    if (!mode) return list[0] ?? { id: "build", label: "Build" };
    return list.find((a) => a.id === mode) ?? { id: mode, label: prettyAgentLabel(mode) };
  }

  if (agent.provider === "claude" || agent.provider === "antigravity") {
    if (mode === "plan") return DIRECT_PLAN;
    return isOrchestratorTagged(agent) ? list[0]! : DIRECT_BUILD;
  }

  if (agent.provider === "codex") {
    if (opts.plan_mode === true || mode === "plan") return DIRECT_PLAN;
    return isOrchestratorTagged(agent) ? list[0]! : DIRECT_BUILD;
  }

  if (agent.provider === "vibe") {
    if (mode === "ask" || mode === "plan") return DIRECT_PLAN;
    return isOrchestratorTagged(agent) ? list[0]! : DIRECT_BUILD;
  }

  if (!mode) return null;
  return list.find((a) => a.id === mode) ?? { id: mode, label: mode };
}

/** Switches the session's logical agent while preserving its current permission level where supported. */
export async function switchAgent(runtime: AgentModeRuntime, agent: PaseoAgent, targetId: string): Promise<void> {
  const opts = (agent.options ?? {}) as Record<string, unknown>;

  if (agent.provider === "router" || agent.provider === "opencode") {
    await runtime.setMode(agent.id, targetId);
    return;
  }

  if (agent.provider === "claude") {
    if (targetId === "plan") {
      await runtime.setMode(agent.id, "plan");
    } else {
      const full = agent.currentModeId === "bypassPermissions";
      await runtime.setMode(agent.id, full ? "bypassPermissions" : "default");
    }
    return;
  }

  if (agent.provider === "antigravity") {
    if (targetId === "plan") {
      await runtime.setMode(agent.id, "plan");
    } else {
      const full = agent.currentModeId === "full-access";
      await runtime.setMode(agent.id, full ? "full-access" : "default");
    }
    return;
  }

  if (agent.provider === "codex") {
    if (targetId === "plan") {
      await runtime.setMode(agent.id, "auto");
      await runtime.setOptions?.(agent.id, { plan_mode: true, sandbox_mode: "read-only" });
    } else {
      const full = agent.currentModeId === "full-access" || opts.sandbox_mode === "danger-full-access";
      await runtime.setMode(agent.id, full ? "full-access" : "auto");
      await runtime.setOptions?.(agent.id, { plan_mode: false, sandbox_mode: full ? "danger-full-access" : "workspace-write" });
    }
    return;
  }

  if (agent.provider === "vibe") {
    if (targetId === "plan") {
      await runtime.setMode(agent.id, "ask");
      await runtime.setOptions?.(agent.id, { auto_accept: false });
    } else {
      const full = agent.currentModeId === "auto-approve" && opts.auto_accept !== false;
      await runtime.setMode(agent.id, full ? "auto-approve" : "accept-edits");
      await runtime.setOptions?.(agent.id, { auto_accept: full });
    }
    return;
  }

  await runtime.setMode(agent.id, targetId);
}
