import { TextAttributes } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useRef, useState, type ReactNode } from "react";
import type { AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import { useTheme } from "../../theme/theme";
import { truncate } from "../text";
import { wrapText } from "../explorer/pr-model";
import { keepVisible } from "../explorer/window";
import { Overlay } from "./Overlay";
import {
  allAnswered, buildRows, buildAnswers, dismissLabel, initialForm, isAnswered, reduceForm,
  type FormEvent, type FormState, type Question,
} from "./question-model";

/** One line of the drawn form; `cursor` ties it back to a row of the model. */
interface Item {
  node: ReactNode;
  /** Row index this line draws, when it is a control. */
  cursor: number | null;
}

export function QuestionForm({ questions, input, agentTitle, busy, error, onRespond, onCancel, footerExtra }: {
  questions: Question[];
  /** The request's original input; answers are added to it, as Desktop does. */
  input: Record<string, unknown> | undefined;
  agentTitle: string;
  busy: boolean;
  error: string | null;
  onRespond: (response: AgentPermissionResponse, label: string) => void;
  onCancel?: () => void;
  footerExtra?: string;
}) {
  const t = useTheme();
  const { width: termWidth, height: termHeight } = useTerminalDimensions();
  const [form, setFormState] = useState(initialForm);
  const [start, setStart] = useState({ step: 0, top: 0 });
  const rows = buildRows(questions, form.step);
  // Keys can outrun a re-render; handlers read the latest state from here.
  const live = useRef<FormState>(form);
  live.current = form;

  const respond = (state: FormState) => {
    onRespond({ behavior: "allow", updatedInput: { ...input, answers: buildAnswers(questions, state.selections, state.others) } } as AgentPermissionResponse, "Answered");
  };
  const dismiss = () => {
    onRespond({ behavior: "deny", message: "Dismissed by user" }, "Dismissed");
  };
  const apply = (e: FormEvent) => {
    const { state, submit } = reduceForm(questions, live.current, e);
    live.current = state;
    setFormState(state);
    if (submit) void respond(state);
  };

  useKeyboard((k) => {
    if (busy) return;
    const enter = k.name === "return" || k.name === "enter";
    const current = live.current;
    if (current.editing) {
      if (k.name === "escape") return apply({ type: "stopEdit" });
      if (enter) return apply({ type: "confirm" });
      return;
    }
    if (k.name === "escape") return onCancel?.();
    if (k.name === "j" || k.name === "down") return apply({ type: "move", delta: 1 });
    if (k.name === "k" || k.name === "up") return apply({ type: "move", delta: -1 });
    if (k.name === "h" || k.name === "left" || k.name === "backspace") return apply({ type: "back" });
    if (k.name === "l" || k.name === "right") return apply({ type: "next" });
    if (k.name === "space") return apply({ type: "toggle" });
    if (enter || (k.name === "y" && current.step === questions.length && current.cursor === questions.length)) {
      return apply({ type: "confirm" });
    }
    if (k.name === "o") return apply({ type: "edit" });
    if (k.name === "d") return dismiss();
    if (/^[1-9]$/.test(k.name)) {
      const option = Number(k.name) - 1;
      if (option < (questions[current.step]?.options.length ?? 0)) apply({ type: "pick", row: option });
    }
  });

  const width = Math.max(4, Math.min(88, termWidth - 4));
  const inner = width - 4;
  const gutter = 4;

  const q = questions[form.step];
  const items: Item[] = [];
  const push = (node: ReactNode, cursor: number | null = null) => items.push({ node, cursor });
  const action = (index: number, label: string, color: string) => {
    const on = form.cursor === index && !form.editing;
    push(
      <box height={1} flexShrink={0} backgroundColor={on ? t.element : undefined}>
        <text wrapMode="none">
          <span fg={on ? t.accent : t.subtle}>{on ? "▌ " : "  "}</span>
          <span fg={color} attributes={TextAttributes.BOLD}>{truncate(label, inner - 2)}</span>
        </text>
      </box>,
      index,
    );
  };

  if (q) {
    for (const line of wrapText(q.question, Math.max(1, inner - gutter))) {
      push(<text fg={t.text} wrapMode="none">{line}</text>);
    }
    push(<text>{" "}</text>);
    const qi = form.step;
    const chosen = form.selections[qi];
    rows.forEach((r, index) => {
      if (r.kind === "next") {
        action(index, qi + 1 === questions.length ? "Review answers →" : "Next →", t.accent);
        return;
      }
      const on = form.cursor === index && !form.editing;
      if (r.kind === "option") {
        const o = q.options[r.option]!;
        const picked = chosen?.has(r.option);
        items.push({
          cursor: index,
          node: (
            <box key={`o${qi}:${r.option}`} flexDirection="column" flexShrink={0} backgroundColor={on ? t.element : undefined}>
              <text wrapMode="none">
                <span fg={on ? t.accent : t.subtle}>{on ? "▌" : " "}</span>
                <span fg={picked ? t.success : t.subtle}>{` ${q.multiSelect ? (picked ? "☑" : "☐") : picked ? "◉" : "○"} `}</span>
                <span fg={on ? t.text : t.muted} attributes={picked ? TextAttributes.BOLD : TextAttributes.NONE}>{truncate(`${r.option + 1}. ${o.label}`, inner - 6)}</span>
                {o.description ? <span fg={t.subtle}>{`  ${truncate(o.description, Math.max(0, inner - 10 - [...o.label].length))}`}</span> : null}
              </text>
            </box>
          ),
        });
        return;
      }
      // "Other": the answer is written right here, on this line, when it is open.
      if (r.kind !== "other") return;
      const text = form.others[qi] ?? "";
      const open = form.editing;
      const hasOptions = q.options.length > 0;
      if (open) {
        items.push({
          cursor: index,
          node: (
            <box key={`t${qi}`} border borderStyle="rounded" borderColor={t.accent} height={3} paddingLeft={1} flexShrink={0}>
              <input
                focused={!busy}
                value={text}
                placeholder={q.placeholder ?? "Type your answer"}
                onInput={(v: string) => apply({ type: "typed", text: v })}
                textColor={t.text}
                placeholderColor={t.subtle}
                backgroundColor={t.overlay}
                focusedBackgroundColor={t.overlay}
                cursorColor={t.accent}
              />
            </box>
          ),
        });
        return;
      }
      items.push({
        cursor: index,
        node: (
          <box key={`o${qi}:other`} height={1} flexShrink={0} backgroundColor={on ? t.element : undefined}>
            <text wrapMode="none">
              <span fg={on ? t.accent : t.subtle}>{on ? "▌" : " "}</span>
              <span fg={text.trim() ? t.success : t.subtle}>{" ✎ "}</span>
              <span fg={text.trim() ? t.text : on ? t.text : t.muted}>
                {text.trim() ? truncate(text, inner - 8) : "Something else…"}
              </span>
              {text.trim() && hasOptions && !q.multiSelect ? <span fg={t.subtle}>{"  (replaces the choice)"}</span> : null}
            </text>
          </box>
        ),
      });
    });
  } else {
    const answers = buildAnswers(questions, form.selections, form.others);
    questions.forEach((question, i) => {
      action(i, `${i + 1}. ${question.header}`, t.text);
      for (const line of wrapText(question.question, Math.max(1, inner - gutter))) {
        push(<text fg={t.muted} wrapMode="none">{line}</text>);
      }
      const answered = isAnswered(question, i, form.selections, form.others);
      const label = answered ? answers[question.header] || "(empty)" : "(unanswered)";
      for (const line of wrapText(`→ ${label}`, Math.max(1, inner - gutter))) {
        push(<text fg={answered ? t.success : t.warning} wrapMode="none">{line}</text>);
      }
      push(<text>{" "}</text>);
    });
    action(questions.length, "Confirm & send", allAnswered(questions, form.selections, form.others) ? t.success : t.warning);
  }

  const cursorItem = Math.max(0, items.findIndex((i) => i.cursor === form.cursor));
  const overhead = 3 + (form.editing ? 2 : 0) + (error ? 1 : 0); // borders, subtitle, and extra input/error lines
  const view = Math.min(items.length, Math.max(1, termHeight - 2 - overhead));
  const top = keepVisible(cursorItem, start.step === form.step ? start.top : 0, view, items.length);
  if (top !== start.top || start.step !== form.step) setStart({ step: form.step, top });
  const height = view + overhead;

  const hints = form.editing
    ? ["⏎ done", "esc cancel"]
    : [
      "↑↓ move",
      ...(q ? ["1-9 pick", ...(q.multiSelect ? ["␣ toggle", "→ next"] : [])] : ["⏎ edit / send", "y send"]),
      ...(form.step > 0 ? ["← back"] : []),
      `d ${dismissLabel(questions).toLowerCase()}`,
      "esc later",
      ...(footerExtra ? [footerExtra.replace(/^ · /, "")] : []),
    ];
  // Arrows and the space glyph take two cells in most terminal fonts, so count them that way.
  const cells = (text: string) => [...text].reduce((n, ch) => n + (ch.codePointAt(0)! > 0x2000 ? 2 : 1), 0);
  let footer = hints.join(" · ");
  for (let n = hints.length; cells(footer) > width - 14 && n > 1; n--) footer = hints.slice(0, n - 1).join(" · ");

  const title = q
    ? `Question${questions.length > 1 ? ` ${form.step + 1}/${questions.length}` : ""} · ${q.header}`
    : "Review & Confirm";
  return (
    <Overlay title={truncate(title, inner)} width={88} height={height} footer={busy ? "sending…" : footer}>
      <text fg={t.subtle} wrapMode="none">{truncate(`from ${agentTitle}`, inner)}</text>
      {items.slice(top, top + view).map((item, i) => (
        <box key={top + i} flexShrink={0}>{item.node}</box>
      ))}
      {error ? <text fg={t.error} wrapMode="none">{truncate(error, inner)}</text> : null}
    </Overlay>
  );
}
