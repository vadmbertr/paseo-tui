import type { ScrollBoxRenderable } from "@opentui/core";

/** The active conversation's scrollbox, so global keys can scroll it while the prompt keeps focus. */
export const conversationScroll: { current: ScrollBoxRenderable | null } = { current: null };
