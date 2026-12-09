import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { DEFAULT_SETTINGS } from "../src/config/settings";
import { emptyTimeline } from "../src/paseo/timeline";
import { AppContext } from "../src/stores/context";
import { createSessionStore, timelineKey } from "../src/stores/session";
import { createSettingsStore } from "../src/stores/settings";
import { createUiStore, tabsKey } from "../src/stores/ui";
import { Composer } from "../src/ui/agent/Composer";
import {
  exportTimelineMarkdown,
  parseSlash,
  resolveSlash,
  slashMatches,
  slashQuery,
  SLASH_COMMANDS,
  visibleSlash,
  type SlashCtx,
} from "../src/ui/agent/slash";

/** A focused agent tab on host "h", workspace "w", with optional agent/timeline overrides. */
export function makeCtx(over: { agent?: Record<string, unknown>; timeline?: { item: unknown }[] } = {}) {
  const store = createSessionStore();
  store.actions.addHost({ id: "h", label: "local", url: "ws://x/ws" });
  store.actions.setActiveHost("h");
  store.actions.setWorkspaces("h", [{ id: "w", projectId: "p", title: "W", status: "idle" } as never]);
  store.actions.setAgents("h", [{
    id: "a", status: "idle", cwd: "/r", workspaceId: "w", updatedAt: new Date().toISOString(),
    provider: "claude", model: "m", title: "A", ...over.agent,
  } as never]);
  const ui = createUiStore();
  ui.actions.selectWorkspace("h", "w");
  ui.actions.updateTabs(tabsKey("h", "w"), () => ({ tabs: ["a"], active: "a", mru: ["a"] }));
  if (over.timeline) {
    const entries = over.timeline;
    store.actions.updateTimeline(timelineKey("h", "a"), () => ({
      ...emptyTimeline(),
      loading: false,
      entries: entries.map((e, i) => ({ key: `e${i}`, item: e.item as never })),
    }));
  }
  const sent: string[] = [];
  const renames: string[] = [];
  const rewinds: unknown[] = [];
  const openedFolders: { path: string; create: boolean }[] = [];
  const runtimes = {
    get: () => ({
      send: async (_id: string, text: string) => { sent.push(text); },
      renameAgent: async (_id: string, name: string) => { renames.push(name); },
      rewindAgent: async (_id: string, messageId: string, mode: string) => { rewinds.push({ messageId, mode }); },
      askBtw: async (_id: string, q: string) => `Side answer to: ${q}`,
      openFolder: async (path: string, create: boolean) => { openedFolders.push({ path, create }); return { id: "w-cd" }; },
      providers: async () => ({
        entries: [
          { provider: "claude", label: "Claude", enabled: true, status: "ready", modes: [{ id: "default", label: "Default" }] },
          { provider: "router", label: "Router", enabled: true, status: "ready", defaultModeId: "orchestrator", modes: [{ id: "orchestrator", label: "Orchestrator" }, { id: "build", label: "Build" }, { id: "plan", label: "Plan" }] },
        ],
      }),
      createAgent: async (opts: unknown) => { created.push(opts); return { id: "new-router-session" }; },
    }),
  } as never;
  const created: unknown[] = [];
  const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
  ui.actions.setFocus("composer");
  return { ui, store, runtimes, settings, sent, renames, rewinds, created, openedFolders } as SlashCtx & {
    sent: string[]; renames: string[]; rewinds: unknown[]; created: unknown[]; openedFolders: { path: string; create: boolean }[];
  };
}

describe("slash matching", () => {
  test("single canonical names and unique prefixes resolve; no duplicate aliases exist", () => {
    expect(parseSlash("/fork", SLASH_COMMANDS)!.command.name).toBe("fork");
    expect(parseSlash("  /fork  ", SLASH_COMMANDS)!.command.name).toBe("fork");
    expect(parseSlash("/models", SLASH_COMMANDS)!.command.name).toBe("models");
    expect(parseSlash("/model", SLASH_COMMANDS)!.command.name).toBe("models"); // unique prefix of /models
    expect(parseSlash("/variants", SLASH_COMMANDS)!.command.name).toBe("variants");
    expect(parseSlash("/themes", SLASH_COMMANDS)!.command.name).toBe("themes");
    expect(parseSlash("/agents", SLASH_COMMANDS)!.command.name).toBe("agents");
    expect(parseSlash("/sessions", SLASH_COMMANDS)!.command.name).toBe("sessions");
    expect(parseSlash("/diff", SLASH_COMMANDS)!.command.name).toBe("diff");
    expect(parseSlash("/btw what is X?", SLASH_COMMANDS)).toMatchObject({ command: { name: "btw" }, args: "what is X?" });
    expect(parseSlash("/clear", SLASH_COMMANDS)).toBeNull(); // no aliases: passes through to harness
    expect(parseSlash("/fork please", SLASH_COMMANDS)).toBeNull(); // /fork takes no arguments
    expect(parseSlash("/rename Deep Work", SLASH_COMMANDS)).toMatchObject({ command: { name: "rename" }, args: "Deep Work" });
    expect(parseSlash("/fo", SLASH_COMMANDS)!.command.name).toBe("fork"); // unique prefix
    expect(parseSlash("/m", SLASH_COMMANDS)).toBeNull(); // mcps or models
    expect(parseSlash("/", SLASH_COMMANDS)).toBeNull(); // bare slash
    expect(parseSlash("/nope", SLASH_COMMANDS)).toBeNull();
    expect(parseSlash("hello", SLASH_COMMANDS)).toBeNull();
    expect(resolveSlash("/fo", SLASH_COMMANDS)?.name).toBe("fork");
  });

  test("menu lists canonical commands sorted alphabetically", () => {
    expect(slashMatches("/ses", SLASH_COMMANDS).map((c) => c.name)).toEqual(["sessions"]);
    expect(slashMatches("/", SLASH_COMMANDS).map((c) => c.name)).toEqual(SLASH_COMMANDS.map((c) => c.name).sort());
    expect(slashQuery("/fork now")).toBeNull(); // arguments: nothing left to suggest
  });
});

