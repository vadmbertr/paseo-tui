/**
 * Prompt history, as in a shell: Up in an empty box recalls what you sent before, Up/Down
 * walk it, and walking past the newest entry gives back what you had been typing.
 */

export const HISTORY_MAX = 200;

/** History is newest first. Blank text and a repeat of the newest entry are not recorded. */
export function pushHistory(history: readonly string[], text: string, max = HISTORY_MAX): readonly string[] {
  const entry = text.trim();
  if (!entry || history[0] === entry) return history;
  return [entry, ...history].slice(0, max);
}

/** Where the walk is: an index into the history (0 = newest) and the text to come back to. */
export interface Browse {
  index: number;
  draft: string;
}

export interface BrowseStep {
  /** What the box should now show. */
  text: string;
  /** null once the walk is back at the draft. */
  state: Browse | null;
}

/** One step through the history, or null when there is nowhere to go. */
export function browseHistory(history: readonly string[], state: Browse | null, dir: "older" | "newer", draft: string): BrowseStep | null {
  if (dir === "older") {
    if (!state) return history.length ? { text: history[0]!, state: { index: 0, draft } } : null;
    const index = state.index + 1;
    return index < history.length ? { text: history[index]!, state: { ...state, index } } : null;
  }
  if (!state) return null;
  const index = state.index - 1;
  return index >= 0 ? { text: history[index]!, state: { ...state, index } } : { text: state.draft, state: null };
}

/** Whether Up/Down should walk the history rather than move inside the text. */
export function shouldBrowse(dir: "older" | "newer", text: string, cursor: number, browsing: boolean): boolean {
  if (!browsing) return dir === "older" && text.length === 0;
  const row = text.slice(0, cursor).split("\n").length - 1;
  const last = text.split("\n").length - 1;
  return dir === "older" ? row === 0 : row === last;
}
