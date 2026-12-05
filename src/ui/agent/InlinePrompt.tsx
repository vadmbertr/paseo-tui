/**
 * OpenCode v2's inline prompts: a pending permission or question takes over the bottom
 * prompt slot and is answered right there with ↑↓ + ⏎ — no hidden `p` key needed. It
 * covers the open session and its subagents; ←→ moves between waiting requests, and the
 * `p` / `/permissions` overlay stays as the secondary path for the full forms.
 */
import { TextAttributes } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useEffect, useMemo, useState } from "react";
import { PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import type { AgentPermissionRequest, AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import type { PaseoAgent } from "@getpaseo/client";
import { useApp, useSession } from "../../stores/context";
import type { SessionState } from "../../stores/session";
import { useTheme } from "../../theme/theme";
import { truncate } from "../text";
import {
  allAnswered, buildAnswers, buildRows, dismissLabel, initialForm, isAnswered, parseQuestions, reduceForm,
  showsTextInput, type FormEvent, type FormState,
} from "../modals/question-model";

export interface InlineRequest {
  agentId: string;
  agentTitle: string;
  request: AgentPermissionRequest;
}

/** Pending requests on the open session and its direct subagents, session first. */
export function pendingRequests(host: SessionState["hosts"][string] | undefined, activeAgentId: string | undefined): InlineRequest[] {
  if (!host || !activeAgentId) return [];
  const relevant = Object.values(host.agents).filter((a) =>
    !a.archivedAt && (
      a.id === activeAgentId ||
      (a.labels?.[PARENT_AGENT_ID_LABEL] === activeAgentId && (!host.serverId || a.labels[PARENT_SERVER_ID_LABEL] === host.serverId))
    ),
  );
  const active = host.agents[activeAgentId];
  return relevant
    .sort((a, b) => Number(b.id === activeAgentId) - Number(a.id === activeAgentId) || Number(b.id === active?.id))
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
  const { ui, store, runtimes } = useApp();
  const host = useSession((s) => (s.activeHostId ? s.hosts[s.activeHostId] : undefined));
  const pending = pendingRequests(host, agentId);
  const [index, setIndex] = useState(0);
  const [cursor, setCursor] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cur = pending[Math.min(index, pending.length - 1)];
  const questions = useMemo(() => (cur?.request.kind === "question" ? parseQuestions(cur.request.input) : null), [cur?.request.id]);
  const [form, setFormState] = useState<FormState>(() => initialForm(questions ?? []));
  const rows = useMemo(() => buildRows(questions ?? []), [cur?.request.id]);

  // A new request resets the cursor and any half-given answers.
  useEffect(() => {
    setCursor(0);
    setError(null);
    setFormState(initialForm(questions ?? []));
  }, [cur?.request.id]);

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

  const apply = (e: FormEvent) => {
    const { state, submit } = reduceForm(questions ?? [], form, e, rows);
    setFormState(state);
    if (submit) {
      void respond({ behavior: "allow", updatedInput: { ...cur!.request.input, answers: buildAnswers(questions!, state.selections, state.others) } } as AgentPermissionResponse, "Answered");
    }
  };

  // Flat control rows, 1:1 with `rows` minus nothing: for a question, its options and
  // its free-text row (Enter there opens the full form); for a permission, its actions.
  const submitRow = rows.length - 1;
  const controls: (Choice | { openForm: true })[] = questions
    ? rows.flatMap((r, i): (Choice | { openForm: true })[] => (i === submitRow ? []
        : r.kind === "option"
          ? [{ label: questions[r.q]!.options[r.option]!.label, behavior: "allow" }]
          : showsTextInput(questions[r.q]!) ? [{ openForm: true }] : []))
    : cur ? permissionChoices(cur.request) : [];

  useKeyboard((k) => {
    if (busy || !cur) return;
    if (pending.length > 1) {
      if (k.name === "left" || k.name === "h") return setIndex((i) => Math.max(0, i - 1));
      if (k.name === "right" || k.name === "l" || k.name === "tab") return setIndex((i) => Math.min(pending.length - 1, i + 1));
    }
    if (k.name === "up" || k.name === "k") return setCursor((c) => Math.max(0, c - 1));
    if (k.name === "down" || k.name === "j" || k.name === "tab") return setCursor((c) => Math.min(controls.length - 1, c + 1));
    if (k.name === "d" && questions) {
      return void respond({ behavior: "deny", message: "Dismissed by user" } as AgentPermissionResponse, dismissLabel(questions));
    }
    if (k.name === "return" || k.name === "enter") {
      const c = controls[cursor];
      if (!c) return;
      if ("openForm" in c) return ui.actions.openModal({ kind: "permissions" });
      if (questions) {
        const row = rows[cursor];
        if (row) return apply({ type: "pick", row: cursor });
        return;
      }
      return void respond({ behavior: c.behavior, ...(c.id ? { selectedActionId: c.id } : {}) } as AgentPermissionResponse, c.label);
    }
  });

  const isQuestion = !!questions && cur?.request.kind === "question";
  const q = isQuestion && cur ? questions! : null;
  const inner = Math.max(10, width - 4);

  const lines: React.ReactNode[] = [];
  if (cur) lines.push(
    <text key="head" wrapMode="none">
      <span fg={isQuestion ? t.info : t.warning} attributes={TextAttributes.BOLD}>{isQuestion ? "? " : "⚠ "}</span>
      <span fg={t.text} attributes={TextAttributes.BOLD}>{truncate(`from ${cur.agentTitle}: ${cur.request.title || (isQuestion ? "has a question" : `${cur.request.name ?? "a tool"} wants to run`)}`, inner)}</span>
    </text>,
  );
  if (q) {
    q.forEach((question, qi) => {
      const done = isAnswered(question, qi, form.selections, form.others);
      lines.push(
        <text key={`q${qi}`} wrapMode="none">
          <span fg={done ? t.success : t.accent} attributes={TextAttributes.BOLD}>{`${done ? "✔" : "·"} ${truncate(question.header, inner - 4)}`}</span>
        </text>,
      );
      for (const [li, line] of question.question.split("\n").entries()) {
        lines.push(<text key={`qq${qi}:${li}`} wrapMode="none" fg={t.muted}>{truncate(line, inner - 2)}</text>);
      }
      rows.forEach((r, rIndex) => {
        if (r.q !== qi) return;
        const on = cursor === rIndex;
        if (r.kind === "option") {
          const picked = (form.selections[qi] ?? new Set<number>()).has(r.option);
          lines.push(
            <box key={`o${qi}:${r.option}`} height={1} backgroundColor={on ? t.element : undefined}>
              <text wrapMode="none">
                <span fg={on ? t.accent : t.subtle}>{on ? "▌" : "  "}</span>
                <span fg={picked ? t.success : t.subtle}>{question.multiSelect ? (picked ? "☑" : "☐") : picked ? "◉" : "○"} </span>
                <span fg={on ? t.text : t.muted}>{truncate(`${r.option + 1}. ${question.options[r.option]!.label}`, inner - 6)}</span>
              </text>
            </box>,
          );
          return;
        }
        if (showsTextInput(question)) {
          lines.push(
            <box key={`t${qi}`} height={1} backgroundColor={on ? t.element : undefined}>
              <text wrapMode="none">
                <span fg={on ? t.accent : t.subtle}>{on ? "▌" : "  "}</span>
                <span fg={t.muted}>{truncate("✎ Something else… (⏎ opens the full form)", inner - 4)}</span>
              </text>
            </box>,
          );
        }
      });
    });
  } else {
    controls.forEach((c, i) => {
      if ("openForm" in c) return;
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
  }
  const answered = q ? allAnswered(q, form.selections, form.others) : true;
  lines.push(
    <text key="foot" wrapMode="none" fg={t.subtle}>
      {truncate([
        questions && answered ? "⏎ send answers" : "↑↓ select · ⏎ confirm",
        pending.length > 1 ? `←→ ${index + 1}/${pending.length}` : "",
        questions && !answered ? `d ${dismissLabel(questions).toLowerCase()} in the form (p)` : "esc later",
        error ?? "",
      ].filter(Boolean).join("  ·  "), inner)}
    </text>,
  );

  // Height goes back to the pane so it can shrink the conversation view; declared as an
  // effect here because the early return above must not sit between the hooks.
  useEffect(() => {
    onHeight?.(lines.length);
  }, [lines.length, onHeight]);

  return <box flexDirection="column" flexShrink={0}>{lines}</box>;
}