describe("capability gating", () => {
  test("rewind hides without capability flags", () => {
    const ctx = makeCtx();
    const names = visibleSlash(ctx).map((c) => c.name);
    expect(names).toContain("fork");
    expect(names).toContain("btw");
    expect(names).not.toContain("undo");
  });

  test("/undo rewinds to the latest user message with the best supported mode", async () => {
    const ctx = makeCtx({
      agent: { capabilities: { supportsRewindConversation: true, supportsRewindFiles: false, supportsRewindBoth: true } },
      timeline: [
        { item: { type: "user_message", text: "first", messageId: "m1" } },
        { item: { type: "assistant_message", text: "hi" } },
        { item: { type: "user_message", text: "second", clientMessageId: "m2" } },
      ],
    });
    expect(visibleSlash(ctx).map((c) => c.name)).toContain("undo");
    await visibleSlash(ctx).find((c) => c.name === "undo")!.run(ctx);
    expect(ctx.rewinds).toEqual([{ messageId: "m2", mode: "both" }]);
  });

  test("/undo falls back to conversation mode and explains when nothing is rewindable", async () => {
    const ctx = makeCtx({
      agent: { capabilities: { supportsRewindConversation: true } },
      timeline: [{ item: { type: "assistant_message", text: "hi" } }],
    });
    await visibleSlash(ctx).find((c) => c.name === "undo")!.run(ctx);
    expect(ctx.rewinds).toEqual([]);
    expect(ctx.ui.getState().toasts.at(-1)?.text).toContain("No rewindable message");
  });

  test("/btw runs a side question and shows the answer in an info overlay without sending to the session", async () => {
    const ctx = makeCtx();
    const parsed = parseSlash("/btw what is the tech stack?", SLASH_COMMANDS)!;
    await parsed.command.run(ctx, parsed.args);
    expect(ctx.sent).toEqual([]);
    expect(ctx.ui.getState().modal).toEqual({
      kind: "info",
      title: "/btw · what is the tech stack?",
      body: "Side answer to: what is the tech stack?",
    });
  });
});

describe("session commands", () => {
  test("/new directly opens a new router orchestrator session tab without opening a dialog", async () => {
    const ctx = makeCtx();
    await resolveSlash("/new", SLASH_COMMANDS)!.run(ctx);
    expect(ctx.ui.getState().modal).toBeNull();
    expect(ctx.created).toEqual([
      {
        workspaceId: "w",
        config: { provider: "router/orchestrator", modeId: "orchestrator" },
      },
    ]);
    expect(ctx.ui.getState().tabs[tabsKey("h", "w")]?.active).toBe("new-router-session");
    expect(ctx.ui.getState().focus).toBe("composer");
  });

  test("/rename with a name renames right away; without one opens the modal", async () => {
    const ctx = makeCtx();
    const parsed = parseSlash("/rename Deep Work", SLASH_COMMANDS)!;
    await parsed.command.run(ctx, parsed.args);
    expect(ctx.renames).toEqual(["Deep Work"]);
    expect(ctx.ui.getState().toasts.at(-1)).toMatchObject({ text: "Renamed session", kind: "success" });

    await resolveSlash("/rename", SLASH_COMMANDS)!.run(ctx);
    expect(ctx.ui.getState().modal).toMatchObject({ kind: "rename", agentId: "a", current: "A" });
  });

  test("/export writes the timeline to the given path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "paseo-tui-export-"));
    const file = join(dir, "chat.md");
    const ctx = makeCtx({ timeline: [{ item: { type: "user_message", text: "hello" } }] });
    await resolveSlash("/export", SLASH_COMMANDS)!.run(ctx, file);
    expect(readFileSync(file, "utf8")).toContain("hello");
    expect(ctx.ui.getState().toasts.at(-1)?.text).toContain("Exported to");
  });

  test("/cd switches workspace folder with absolute or relative paths, and opens folder picker without args", async () => {
    const ctx = makeCtx({ agent: { cwd: "/workspace/project/sub" } });
    await resolveSlash("/cd", SLASH_COMMANDS)!.run(ctx);
    expect(ctx.ui.getState().modal).toEqual({ kind: "addFolder", initialPath: "/workspace/project/sub/" });

    const rel = parseSlash("/cd ../other", SLASH_COMMANDS)!;
    expect(rel).toMatchObject({ command: { name: "cd" }, args: "../other" });
    await rel.command.run(ctx, rel.args);
    expect(ctx.openedFolders).toEqual([{ path: "/workspace/project/other", create: false }]);
    expect(ctx.ui.getState().selectedWorkspace.h).toBe("w-cd");
    expect(ctx.ui.getState().toasts.at(-1)?.text).toBe("Changed directory to /workspace/project/other");

    await resolveSlash("/cd", SLASH_COMMANDS)!.run(ctx);
    const home = homedir();
    expect(ctx.ui.getState().modal).toEqual({ kind: "addFolder", initialPath: home === "/" ? "/" : `${home.replace(/\/+$/, "")}/` });
  });
});

