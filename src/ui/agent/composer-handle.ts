/** Lets the global Ctrl+C, Esc, and slash commands reach the open composer without prop drilling. */
export const composerHandle = {
  hasText: () => false,
  clear: () => {},
  /** Inserts text at the cursor; used when a terminal sends ⌘V as a key instead of pasting. */
  insert: (_text: string) => {},
  /** Replaces the entire composer draft text and moves the cursor to the end. */
  setText: (_text: string) => {},
  /** True when Esc belongs locally to the composer (e.g. exiting `!` shell mode or closing a highlighted `/` pick). */
  consumesEscape: () => false,
};
