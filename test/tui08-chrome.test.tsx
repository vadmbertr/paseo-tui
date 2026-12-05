import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { AppContext } from "../src/stores/context";
import { createSessionStore } from "../src/stores/session";
import { createSettingsStore } from "../src/stores/settings";
import { DEFAULT_SETTINGS } from "../src/config/settings";
import { createUiStore } from "../src/stores/ui";
import { Composer } from "../src/ui/agent/Composer";
import { InlinePrompt } from "../src/ui/agent/InlinePrompt";
import { ThemePickerModal } from "../src/ui/modals/simple";
import { THEMES } from "../src/theme/themes";

/** A focused composer on an agent tab, at the render sizes the spec calls out. */
async function composerWith(draft: string, width: 132 | 80) {
  const store = createSessionStore();
  store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
  store.actions.setActiveHost("h");
  store.actions.setWorkspaces("h", [{ id: "w", projectId: "p", title: "W", status: "idle" } as never]);
  store.actions.setAgents("h", [{ id: "a", status: "idle", cwd: "/repo", workspaceId: "w", updatedAt: new Date().toISOString(), provider: "claude", model: "claude-haiku", title: "A" } as never]);
  const ui = createUiStore();
  ui.actions.selectWorkspace("h", "w");
  ui.actions.updateTabs("h:w", (s) => ({ ...s, tabs: ["a"], active: "a" }));
  ui.actions.setDraft("h:a", draft);
  ui.actions.setFocus("composer");
  const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
  const runtimes = { get: () => ({ fork: async () => "b" }) } as never;
  const t = await testRender(
    <AppContext.Provider value={{ store, ui, runtimes, settings } as never}>
      <box width={width} height={38}><Composer hostId="h" agentId="a" width={width} /></box>
    </AppContext.Provider>,
    { width, height: 38 },
  );
  await Bun.sleep(40);
  await t.renderOnce();
  return { t, ui, store, settings };
}