describe("exportTimelineMarkdown", () => {
  test("renders the conversation with its metadata", () => {
    const md = exportTimelineMarkdown([
      { key: "1", item: { type: "user_message", text: "Fix the bug" } as never },
      { key: "2", item: { type: "reasoning", text: "Looking" } as never },
      { key: "3", item: { type: "tool_call", name: "Bash", status: "completed" } as never },
      { key: "4", item: { type: "todo", items: [{ text: "Find bug", completed: true }, { text: "Fix bug", completed: false }] } as never },
      { key: "5", item: { type: "assistant_message", text: "Done" } as never },
      { key: "6", item: { type: "error", message: "boom" } as never },
    ], { title: "Session", provider: "claude", model: "m" });
    expect(md).toContain("# Session");
    expect(md).toContain("claude · m");
    expect(md).toContain("## You");
    expect(md).toContain("Fix the bug");
    expect(md).toContain("> Looking");
    expect(md).toContain("**Bash** (completed)");
    expect(md).toContain("- [x] Find bug");
    expect(md).toContain("- [ ] Fix bug");
    expect(md).toContain("## Assistant");
    expect(md).toContain("Done");
    expect(md).toContain("**Error:** boom");
  });
});

async function composerWith(draft: string, width = 80) {
  const ctx = makeCtx();
  const t = await testRender(
    <AppContext.Provider value={ctx as never}>
      <box width={width} height={38}><Composer hostId="h" agentId="a" width={width} /></box>
    </AppContext.Provider>,
    { width, height: 38 },
  );
  await t.renderOnce();
  if (draft) {
    for (const ch of draft) t.mockInput.pressKey(ch);
    await Bun.sleep(20);
    await t.renderOnce();
  }
  return { t, ctx };
}

describe("passthrough", () => {
  test("an unknown / command reaches the agent instead of erroring", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const { t, ctx } = await composerWith("/plan review this");
      t.mockInput.pressEnter();
      await Bun.sleep(30);
      await t.renderOnce();
      expect(ctx.sent).toEqual(["/plan review this"]);
      expect(ctx.ui.getState().history).toEqual(["/plan review this"]);
      expect(ctx.ui.getState().toasts.filter((x) => x.kind === "error")).toEqual([]);
      t.renderer.destroy();
    } finally {
      console.error = origError;
    }
  });

  test("capability-gated /undo and /redo explain clearly instead of passing through", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const { t, ctx } = await composerWith("/undo");
      t.mockInput.pressEnter();
      await Bun.sleep(30);
      await t.renderOnce();
      expect(ctx.sent).toEqual([]);
      expect(ctx.ui.getState().toasts.at(-1)?.text).toContain("Rewind is not supported");
      t.renderer.destroy();
    } finally {
      console.error = origError;
    }
  });
});

describe("slash menu at terminal sizes", () => {
  test.each([132, 80])("the menu and footer render at %i×38", async (width) => {
    const origError = console.error;
    console.error = () => {};
    try {
      const { t, ctx } = await composerWith("/fo", width);
      const frame = t.captureCharFrame();
      expect(frame).toContain("/fork");
      expect(frame).toContain("model m");
      expect(ctx.ui.getState().toasts.filter((x) => x.kind === "error")).toEqual([]);
      t.renderer.destroy();
    } finally {
      console.error = origError;
    }
  });

  test("argument hints render cleanly in the slash menu without duplicate aliases", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const { t } = await composerWith("/b", 132);
      const frame = t.captureCharFrame();
      expect(frame).toContain("/btw");
      expect(frame).toContain("<question>");
      t.renderer.destroy();
    } finally {
      console.error = origError;
    }
  });
});
