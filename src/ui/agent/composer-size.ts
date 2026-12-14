import type { KeyBinding } from "@opentui/core";

/**
 * Shared prompt textarea bindings: Shift/Alt+Enter and Ctrl+J add a newline,
 * while plain Enter submits. Specific modifier bindings come first and also
 * override OpenTUI's default meta+return/meta+kpenter submit bindings.
 */
export const PROMPT_KEY_BINDINGS: KeyBinding[] = [
  { name: "return", shift: true, action: "newline" },
  { name: "return", meta: true, action: "newline" },
  { name: "kpenter", shift: true, action: "newline" },
  { name: "kpenter", meta: true, action: "newline" },
  { name: "linefeed", action: "newline" },
  { name: "return", action: "submit" },
  { name: "kpenter", action: "submit" },
];

/**
 * Composer sizing, after Paseo Desktop: the box grows with what you type and stops at
 * half the window (Desktop: 160px or 50% of the window, whichever is larger). Beyond the
 * cap the textarea scrolls to keep the cursor visible.
 */

/** Rows the composer itself occupies: top/spacer ┃ padding (2) + metadata + half-row bottom cap + footer (3) = 5. */
export const COMPOSER_CHROME = 5;

export function composerHeight(lines: number, maxLines: number): number {
  return COMPOSER_CHROME + Math.max(1, Math.min(maxLines, lines));
}

/** Desktop's rule in terminal rows: half the body, never less than 6, never more than 20. */
export function maxComposerLines(bodyHeight: number): number {
  if (!Number.isFinite(bodyHeight) || bodyHeight <= 0) return 8;
  return Math.max(6, Math.min(20, Math.floor(bodyHeight * 0.5)));
}

/**
 * Lines the text occupies once wrapped at `width`. Counts by code points (the same
 * approximation as `truncate`), so wide glyphs may grow the box one row early.
 */
export function composerLineCount(text: string, width: number): number {
  const w = Math.max(8, width);
  let lines = 0;
  for (const line of text.split("\n")) lines += Math.max(1, Math.ceil([...line].length / w));
  return Math.max(1, lines);
}
