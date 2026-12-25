/** Inline tool permissions for the active session and its visible subagents. */
import { TextAttributes } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useEffect, useState } from "react";
import { visibleChildren } from "../../paseo/session-family";
import type { AgentPermissionRequest, AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import { useApp, useSession } from "../../stores/context";
import type { SessionState } from "../../stores/session";
import { useTheme } from "../../theme/theme";
import { truncate } from "../text";

/** True for structured questions or ACP multi-option choosers (>= 2 allow actions). */
export function isInteractiveQuestionRequest(request: { kind?: string; actions?: { behavior?: string }[] }): boolean {
  if (request.kind === "question") return true;
  return (request.actions?.filter((a) => a.behavior === "allow").length ?? 0) >= 2;
}

export interface InlineRequest {
  agentId: string;
  agentTitle: string;
  request: AgentPermissionRequest;
}

/** Pending requests on the open session and its visible subagents, session first. */
export function pendingRequests(host: SessionState["hosts"][string] | undefined, activeAgentId: string | undefined): InlineRequest[] {
  if (!host || !activeAgentId) return [];
  const active = host.agents[activeAgentId];
  return [...(active && !active.archivedAt ? [active] : []), ...visibleChildren(host, activeAgentId)]
    .flatMap((a) => (a.pendingPermissions ?? []).map((request) => ({
      agentId: a.id,
      agentTitle: a.title || "Untitled agent",
      request: request as AgentPermissionRequest,
    })));
}

type Choice = { label: string; behavior: "allow" | "deny"; id?: string };

/** The rows a permission request offers: its own actions, or plain Allow / Deny. */
function permissionChoices(r: AgentPermissionRequest): Choice[] {
  const acts = (r.actions ?? []) as { id: string; label: string; behavior: string }[];
  if (acts.length) return acts.map((a) => ({ id: a.id, label: a.label, behavior: a.behavior === "deny" ? "deny" : "allow" }));
  return [{ label: "Allow", behavior: "allow" }, { label: "Deny", behavior: "deny" }];
}

export function InlinePrompt({ agentId, width, onHeight }: { agentId: string; width: number; onHeight?: (h: number) => void }) {
  const t = useTheme();
  const { ui, runtimes } = useApp();
  const host = useSession((s) => (s.activeHostId ? s.hosts[s.activeHostId] : undefined));
  const pending = pendingRequests(host, agentId).filter((r) => !isInteractiveQuestionRequest(r.request));
  const [index, setIndex] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cur = pending[Math.min(index, pending.length - 1)];
  const requestKey = cur ? JSON.stringify([cur.agentId, cur.request.id]) : undefined;
  useEffect(() => {
    setCursor(0);
    setError(null);
  }, [requestKey]);

  const respond = async (response: AgentPermissionResponse, label: string) => {
    if (!cur || busy) return;
    setBusy(true);
    setError(null);
    try {
      await runtimes.get(host!.config.id)!.respondToPermission(cur.agentId, cur.request.id, response);
      ui.actions.toast(`${label}: ${cur.request.title || cur.request.name}`, response.behavior === "allow" ? "success" : "info");
    } catch (err) {
      const message = String(err instanceof Error ? err.message : err);
      setError(message);
      ui.actions.toast(message, "error");
    } finally {
      setBusy(false);
    }
  };

  const choices = cur ? permissionChoices(cur.request) : [];

  useKeyboard((k) => {
    if (busy || !cur || ui.getState().modal) return;
    if (pending.length > 1) {
      if (k.name === "left" || k.name === "h") return setIndex((i) => Math.max(0, i - 1));
      if (k.name === "right" || k.name === "l" || k.name === "tab") return setIndex((i) => Math.min(pending.length - 1, i + 1));
    }
    if (k.name === "up" || k.name === "k") return setCursor((c) => Math.max(0, c - 1));
    if (k.name === "down" || k.name === "j" || k.name === "tab") return setCursor((c) => Math.min(choices.length - 1, c + 1));
    if (k.name === "return" || k.name === "enter") {
      const c = choices[cursor];
      if (!c) return;
      return void respond({ behavior: c.behavior, ...(c.id ? { selectedActionId: c.id } : {}) } as AgentPermissionResponse, c.label);
    }
  });

  const inner = Math.max(10, width - 4);

  const lines: React.ReactNode[] = [];
  if (cur) lines.push(
    <text key="head" wrapMode="none">
      <span fg={t.warning} attributes={TextAttributes.BOLD}>{"⚠ "}</span>
      <span fg={t.text} attributes={TextAttributes.BOLD}>{truncate(`from ${cur.agentTitle}: ${cur.request.title || `${cur.request.name ?? "a tool"} wants to run`}`, inner)}</span>
    </text>,
  );
  choices.forEach((c, i) => {
    const on = cursor === i;
    lines.push(
      <box key={`c${i}`} height={1} backgroundColor={on ? t.element : undefined}>
        <text wrapMode="none">
          <span fg={on ? t.accent : t.subtle}>{on ? "▌" : "  "}</span>
          <span fg={c.behavior === "allow" ? t.success : t.error} attributes={on ? TextAttributes.BOLD : undefined}>{truncate(c.label, inner - 4)}</span>
        </text>
      </box>,
    );
  });
  if (cur) lines.push(
    <text key="foot" wrapMode="none" fg={t.subtle}>
      {truncate([
        "↑↓ select · ⏎ confirm",
        pending.length > 1 ? `←→ ${index + 1}/${pending.length}` : "",
        "esc later",
        error ?? "",
      ].filter(Boolean).join("  ·  "), inner)}
    </text>,
  );

  // Reserve space in the conversation pane for this prompt.
  useEffect(() => {
    onHeight?.(lines.length);
  }, [lines.length, onHeight]);

  return <box flexDirection="column" flexShrink={0}>{lines}</box>;
}
