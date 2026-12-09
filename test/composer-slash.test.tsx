import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { AppContext } from "../src/stores/context";
import { createSessionStore } from "../src/stores/session";
import { createSettingsStore } from "../src/stores/settings";
import { DEFAULT_SETTINGS } from "../src/config/settings";
import { createUiStore } from "../src/stores/ui";
import { Composer } from "../src/ui/agent/Composer";
import { visibleSlash } from "../src/ui/agent/slash";

/** A composer on a focused agent tab, with a draft already typed. */
async function composerWith(
  draft: string,
  width = 70,
  extraRuntime?: Record<string, unknown>,
) {
  const store = createSessionStore();
  store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
  store.actions.setActiveHost("h");
  store.actions.setWorkspaces("h", [{ id: "w", projectId: "p", title: "W", status: "idle" } as never]);
  store.actions.setAgents("h", [{ id: "a", status: "idle", cwd: "/r", workspaceId: "w", updatedAt: new Date().toISOString(), provider: "claude", model: "claude-haiku", title: "A" } as never]);
  const ui = createUiStore();
  ui.actions.selectWorkspace("h", "w");
  ui.actions.updateTabs("h:w", (s) => ({ ...s, tabs: ["a"], active: "a" }));
  ui.actions.setDraft("h:a", draft);
  ui.actions.setFocus("composer");
  const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
  const runtimeObj = { fork: async () => "b", ...extraRuntime };
  const runtimes = { get: () => runtimeObj } as never;
  const heights: number[] = [];
  const t = await testRender(
    <AppContext.Provider value={{ store, ui, runtimes, settings } as never}>
      <box width={width} height={24}><Composer hostId="h" agentId="a" width={width} onHeight={(height) => { heights.push(height); }} /></box>
    </AppContext.Provider>,
    { width, height: 24 },
  );
  await Bun.sleep(40);
  await t.renderOnce();
  return { t, ui, store, heights };
}

test.each([104, 52])("the composer shows the routed model, agent, permissions, and context at width %i", async (width) => {
  const { t, store, heights } = await composerWith("", width);
  try {
    const agent = {
      ...store.getState().hosts.h!.agents.a!,
      provider: "router",
      model: "orchestrator",
      currentModeId: "router",
      lastUsage: { contextWindowUsedTokens: 10000, contextWindowMaxTokens: 200000 },
    };
    for (const value of ["codex/GPT-5 (high)", "antigravity/gemini-4-neon (medium)"]) {
      store.actions.upsertAgent("h", { ...agent, sessionMetrics: [{ label: "Orchestrator", value }] });
      await Bun.sleep(20);
      await t.renderOnce();
      const frame = t.captureCharFrame();
      expect(frame).toContain(`model ${value}`);
      expect(frame).toContain("10K / 200K tokens (5%)");
      if (width >= 100) expect(frame).toContain("full-access");
    }
    expect(heights.at(-1)).toBe(width === 52 ? 7 : 6);
    store.actions.upsertAgent("h", {
      ...agent,
      lastUsage: undefined,
      sessionMetrics: [{ label: "Orchestrator", value: "antigravity/gemini-4-neon (medium)" }],
      persistence: {
        provider: "router",
        sessionId: "restored",
        metadata: { pluginProviderPersistence: { data: { activeBackingAgentId: "backing", contextUsage: agent.lastUsage } } },
      },
    });
    await Bun.sleep(20);
    await t.renderOnce();
    expect(t.captureCharFrame()).toContain("10K / 200K tokens (5%)");
    store.actions.upsertAgent("h", { ...agent, lastUsage: undefined });
    await Bun.sleep(20);
    await t.renderOnce();
    expect(t.captureCharFrame()).not.toContain("tokens");
    expect(heights.at(-1)).toBe(6);
  } finally {
    t.renderer.destroy();
  }
});

