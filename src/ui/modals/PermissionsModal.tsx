import { applyStreamEvent } from "../../paseo/timeline";
import { timelineKey } from "../../stores/session";
import { isInteractiveQuestionRequest } from "../agent/InlinePrompt";
import { visibleChildren } from "../../paseo/session-family";
import { TextAttributes } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useEffect, useRef, useState } from "react";
import type { AgentPermissionRequest, AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import { selection } from "../../keyboard/commands";
import { currentAgent } from "../../paseo/agents";
import { currentPermissions, PERMISSION_CHOICES, permissionLabel, setPermissions, type PermissionLevel } from "../../paseo/permissions";
import { useApp, useSession, useUi } from "../../stores/context";
import { useTheme } from "../../theme/theme";
import { toolBody, toolSummary } from "../agent/tool-format";
import { wrapText } from "../explorer/pr-model";
import { truncate } from "../text";
import { Overlay, overlayInner } from "./Overlay";
import { SelectList, type ListItem } from "./SelectList";
import { formatQuestionTrace, parseQuestions } from "./question-model";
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
  const { width, height: termHeight } = useTerminalDimensions();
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
  pending.sort((a, b) => Number(requested(b)) - Number(requested(a)) || order(a.agentId) - order(b.agentId) ||
    Number(isInteractiveQuestionRequest(b.request)) - Number(isInteractiveQuestionRequest(a.request)));
  const [index, setIndex] = useState(0);
  const [choiceCursor, setChoiceCursor] = useState(0);
  const choiceRef = useRef(0);
  const responding = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cur = pending[Math.min(index, pending.length - 1)];
  const curKey = cur ? `${cur.agentId}:${cur.request.id}` : null;
  useEffect(() => {
    choiceRef.current = 0;
    setChoiceCursor(0);
  }, [curKey]);
  // An agent's question gets a form of its own; anything unparseable falls back to allow/deny.
  const questions = cur?.request.kind === "question" ? parseQuestions(cur.request.input) : null;

  const respond = async (response: AgentPermissionResponse, label: string) => {
    if (!cur || !hostId || responding.current) return;
    responding.current = true;
    setBusy(true);
    setError(null);
    try {
      await runtimes.get(hostId)!.respondToPermission(cur.agentId, cur.request.id, response);
      if (questions && agents[cur.agentId]?.provider !== "router") {
        store.actions.updateTimeline(timelineKey(hostId, cur.agentId), (timeline) => applyStreamEvent(timeline, {
          timestamp: new Date().toISOString(),
          event: { type: "timeline", item: { type: "user_message", text: formatQuestionTrace(questions, response) } },
        }));
      }
      ui.actions.toast(`${label}: ${cur.request.title || cur.request.name}`, response.behavior === "allow" ? "success" : "info");
      if (pending.length <= 1) ui.actions.closeModal();
    } catch (err) {
      const message = String(err instanceof Error ? err.message : err);
      setError(message);
      ui.actions.toast(message, "error");
    } finally {
      responding.current = false;
      setBusy(false);
    }
  };

  const actions = cur?.request.actions ?? [];
  const moveChoice = (delta: number) => {
    const next = Math.max(0, Math.min(actions.length - 1, choiceRef.current + delta));
    choiceRef.current = next;
    setChoiceCursor(next);
  };
  useKeyboard((k) => {
    if (!cur && sel.agent) return; // SelectList owns Esc and Enter when picking session permissions
    if (questions) {
      // QuestionForm owns Esc so editing "Other" only exits the text field; [ ] switch requests.
      if (k.name === "[") return setIndex((i) => Math.max(0, i - 1));
      if (k.name === "]") return setIndex((i) => Math.min(pending.length - 1, i + 1));
      return;
    }
    if (k.name === "escape") return ui.actions.closeModal();
    if (!cur) return;
    if (k.name === "left" || k.name === "h" || k.name === "[") return setIndex((i) => Math.max(0, i - 1));
    if (k.name === "right" || k.name === "l" || k.name === "]" || (k.name === "tab" && !actions.length)) return setIndex((i) => Math.min(pending.length - 1, i + 1));
    if (actions.length) {
      if (k.name === "down" || k.name === "j") return moveChoice(1);
      if (k.name === "up" || k.name === "k") return moveChoice(-1);
      if (k.name === "return" || k.name === "enter") {
        const a = actions[Math.min(choiceRef.current, actions.length - 1)];
        if (a) return void respond({ behavior: a.behavior, selectedActionId: a.id } as AgentPermissionResponse, a.label);
        return;
      }
      const n = /^[1-9]$/.test(k.name) ? Number(k.name) : 0;
      const a = n >= 1 && n <= actions.length ? actions[n - 1] : undefined;
      if (a) return void respond({ behavior: a.behavior, selectedActionId: a.id } as AgentPermissionResponse, a.label);
      return;
    }
    if (k.name === "y" || k.name === "return" || k.name === "enter") return void respond({ behavior: "allow" }, "Allowed");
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
        onCancel={() => ui.actions.closeModal()}
        footerExtra={pending.length > 1 ? ` · [ ] ${index + 1}/${pending.length}` : ""}
      />
    );
  }
  const r = cur.request;
  const asTool = r.detail ? ({ type: "tool_call", callId: r.id, name: r.name, status: "running", error: null, detail: r.detail } as const) : null;
  const summary = asTool ? toolSummary(asTool as never) : null;
  const body = asTool ? toolBody(asTool as never, 8) : [];
  const selectedChoice = Math.min(choiceCursor, Math.max(0, actions.length - 1));
  const actionWrapped = actions.map((a) => {
    const lines = wrapText(a.label, Math.max(8, inner - 6));
    return lines.length ? lines : [a.label];
  });
  const actionLines = actions.length ? actionWrapped.reduce((n, l) => n + l.length, 0) : 1;
  const descLines = r.description ? wrapText(r.description, inner).length : 0;
  const summaryLines = summary ? 2 + body.length : 0;
  const height = Math.min(Math.max(12, termHeight - 2), Math.max(12, 9 + descLines + summaryLines + actionLines + (error ? 1 : 0)));
  const footer = busy
    ? "sending…"
    : actions.length
      ? ["↑↓ pick", "⏎ confirm", "1-9 quick", ...(pending.length > 1 ? ["←→ switch"] : []), "esc later"].join(" · ")
      : "←→ switch · esc later";
  return (
    <Overlay title={`Permission ${index + 1}/${pending.length}`} width={76} height={height} footer={footer}>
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
      {actions.length ? (
        <box flexDirection="column" flexShrink={0}>
          {actions.map((a, i) => {
            const on = i === selectedChoice;
            const lines = actionWrapped[i]!;
            const color = a.behavior === "allow" ? t.success : t.error;
            const attrs = on ? TextAttributes.BOLD : TextAttributes.NONE;
            const pad = " ".repeat(String(i + 1).length + 3);
            return (
              <box key={a.id} flexDirection="column" flexShrink={0} backgroundColor={on ? t.element : undefined}>
                <text wrapMode="none">
                  <span fg={on ? t.accent : t.subtle}>{on ? "▌" : " "}</span>
                  <span fg={color} attributes={attrs}>{` ${i + 1}. ${lines[0]}`}</span>
                </text>
                {lines.slice(1).map((line, li) => (
                  <text key={li} wrapMode="none">
                    <span fg={on ? t.accent : t.subtle}>{on ? "▌" : " "}</span>
                    <span fg={color} attributes={attrs}>{`${pad}${line}`}</span>
                  </text>
                ))}
              </box>
            );
          })}
        </box>
      ) : (
        <text wrapMode="none">
          <span fg={t.success} attributes={TextAttributes.BOLD}>{"y Allow"}</span>
          <span>{"     "}</span>
          <span fg={t.error} attributes={TextAttributes.BOLD}>{"n Deny"}</span>
        </text>
      )}
      {error ? <text fg={t.error} wrapMode="none">{truncate(error, inner)}</text> : null}
    </Overlay>
  );
}