describe("TUI-08 prompt chrome and pickers", () => {
  test.each([132, 80] as const)("the slash menu renders above the prompt at %ix38", async (width) => {
    const { t, ui } = await composerWith("", width);
    try {
      const frame = t.captureCharFrame();
      // The block: input, metadata line, half-row raised bottom cap (not accent stripe), then the footer row.
      expect(frame).toContain("╹▀");
      const capLine = t.captureSpans().lines.find((l) => l.spans.some((s) => s.text.includes("▀▀")));
      const capSpan = capLine?.spans.find((s) => s.text.includes("▀▀"));
      const capRgb = capSpan ? Array.from(capSpan.fg.buffer).slice(0, 3) : [];
      expect(capRgb).toEqual([20, 20, 20]); // #141414 (opencode2 t.raised), never accent blue
      expect(frame).toContain("shift+tab agents");
      expect(frame).toContain("ctrl+p commands");

      // Open the menu, navigate, execute: "/" lists, ↓ highlights /fork, Enter runs it.
      await t.mockInput.typeText("/for");
      await Bun.sleep(20);
      await t.renderOnce();
      let open = t.captureCharFrame();
      const menuAt = open.indexOf("/fork");
      expect(menuAt).toBeGreaterThan(-1);
      expect(open.indexOf("┃  ")).toBeGreaterThan(menuAt); // the menu sits above the input row
      t.mockInput.pressArrow("down");
      await Bun.sleep(20);
      await t.renderOnce();
      expect(t.captureCharFrame()).toContain("▌/fork");
      t.mockInput.pressEnter();
      await Bun.sleep(30);
      await t.renderOnce();
      expect(ui.getState().tabs["h:w"]!.tabs).toEqual(["a", "b"]);
    } finally {
      t.renderer.destroy();
    }
  });

  test.each([132, 80] as const)("the prompt metadata line shows mode, model and context at %ix38", async (width) => {
    const { t, store } = await composerWith("", width);
    try {
      store.actions.upsertAgent("h", {
        ...store.getState().hosts.h!.agents.a!,
        provider: "router",
        model: "orchestrator",
        currentModeId: "router",
        lastUsage: { contextWindowUsedTokens: 10000, contextWindowMaxTokens: 200000 },
        sessionMetrics: [{ label: "Orchestrator", value: "codex/GPT-5 (high)" }],
      });
      await Bun.sleep(20);
      await t.renderOnce();
      const frame = t.captureCharFrame();
      expect(frame).toContain("model codex/GPT-5 (high)");
      expect(frame).toContain("Orchestrator");
      expect(frame).toContain("10K / 200K tokens (5%)");
      expect(frame).toContain("╹▀");
    } finally {
      t.renderer.destroy();
    }
  });

  test("the theme picker previews live, marks the current theme ▪ and keeps or reverts", async () => {
    const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
    const ui = createUiStore();
    const ctx = { settings, ui } as never;
    const second = THEMES[1]!.name;
    const render = async () => {
      const t = await testRender(
        <AppContext.Provider value={ctx}><ThemePickerModal /></AppContext.Provider>,
        { width: 80, height: 38 },
      );
      await t.renderOnce();
      return t;
    };
    // Enter keeps the highlighted (live-previewed) theme.
    let t = await render();
    try {
      expect(t.captureCharFrame()).toContain("Search themes");
      expect(t.captureCharFrame()).toContain("▪");
      t.mockInput.pressArrow("down");
      await Bun.sleep(20);
      expect(settings.getState().settings.theme).toBe(second);
      t.mockInput.pressEnter();
      await Bun.sleep(20);
      expect(settings.getState().settings.theme).toBe(second);
      expect(ui.getState().modal).toBeNull();
    } finally {
      t.renderer.destroy();
    }
    // Esc throws the preview away.
    settings.actions.update({ theme: DEFAULT_SETTINGS.theme });
    t = await render();
    try {
      t.mockInput.pressArrow("down");
      await Bun.sleep(20);
      expect(settings.getState().settings.theme).toBe(second);
      t.mockInput.pressEscape();
      await Bun.sleep(20);
      expect(settings.getState().settings.theme).toBe(DEFAULT_SETTINGS.theme);
    } finally {
      t.renderer.destroy();
    }
  });

  test("a pending permission answers inline with arrows + Enter, deny included", async () => {
    const store = createSessionStore();
    store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
    store.actions.setActiveHost("h");
    const sent: unknown[] = [];
    const runtimes = {
      get: () => ({ respondToPermission: async (_a: string, _r: string, response: unknown) => { sent.push(response); } }),
    } as never;
    const ui = createUiStore();
    const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
    store.actions.setAgents("h", [{
      id: "a", workspaceId: "w", status: "running", cwd: "/r", updatedAt: new Date().toISOString(), title: "Backend agent", provider: "claude", model: "m",
      pendingPermissions: [{
        id: "p1", kind: "tool", name: "Bash", title: "Run rm -rf build",
        actions: [{ id: "alw", label: "Allow once", behavior: "allow" }, { id: "dny", label: "Deny", behavior: "deny" }],
      }],
    } as never]);
    const t = await testRender(
      <AppContext.Provider value={{ store, ui, runtimes, settings } as never}>
        <box width={100} height={12}><InlinePrompt agentId="a" width={100} /></box>
      </AppContext.Provider>,
      { width: 100, height: 12 },
    );
    try {
      await t.renderOnce();
      const frame = t.captureCharFrame();
      expect(frame).toContain("Backend agent");
      expect(frame).toContain("Run rm -rf build");
      expect(frame).toContain("Allow once");
      // ↓ moves to Deny; Enter sends the deny with the selected action id.
      t.mockInput.pressArrow("down");
      await Bun.sleep(20);
      await t.renderOnce();
      t.mockInput.pressEnter();
      await Bun.sleep(30);
      expect(sent).toEqual([{ behavior: "deny", selectedActionId: "dny" }]);
    } finally {
      t.renderer.destroy();
    }
  });
});
