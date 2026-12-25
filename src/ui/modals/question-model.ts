/**
 * An agent's question (a permission request of kind "question"): parsing its form,
 * tracking answers, and building the response the provider expects. The logic follows
 * Paseo Desktop's question form (Apache-2.0, © Mohamed Boudra) so both clients answer
 * the same way.
 */

import type { AgentPermissionResponse } from "@getpaseo/protocol/agent-types";

export interface QuestionOption {
  label: string;
  description?: string;
  preview?: string;
}

export interface Question {
  question: string;
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
  allowOther: boolean;
  allowEmpty: boolean;
  placeholder?: string;
  dismissLabel?: string;
}

export type Selections = Record<number, ReadonlySet<number>>;
export type OtherTexts = Record<number, string>;

const str = (r: Record<string, unknown>, k: string) => (typeof r[k] === "string" ? (r[k] as string) : undefined);

/** `request.input` → questions, or null when it isn't a well-formed question form. */
export function parseQuestions(input: unknown): Question[] | null {
  if (typeof input !== "object" || input === null || !Array.isArray((input as Record<string, unknown>).questions)) return null;
  const out: Question[] = [];
  for (const item of (input as { questions: unknown[] }).questions) {
    if (typeof item !== "object" || item === null) return null;
    const q = item as Record<string, unknown>;
    if (typeof q.question !== "string" || typeof q.header !== "string" || !Array.isArray(q.options)) return null;
    const options: QuestionOption[] = [];
    for (const opt of q.options as unknown[]) {
      if (typeof opt !== "object" || opt === null || typeof (opt as Record<string, unknown>).label !== "string") return null;
      const o = opt as Record<string, unknown>;
      options.push({ label: o.label as string, description: str(o, "description"), preview: str(o, "preview") });
    }
    out.push({
      question: q.question,
      header: q.header,
      options,
      multiSelect: q.multiSelect === true,
      allowOther: q.allowOther === true || q.isOther === true,
      allowEmpty: q.allowEmpty === true,
      placeholder: str(q, "placeholder"),
      dismissLabel: str(q, "dismissLabel"),
    });
  }
  return out.length > 0 ? out : null;
}

/** A free-text answer is possible when there are no options, or the question allows "other". */
export const showsTextInput = (q: Question) => q.options.length === 0 || q.allowOther;

export function isAnswered(q: Question, i: number, selections: Selections, others: OtherTexts): boolean {
  if ((selections[i]?.size ?? 0) > 0) return true;
  if (!showsTextInput(q)) return false;
  if ((others[i]?.trim().length ?? 0) > 0) return true;
  return q.allowEmpty;
}

export const allAnswered = (qs: Question[], selections: Selections, others: OtherTexts) =>
  qs.every((q, i) => isAnswered(q, i, selections, others));

/** header → answer text; several picks join with ", ". Single-select: typed text replaces the pick. */
export function buildAnswers(qs: Question[], selections: Selections, others: OtherTexts): Record<string, string> {
  const answers: Record<string, string> = {};
  qs.forEach((q, i) => {
    const labels = [...(selections[i] ?? [])].sort((a, b) => a - b).map((idx) => q.options[idx]!.label);
    const other = others[i]?.trim();
    if (showsTextInput(q)) {
      if (other) {
        answers[q.header] = q.multiSelect ? [...labels, other].join(", ") : other;
        return;
      }
      if (q.allowEmpty && labels.length === 0) {
        answers[q.header] = "";
        return;
      }
    }
    if (labels.length > 0) answers[q.header] = labels.join(", ");
  });
  return answers;
}

export function formatQuestionTrace(questions: Question[], response: AgentPermissionResponse): string {
  const answers = response.behavior === "allow" ? response.updatedInput?.answers : undefined;
  return questions.map((q) => {
    const answer = answers && typeof answers === "object" ? (answers as Record<string, unknown>)[q.header] : undefined;
    const label = response.behavior === "deny" ? "(Dismissed)" : typeof answer === "string" ? answer : "(unanswered)";
    return `Q: ${q.question}\nA: ${label}`;
  }).join("\n\n");
}

