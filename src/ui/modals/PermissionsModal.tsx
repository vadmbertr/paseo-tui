import { visibleChildren } from "../../paseo/session-family";
import { TextAttributes } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useState } from "react";
import type { AgentPermissionRequest, AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import { selection } from "../../keyboard/commands";
import { currentAgent } from "../../paseo/agents";
import { currentPermissions, PERMISSION_CHOICES, permissionLabel, setPermissions, type PermissionLevel } from "../../paseo/permissions";
import { useApp, useSession, useUi } from "../../stores/context";
import { useTheme } from "../../theme/theme";
import { toolBody, toolSummary } from "../agent/tool-format";
import { truncate } from "../text";
import { Overlay, overlayInner } from "./Overlay";
import { SelectList, type ListItem } from "./SelectList";
import { parseQuestions } from "./question-model";
import { QuestionForm } from "./QuestionForm";

interface Pending {
  agentId: string;
  agentTitle: string;
  request: AgentPermissionRequest;
}

/**
 * Pending permission / question approvals when any session is waiting; otherwise an
 * explicit session permission-level picker (`Full access` vs `Ask`) decoupled from Agent.
 */
export function PermissionsModal() {
  const t = useTheme();
  const { ui, store, runtimes } = useApp();
  const { width } = useTerminalDimensions();
  const modal = useUi((s) => s.modal);
  const hostId = useSession((s) => s.activeHostId);
  const host = useSession((s) => (hostId ? s.hosts[hostId] : undefined));
  const agents = host?.agents ?? {};
  const pending: Pending[] = Object.values(agents).flatMap((a) =>
    (a.pendingPermissions ?? []).map((request) => ({ agentId: a.id, agentTitle: a.title || "Untitled session", request: request as AgentPermissionRequest })),
  );
  const sel = selection({ ui, store });
  const active = sel.agentId;
  const childIds = new Set(visibleChildren(host, active).map((a) => a.id));
  const order = (id: string) => id === active ? 0 : childIds.has(id) ? 1 : 2;
  const requested = (p: Pending) => modal?.kind === "permissions" && modal.agentId === p.agentId && modal.requestId === p.request.id;
  pending.sort((a, b) => Number(requested(b)) - Number(requested(a)) || order(a.agentId) - order(b.agentId));
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cur = pending[Math.min(index, pending.length - 1)];
  // An agent's question gets a form of its own; anything unparseable falls back to allow/deny.
  const questions = cur?.request.kind === "question" ? parseQuestions(cur.request.input) : null;

  const respond = async (response: AgentPermissionResponse, label: string) => {
    if (!cur || !hostId || busy) return;
    setBusy(true);
    setError(null);
    try {
      await runtimes.get(hostId)!.respondToPermission(cur.agentId, cur.request.id, response);
      ui.actions.toast(`${label}: ${cur.request.title || cur.request.name}`, response.behavior === "allow" ? "success" : "info");
      if (pending.length <= 1) ui.actions.closeModal();
    } catch (err) {
      const message = String(err instanceof Error ? err.message : err);
      setError(message);
      ui.actions.toast(message, "error");
    } finally {
      setBusy(false);
    }
  };

  const actions = cur?.request.actions ?? [];
  useKeyboard((k) => {
    if (!cur && sel.agent) return; // SelectList owns Esc and Enter when picking session permissions
    if (k.name === "escape") return ui.actions.closeModal();
    if (!cur) return;
    if (questions) {
      // The form owns its keys; [ ] move between waiting requests.
      if (k.name === "[") return setIndex((i) => Math.max(0, i - 1));
      if (k.name === "]") return setIndex((i) => Math.min(pending.length - 1, i + 1));
      return;
    }
    if (k.name === "left" || k.name === "h") return setIndex((i) => Math.max(0, i - 1));
    if (k.name === "right" || k.name === "l" || k.name === "tab") return setIndex((i) => Math.min(pending.length - 1, i + 1));
    if (actions.length) {
      const n = Number(k.name);
      const a = n >= 1 && n <= actions.length ? actions[n - 1] : undefined;
      if (a) return void respond({ behavior: a.behavior, selectedActionId: a.id } as AgentPermissionResponse, a.label);
    }
    if (k.name === "y" || k.name === "return") return void respond({ behavior: "allow" }, "Allowed");
    if (k.name === "n") return void respond({ behavior: "deny", message: "Denied from paseo-tui" }, "Denied");
  });

  const inner = Math.min(76, width - 4) - 4;
  if (!cur) {
    if (!sel.agent || !sel.hostId) {
      return (
        <Overlay title="Permissions" width={60} height={6} footer="esc close">
          <text fg={t.muted}>{"No active session or pending permission requests."}</text>
        </Overlay>
      );
    }
    const level = currentPermissions(sel.agent);
    const role = currentAgent(sel.agent)?.label ?? sel.agent.provider;
    const items: ListItem[] = PERMISSION_CHOICES.map((c) => ({
      id: c.id,
      label: c.label,
      detail: c.description,
      hint: c.id === level ? "current" : "",
      marker: { glyph: c.id === level ? "●" : "○", color: c.id === level ? t.accent : t.subtle },
    }));
    return (
      <Overlay title={`Permissions · ${role}`} width={68} height={10} footer="⏎ switch · esc close">
        <SelectList
          items={items}
          filterable={false}
          initialId={level}
          width={overlayInner(68, width)}
          height={6}
          onCancel={() => ui.actions.closeModal()}
          onSelect={async (it) => {
            ui.actions.closeModal();
            try {
              await setPermissions(runtimes.get(sel.hostId!)!, sel.agent!, it.id as PermissionLevel);
              ui.actions.toast(`Permissions: ${permissionLabel(it.id as PermissionLevel)}`, "success");
            } catch (err) {
              ui.actions.toast(String(err instanceof Error ? err.message : err), "error", 6000);
            }
          }}
        />
      </Overlay>
    );
  }
  if (questions) {
    return (
      <QuestionForm
        key={JSON.stringify([cur.agentId, cur.request.id])}
        questions={questions}
        input={cur.request.input as Record<string, unknown> | undefined}
        agentTitle={cur.agentTitle}
        busy={busy}
        error={error}
        onRespond={(response, label) => void respond(response, label)}
        footerExtra={pending.length > 1 ? ` · [ ] ${index + 1}/${pending.length}` : ""}
      />
    );
  }
  const r = cur.request;
  const asTool = r.detail ? ({ type: "tool_call", callId: r.id, name: r.name, status: "running", error: null, detail: r.detail } as const) : null;
  const summary = asTool ? toolSummary(asTool as never) : null;
  const body = asTool ? toolBody(asTool as never, 8) : [];
  return (
    <Overlay title={`Permission ${index + 1}/${pending.length}`} width={76} height={Math.min(24, 12 + body.length)} footer={busy ? "sending…" : "←→ switch · esc later"}>
      <text fg={t.subtle} wrapMode="none">{truncate(`from ${cur.agentTitle}`, inner)}</text>
      <box height={1} />
      <text fg={t.warning} attributes={TextAttributes.BOLD}>{truncate(r.title || `${r.name} wants to run`, inner)}</text>
      {r.description ? <text fg={t.muted} wrapMode="word">{r.description}</text> : null}
      {summary ? (
        <box marginTop={1} flexDirection="column" backgroundColor={t.raised} paddingLeft={1} paddingRight={1}>
          <text wrapMode="none">
            <span fg={t.subtle}>{`${summary.icon} `}</span>
            <span fg={t.text}>{truncate([summary.label, summary.subject].filter(Boolean).join(" "), inner - 4)}</span>
          </text>
          {body.map((l, i) => (
            <text key={i} fg={t.muted} wrapMode="none">{truncate(l.text, inner - 2) || " "}</text>
          ))}
        </box>
      ) : null}
      <box flexGrow={1} />
      <text wrapMode="none">
        {actions.length ? (
          actions.map((a, i) => (
            <span key={a.id} fg={a.behavior === "allow" ? t.success : t.error}>{`${i + 1} ${a.label}   `}</span>
          ))
        ) : (
          <>
            <span fg={t.success} attributes={TextAttributes.BOLD}>{"y Allow"}</span>
            <span>{"     "}</span>
            <span fg={t.error} attributes={TextAttributes.BOLD}>{"n Deny"}</span>
          </>
        )}
      </text>
    </Overlay>
  );
}