describe("the composer's / menu", () => {
  test("↓ highlights a command and Enter runs it", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const { t, ui } = await composerWith("/fo");
      try {
        // "/fo" narrows the menu to /fork; ↓ highlights it.
        t.mockInput.pressArrow("down");
        await Bun.sleep(20);
        await t.renderOnce();
        expect(t.captureCharFrame()).toContain("▌/fork");

        t.mockInput.pressEnter();
        await Bun.sleep(30);
        await t.renderOnce();
        // Enter ran the highlighted command, not an exact-name lookup.
        expect(ui.getState().tabs["h:w"]!.tabs).toEqual(["a", "b"]);
        expect(ui.getState().drafts["h:a"] ?? "").toBe(""); // the draft went with it
      } finally {
        t.renderer.destroy();
      }
    } finally {
      console.error = origError;
    }
  });

  test("↑ starts at the last match and typing resets the pick", async () => {
    const { t, ui, store } = await composerWith("");
    try {
      const last = visibleSlash({ ui, store, runtimes: {} as never }).map((c) => c.name).sort().at(-1)!;
      await t.mockInput.typeText("/");
      await Bun.sleep(20);
      await t.renderOnce();
      t.mockInput.pressArrow("up");
      await Bun.sleep(20);
      await t.renderOnce();
      expect(t.captureCharFrame()).toContain(`▌/${last}`);

      await t.mockInput.typeText("fork");
      await Bun.sleep(20);
      await t.renderOnce();
      expect(t.captureCharFrame()).not.toContain("▌"); // no highlight after typing
      t.mockInput.pressEnter();
      await Bun.sleep(30);
      await t.renderOnce();
      // Enter fell back to the typed name: /fork forked, no stale-menu run.
      expect(ui.getState().tabs["h:w"]!.tabs).toEqual(["a", "b"]);
      expect(ui.getState().toasts.at(-1)).toMatchObject({ text: "Forked into a new tab", kind: "success" });
    } finally {
      t.renderer.destroy();
    }
  });

  test("/cd proposes directories under . above the prompt, ↑↓/Tab descends, and Enter opens", async () => {
    const listed: string[] = [];
    const opened: string[] = [];
    const dirs: Record<string, string[]> = {
      "/r/": [".git", "alpha", "beta"],
      "/r/alpha/": ["nested", "other"],
    };
    const { t, ui } = await composerWith("", 70, {
      listDirs: async (p: string) => {
        listed.push(p);
        return dirs[p] ?? [];
      },
      openFolder: async (path: string) => {
        opened.push(path);
        return { id: "w-next" };
      },
    });
    try {
      await t.mockInput.typeText("/cd");
      await Bun.sleep(30);
      await t.renderOnce();
      expect(listed).toEqual(["/r/"]);
      const frame = t.captureCharFrame();
      // Directory proposals sit above the prompt row, and hidden dirs stay out until "." is typed.
      expect(frame).toContain("┃ alpha/");
      expect(frame).toContain("┃ beta/");
      expect(frame).not.toContain(".git/");
      expect(frame.indexOf("┃ alpha/")).toBeLessThan(frame.indexOf("┃  /cd"));

      // ↓ highlights alpha/, Tab descends into /cd alpha/ and lists its subdirectories.
      t.mockInput.pressArrow("down");
      await Bun.sleep(20);
      await t.renderOnce();
      expect(t.captureCharFrame()).toContain("▌ alpha/");

      t.mockInput.pressTab();
      await Bun.sleep(30);
      await t.renderOnce();
      expect(ui.getState().drafts["h:a"]).toBe("/cd alpha/");
      expect(listed).toEqual(["/r/", "/r/alpha/"]);
      expect(t.captureCharFrame()).toContain("┃ alpha/nested/");
      expect(t.captureCharFrame()).toContain("┃ alpha/other/");

      // ↓ twice highlights alpha/other/, Enter switches to /r/alpha/other.
      t.mockInput.pressArrow("down");
      t.mockInput.pressArrow("down");
      await Bun.sleep(20);
      await t.renderOnce();
      expect(t.captureCharFrame()).toContain("▌ alpha/other/");

      t.mockInput.pressEnter();
      await Bun.sleep(30);
      await t.renderOnce();
      expect(opened).toEqual(["/r/alpha/other"]);
      expect(ui.getState().selectedWorkspace.h).toBe("w-next");
      expect(ui.getState().drafts["h:a"] ?? "").toBe("");
    } finally {
      t.renderer.destroy();
    }
  });

  test("bare /cd + Enter without arrow selection opens AddFolderModal seeded at .", async () => {
    const { t, ui } = await composerWith("/cd", 70, {
      listDirs: async () => ["alpha", "beta"],
    });
    try {
      t.mockInput.pressEnter();
      await Bun.sleep(30);
      await t.renderOnce();
      expect(ui.getState().modal).toEqual({ kind: "addFolder", initialPath: "/r/" });
    } finally {
      t.renderer.destroy();
    }
  });
});