export const dismissLabel = (qs: Question[], fallback = "Dismiss") => qs.find((q) => q.dismissLabel)?.dismissLabel ?? fallback;

type Row =
  | { kind: "option"; option: number }
  | { kind: "review"; question: number }
  | { kind: "other" | "next" | "submit" };

export function buildRows(qs: Question[], step: number): Row[] {
  const question = qs[step];
  if (!question) return [...qs.map((_, question): Row => ({ kind: "review", question })), { kind: "submit" }];
  const rows = question.options.map((_, option): Row => ({ kind: "option", option }));
  if (showsTextInput(question)) rows.push({ kind: "other" });
  if (question.multiSelect) rows.push({ kind: "next" });
  return rows;
}

export interface FormState {
  step: number;
  cursor: number;
  selections: Selections;
  others: OtherTexts;
  editing: boolean;
}

export type FormEvent =
  | { type: "move"; delta: number }
  | { type: "pick"; row?: number }
  | { type: "toggle" | "confirm" | "back" | "next" | "edit" | "stopEdit" }
  | { type: "typed"; text: string };

export const initialForm = (): FormState => ({ step: 0, cursor: 0, selections: {}, others: {}, editing: false });

const firstUnanswered = (qs: Question[], s: FormState) =>
  qs.findIndex((q, i) => !isAnswered(q, i, s.selections, s.others));

function goTo(qs: Question[], s: FormState, step: number): FormState {
  const missing = step === qs.length ? firstUnanswered(qs, s) : 0;
  return { ...s, step, cursor: missing < 0 ? qs.length : missing, editing: false };
}

export function reduceForm(qs: Question[], s: FormState, e: FormEvent): { state: FormState; submit: boolean } {
  const done = (state: FormState) => ({ state, submit: false });
  const { step, cursor } = s;
  const q = qs[step];
  const rows = buildRows(qs, step);
  const advance = (state: FormState) => done(goTo(qs, state, step + 1));
  if (s.editing) {
    if (e.type === "stopEdit") return done({ ...s, editing: false });
    if (e.type === "confirm" && (s.others[step]?.trim() || q?.allowEmpty)) return advance(s);
    if (e.type !== "typed") return done(s);
    const selections = !q?.multiSelect && e.text.trim() ? { ...s.selections, [step]: new Set<number>() } : s.selections;
    return done({ ...s, selections, others: { ...s.others, [step]: e.text } });
  }

  if (e.type === "back" && step > 0) return done(goTo(qs, s, step - 1));
  if (e.type === "next" && q?.multiSelect) return advance(s);
  if (e.type === "move") return done({ ...s, cursor: Math.max(0, Math.min(rows.length - 1, cursor + e.delta)) });
  if (e.type === "edit") {
    const other = rows.findIndex((row) => row.kind === "other");
    return done(other < 0 ? s : { ...s, cursor: other, editing: true });
  }
  if (e.type !== "pick" && e.type !== "toggle" && e.type !== "confirm") return done(s);

  const index = e.type === "pick" ? e.row ?? cursor : cursor;
  const row = rows[index];
  if (!row || (e.type === "toggle" && (row.kind !== "option" || !q?.multiSelect))) return done(s);
  switch (row.kind) {
    case "review": return done(goTo(qs, s, row.question));
    case "submit": {
      const missing = firstUnanswered(qs, s);
      return missing < 0 ? { state: s, submit: true } : done(goTo(qs, s, missing));
    }
    case "next": return advance(s);
    case "other": return done({ ...s, cursor: index, editing: true });
    case "option": {
      if (q?.multiSelect) {
        const chosen = new Set(s.selections[step]);
        if (!chosen.delete(row.option)) chosen.add(row.option);
        return done({ ...s, cursor: index, selections: { ...s.selections, [step]: chosen } });
      }
      return advance({
        ...s,
        selections: { ...s.selections, [step]: new Set([row.option]) },
        others: { ...s.others, [step]: "" },
      });
    }
  }
}
