import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { DEFAULT_SETTINGS } from "../src/config/settings";
import { AppContext } from "../src/stores/context";
import { loadUiState, persistUiState } from "../src/stores/persist";
import { createSessionStore } from "../src/stores/session";
import { createSettingsStore } from "../src/stores/settings";
import { createUiStore } from "../src/stores/ui";
import { Composer } from "../src/ui/agent/Composer";
import { browseHistory, HISTORY_MAX, pushHistory, shouldBrowse } from "../src/ui/agent/history";

describe("prompt history model", () => {
  test("newest first; blanks and an immediate repeat are skipped; capped", () => {
    let h: readonly string[] = [];
    h = pushHistory(h, "  first ");
    h = pushHistory(h, "second");
    expect(h).toEqual(["second", "first"]);
    expect(pushHistory(h, "second")).toBe(h);
    expect(pushHistory(h, "   ")).toBe(h);
    expect(pushHistory(h, "first")).toEqual(["first", "second", "first"]);
    let big: readonly string[] = [];
    for (let i = 0; i < HISTORY_MAX + 5; i++) big = pushHistory(big, `p${i}`);
    expect(big).toHaveLength(HISTORY_MAX);
    expect(big[0]).toBe(`p${HISTORY_MAX + 4}`);
  });

  test("walking back and forth returns to what was being typed", () => {
    const h = ["c", "b", "a"];
    let step = browseHistory(h, null, "older", "draft")!;
    expect(step.text).toBe("c");
    step = browseHistory(h, step.state, "older", "c")!;
    step = browseHistory(h, step.state, "older", "b")!;
    expect(step.text).toBe("a");
    expect(browseHistory(h, step.state, "older", "a")).toBeNull(); // oldest: stay
    step = browseHistory(h, step.state, "newer", "a")!;
    expect(step.text).toBe("b");
    step = browseHistory(h, step.state, "newer", "b")!;
    step = browseHistory(h, step.state, "newer", "c")!;
    expect(step).toEqual({ text: "draft", state: null });
    expect(browseHistory(h, null, "newer", "x")).toBeNull();
    expect(browseHistory([], null, "older", "x")).toBeNull();
  });

  test("Up only walks from an empty box; inside a recalled multi-line prompt it walks at the edges", () => {
    expect(shouldBrowse("older", "", 0, false)).toBe(true);
    expect(shouldBrowse("older", "typed", 5, false)).toBe(false);
    expect(shouldBrowse("newer", "", 0, false)).toBe(false);
    const multi = "one\ntwo\nthree";
    expect(shouldBrowse("older", multi, multi.length, true)).toBe(false); // cursor on the last line: move up in the text
    expect(shouldBrowse("older", multi, 2, true)).toBe(true);
    expect(shouldBrowse("newer", multi, 2, true)).toBe(false);
    expect(shouldBrowse("newer", multi, multi.length, true)).toBe(true);
  });

  test("history survives a restart; junk entries are dropped", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "paseo-tui-")), "state.json");
    const ui = createUiStore();
    const stop = persistUiState(ui, file, 5);
    ui.actions.recordPrompt("fix the bug");
    ui.actions.recordPrompt("add tests");
    await Bun.sleep(30);
    stop();
    expect(loadUiState(file).history).toEqual(["add tests", "fix the bug"]);
    await Bun.write(file, JSON.stringify({ history: ["ok", 3, "", null] }));
    expect(loadUiState(file).history).toEqual(["ok"]);
  });
});

async function composer(history: string[], send: (text: string) => void = () => {}) {
  const store = createSessionStore();
  store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
  store.actions.setActiveHost("h");
  store.actions.setAgents("h", [{ id: "a", status: "idle", cwd: "/r", workspaceId: "w", updatedAt: new Date().toISOString(), provider: "claude", model: "m", title: "A" } as never]);
  const ui = createUiStore({ history });
  ui.actions.setFocus("composer");
  const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
  const runtimes = { get: () => ({ send: async (_id: string, text: string) => send(text) }) } as never;
  const t = await testRender(
    <AppContext.Provider value={{ store, ui, runtimes, settings }}>
      <box width={80} height={20}><Composer hostId="h" agentId="a" width={80} /></box>
    </AppContext.Provider>,
    { width: 80, height: 20 },
  );
  await t.renderOnce();
  const tick = async () => {
    await Bun.sleep(15);
    await t.renderOnce();
  };
  return { t, ui, tick };
}

describe("composer prompt history", () => {
  test("Up in an empty box recalls prompts, Down returns to the draft, typing stops the walk", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const { t, ui, tick } = await composer(["second prompt", "first prompt"]);
      t.mockInput.pressArrow("up");
      await tick();
      expect(ui.getState().drafts["h:a"]).toBe("second prompt");
      t.mockInput.pressArrow("up");
      await tick();
      expect(ui.getState().drafts["h:a"]).toBe("first prompt");
      t.mockInput.pressArrow("down");
      await tick();
      t.mockInput.pressArrow("down");
      await tick();
      expect(ui.getState().drafts["h:a"]).toBeUndefined(); // back to the empty draft
      // With text typed, Up belongs to the text field and leaves the history alone.
      t.mockInput.pressKey("x");
      await tick();
      t.mockInput.pressArrow("up");
      await tick();
      expect(ui.getState().drafts["h:a"]).toBe("x");
      // Editing a recalled prompt ends the walk: Up no longer swaps it for an older one.
      t.mockInput.pressBackspace();
      await tick();
      t.mockInput.pressArrow("up");
      await tick();
      expect(ui.getState().drafts["h:a"]).toBe("second prompt");
      t.mockInput.pressKey("!");
      await tick();
      t.mockInput.pressArrow("up");
      await tick();
      expect(ui.getState().drafts["h:a"]).toBe("second prompt!");
      t.renderer.destroy();
    } finally {
      console.error = origError;
    }
  });

  test("a sent prompt is recorded and becomes the first thing Up recalls", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const sent: string[] = [];
      const { t, ui, tick } = await composer([], (x) => sent.push(x));
      for (const ch of "hello there") t.mockInput.pressKey(ch);
      await tick();
      t.mockInput.pressEnter();
      await tick();
      expect(sent).toEqual(["hello there"]);
      expect(ui.getState().history).toEqual(["hello there"]);
      t.mockInput.pressArrow("up");
      await tick();
      expect(ui.getState().drafts["h:a"]).toBe("hello there");
      t.renderer.destroy();
    } finally {
      console.error = origError;
    }
  });
});
