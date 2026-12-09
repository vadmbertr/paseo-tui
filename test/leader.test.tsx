import { describe, expect, test } from "bun:test";
import { DEFAULT_SETTINGS } from "../src/config/settings";
import { createSettingsStore } from "../src/stores/settings";
import { createSessionStore } from "../src/stores/session";
import { createUiStore, tabsKey } from "../src/stores/ui";
import { dispatchGlobal, installDispatcher, leaderConfig, leaderIsArmed, runCommand, viewShouldIgnore } from "../src/keyboard/dispatch";
import { rememberModel } from "../src/keyboard/commands";
import { conversationScroll } from "../src/ui/agent/conversation-handle";

const key = (name: string, o: Partial<{ ctrl: boolean; shift: boolean; meta: boolean; sequence: string }> = {}) =>
  ({ name, ctrl: false, meta: false, shift: false, sequence: name, ...o });

/** Host "h" with workspace "w" and the given agents; the dispatcher is installed over it. */
function harness(agents: Record<string, unknown>[] = [], keymap: Record<string, string[]> = {}, focus: "composer" | "sidebar" | "main" = "composer") {
  const store = createSessionStore();
  store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
  store.actions.setActiveHost("h");
  store.actions.setWorkspaces("h", [{ id: "w", projectId: "p", title: "W", status: "idle" } as never]);
  if (agents.length) store.actions.setAgents("h", agents as never);
  const ui = createUiStore();
  ui.actions.selectWorkspace("h", "w");
  for (const a of agents) ui.actions.updateTabs(tabsKey("h", "w"), (s) => ({ ...s, tabs: [...s.tabs, a.id as string] }));
  if (agents[0]) ui.actions.updateTabs(tabsKey("h", "w"), (s) => ({ ...s, active: agents[0]!.id as string }));
  ui.actions.setFocus(focus);
  const calls = { cancels: [] as string[], models: [] as string[], thinking: [] as string[], created: [] as unknown[], sent: [] as string[] };
  const runtimes = {
    get: () => ({
      cancel: async (id: string) => { calls.cancels.push(id); },
      setModel: async (_id: string, m: string) => { calls.models.push(m); },
      setThinking: async (_id: string, t: string | null) => { calls.thinking.push(t ?? "default"); },
      createAgent: async (opts: unknown) => { calls.created.push(opts); return { id: `new-${calls.created.length}` }; },
      send: async (_id: string, text: string) => { calls.sent.push(text); },
      providers: async () => ({ entries: [{ provider: "claude", label: "Claude", modes: [{ id: "auto", label: "Auto" }] }] }),
      listModels: async () => ({ models: [{ id: "haiku", label: "Haiku", thinkingOptions: [{ id: "low", label: "Low" }, { id: "high", label: "High" }] }] }),
    }),
  } as never;
  const settings = createSettingsStore({ ...DEFAULT_SETTINGS, keymap }, [], { persist: false });
  let quits = 0;
  installDispatcher({ ui, store, runtimes, settings, quit: () => { quits++; } });
  return { ui, store, runtimes, calls, quits: () => quits, settings };
}

const agent = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, status: "idle", cwd: "/r", workspaceId: "w", updatedAt: new Date().toISOString(), provider: "claude", model: "haiku", title: id, ...extra }) as never;

describe("leader chords", () => {
  test("the leader key arms, runs the chorded command, and its default is ctrl+x", () => {
    expect(leaderConfig()).toEqual({ keys: ["ctrl+x"], timeoutMs: 2000 });
    const h = harness([agent("a")]);
    expect(dispatchGlobal(key("x", { ctrl: true }))).toBe(true);
    expect(leaderIsArmed()).toBe(true);
    expect(h.quits()).toBe(0);
    expect(dispatchGlobal(key("q"))).toBe(true); // chord: leader+q quits
    expect(h.quits()).toBe(1);
    expect(leaderIsArmed()).toBe(false);
  });

  test("the chord times out and the late key types normally", async () => {
    const h = harness([], { "leader.timeoutMs": ["15"] });
    expect(dispatchGlobal(key("x", { ctrl: true }))).toBe(true);
    await Bun.sleep(40);
    expect(leaderIsArmed()).toBe(false);
    expect(dispatchGlobal(key("q"))).toBe(false); // bare q is text again
    expect(h.quits()).toBe(0);
  });

  test("a non-chord key cancels the chord and flows through untouched", () => {
    const h = harness([agent("a")]);
    expect(dispatchGlobal(key("x", { ctrl: true }))).toBe(true);
    expect(dispatchGlobal(key("z"))).toBe(false); // cancels, and z is text
    expect(dispatchGlobal(key("q"))).toBe(false); // no chord: q is text
    expect(h.quits()).toBe(0);
  });

  test("the leader key itself is configurable", () => {
    const h = harness([agent("a")], { "leader.key": ["ctrl+g"] });
    expect(leaderConfig().keys).toEqual(["ctrl+g"]);
    expect(dispatchGlobal(key("x", { ctrl: true }))).toBe(false); // no longer the leader
    expect(dispatchGlobal(key("g", { ctrl: true }))).toBe(true);
    expect(dispatchGlobal(key("q"))).toBe(true);
    expect(h.quits()).toBe(1);
  });

  test("bare printable keys never fire commands while the prompt is focused", () => {
    const h = harness([agent("a")]);
    for (const k of ["n", "q", "i", "m", "p", "x"]) expect(dispatchGlobal(key(k))).toBe(false);
    expect(viewShouldIgnore(key("n"))).toBe(false);
    expect(h.ui.getState().modal).toBeNull();
  });
});

describe("prompt keeps focus", () => {
  test("Esc once arms interrupt with notice; second Esc stops the running turn and keeps the prompt focused", async () => {
    const h = harness([agent("a", { status: "running" })]);
    expect(dispatchGlobal(key("escape"))).toBe(true);
    await Bun.sleep(20);
    expect(h.calls.cancels).toEqual([]); // 1st Esc only arms
    expect(h.ui.getState().interruptArmed?.key).toBe("h:a");
    expect(h.ui.getState().toasts.at(-1)?.text).toBe("Press Esc again to interrupt");
    expect(h.ui.getState().focus).toBe("composer");

    expect(dispatchGlobal(key("escape"))).toBe(true);
    await Bun.sleep(20);
    expect(h.calls.cancels).toEqual(["a"]); // 2nd Esc interrupts
    expect(h.ui.getState().interruptArmed).toBeNull();
    expect(h.ui.getState().focus).toBe("composer");

    const idle = harness([agent("a")]);
    expect(dispatchGlobal(key("escape"))).toBe(false); // nothing to stop
    expect(idle.ui.getState().focus).toBe("composer");
  });

  test("leader+n starts a session from agentDefaults without a dialog and keeps the prompt focused", async () => {
    const h = harness([], {
      // defaults applied through settings
    } as never);
    h.settings.actions.update({ agentDefaults: { provider: "claude", model: "haiku", modeId: "auto" } });
    expect(dispatchGlobal(key("x", { ctrl: true }))).toBe(true);
    expect(dispatchGlobal(key("n"))).toBe(true);
    await Bun.sleep(20);
    expect(h.calls.created).toEqual([{
      workspaceId: "w",
      config: { provider: "claude/haiku", modeId: "auto" },
    }]);
    expect(h.ui.getState().tabs[tabsKey("h", "w")]?.active).toBe("new-1");
    expect(h.ui.getState().focus).toBe("composer");
    expect(h.ui.getState().modal).toBeNull();
  });
});

describe("tab commands", () => {
  test("ctrl+tab / alt+down and ctrl+shift+tab / alt+up cycle tabs while typing", () => {
    const h = harness([agent("a"), agent("b"), agent("c")]);
    expect(dispatchGlobal(key("tab", { ctrl: true }))).toBe(true);
    expect(h.ui.getState().tabs[tabsKey("h", "w")]?.active).toBe("b");
    expect(dispatchGlobal(key("down", { meta: true }))).toBe(true);
    expect(h.ui.getState().tabs[tabsKey("h", "w")]?.active).toBe("c");
    expect(dispatchGlobal(key("tab", { ctrl: true, shift: true }))).toBe(true);
    expect(h.ui.getState().tabs[tabsKey("h", "w")]?.active).toBe("b");
    expect(dispatchGlobal(key("up", { meta: true }))).toBe(true);
    expect(h.ui.getState().tabs[tabsKey("h", "w")]?.active).toBe("a");
  });

  test("leader+1..0 and ctrl+1..0 jump to tab 1..10", () => {
    const h = harness([agent("a"), agent("b")]);
    expect(dispatchGlobal(key("x", { ctrl: true }))).toBe(true);
    expect(dispatchGlobal(key("2"))).toBe(true);
    expect(h.ui.getState().tabs[tabsKey("h", "w")]?.active).toBe("b");
    expect(dispatchGlobal(key("1", { ctrl: true }))).toBe(true);
    expect(h.ui.getState().tabs[tabsKey("h", "w")]?.active).toBe("a");
  });

  test("leader+w closes the tab and ctrl+shift+t reopens it", () => {
    const h = harness([agent("a"), agent("b")]);
    expect(dispatchGlobal(key("x", { ctrl: true }))).toBe(true);
    expect(dispatchGlobal(key("2"))).toBe(true); // goto tab 2
    expect(dispatchGlobal(key("x", { ctrl: true }))).toBe(true);
    expect(dispatchGlobal(key("w"))).toBe(true); // close it
    let tabs = h.ui.getState().tabs[tabsKey("h", "w")]!;
    expect(tabs.tabs).toEqual(["a"]);
    expect(dispatchGlobal(key("t", { ctrl: true, shift: true }))).toBe(true);
    tabs = h.ui.getState().tabs[tabsKey("h", "w")]!;
    expect(tabs.tabs).toEqual(["a", "b"]);
    expect(tabs.active).toBe("b");
  });
});

describe("model and thinking cycling", () => {
  test("f2 cycles the agent's recent models in place", async () => {
    const h = harness([agent("a")]);
    rememberModel("a", "sonnet"); // one earlier model this session
    expect(dispatchGlobal(key("f2"))).toBe(true);
    await Bun.sleep(20);
    expect(h.calls.models).toEqual(["sonnet"]);
    expect(dispatchGlobal(key("f2", { shift: true }))).toBe(true);
    await Bun.sleep(20);
    expect(h.calls.models).toEqual(["sonnet", "sonnet"]); // the fake runtime doesn't move the agent's model
  });

  test("f2 with no other recent model says so instead of guessing", async () => {
    const h = harness([agent("mB")]);
    expect(dispatchGlobal(key("f2"))).toBe(true);
    await Bun.sleep(20);
    expect(h.calls.models).toEqual([]);
  });

  test("ctrl+t cycles the model's thinking levels", async () => {
    const h = harness([agent("a", { thinkingOptionId: "low" })]);
    expect(dispatchGlobal(key("t", { ctrl: true }))).toBe(true);
    await Bun.sleep(20);
    expect(h.calls.thinking).toEqual(["high"]);
  });
});

describe("conversation scrolling from the prompt", () => {
  test("page/half/top/bottom keys move the conversation while the composer keeps focus", () => {
    const h = harness([agent("a")]);
    const calls: string[] = [];
    conversationScroll.current = {
      scrollBy: (dy: number) => calls.push(`by ${dy}`),
      scrollTo: (y: number) => calls.push(`to ${y}`),
      scrollHeight: 400,
      height: 24,
    } as never;
    try {
      expect(h.ui.getState().focus).toBe("composer");
      expect(dispatchGlobal(key("pageup"))).toBe(true);
      expect(dispatchGlobal(key("pagedown"))).toBe(true);
      expect(dispatchGlobal(key("b", { ctrl: true, meta: true }))).toBe(true);
      expect(dispatchGlobal(key("u", { ctrl: true, meta: true }))).toBe(true);
      expect(dispatchGlobal(key("d", { ctrl: true, meta: true }))).toBe(true);
      expect(dispatchGlobal(key("g", { ctrl: true }))).toBe(true);
      expect(dispatchGlobal(key("g", { ctrl: true, meta: true }))).toBe(true);
      expect(dispatchGlobal(key("end", { meta: true }))).toBe(true);
      expect(calls).toEqual(["by -22", "by 22", "by -22", "by -11", "by 11", "to 0", "to 400", "to 400"]);
      expect(h.ui.getState().focus).toBe("composer");
    } finally {
      conversationScroll.current = null;
    }
  });
});

describe("ctrl+c and ctrl+d semantics", () => {
  test("the leader key does not swallow the composer's own quit keys", () => {
    // Ctrl+C / Ctrl+D live in app-root's key handler (composerHandle), not the
    // dispatcher — the dispatcher must leave them unmatched so that handler sees them.
    const h = harness([agent("a")]);
    expect(viewShouldIgnore(key("c", { ctrl: true }))).toBe(false);
    expect(viewShouldIgnore(key("d", { ctrl: true }))).toBe(false);
    expect(h.quits()).toBe(0);
  });

  test("palette commands still run by id", () => {
    const h = harness([agent("a")]);
    runCommand("agent.new");
    expect(h.ui.getState().modal).toEqual({ kind: "newAgent" });
  });
});

// ── The empty-workspace home prompt ────────────────────────────────────────────
import { testRender } from "@opentui/react/test-utils";
import { AppContext } from "../src/stores/context";
import { WORDMARK, WorkspacePane } from "../src/ui/workspace/WorkspacePane";

test("an empty workspace shows an always-focused home prompt; Enter starts a session and sends", async () => {
  expect(WORDMARK).toHaveLength(4);
  expect(WORDMARK[0]?.trimEnd()).toBe("█▀▀█"); // uppercase P cap rises above lowercase aseo
  expect(WORDMARK[1]).toBe("█  █ ▄▄▄▄ ▄▄▄▄ ▄▄▄▄ ▄▄▄▄"); // uniform x-height across a, s, e, o
  expect(WORDMARK[3]).toEndWith("█▄▄█"); // o matches full lowercase baseline height of a, s, e

  const origError = console.error;
  console.error = () => {};
  try {
    const h = harness([], {});
    h.settings.actions.update({ agentDefaults: { provider: "claude", model: "haiku" } });
    const t = await testRender(
      <AppContext.Provider value={{ ui: h.ui, store: h.store, runtimes: h.runtimes, settings: h.settings, quit: () => {} } as never}>
        <box width={80} height={20}><WorkspacePane width={80} height={20} /></box>
      </AppContext.Provider>,
      { width: 80, height: 20 },
    );
    await t.renderOnce();
    expect(t.captureCharFrame()).toContain("Ask anything");
    expect(h.ui.getState().focus).toBe("composer"); // focused without any interaction
    for (const ch of "hello") t.mockInput.pressKey(ch);
    await Bun.sleep(20);
    await t.renderOnce();
    t.mockInput.pressEnter();
    await Bun.sleep(30);
    await t.renderOnce();
    expect(h.calls.created).toEqual([{ workspaceId: "w", config: { provider: "claude/haiku", modeId: "auto" }, prompt: "hello" }]); // mode falls back to the provider default
    expect(h.ui.getState().tabs[tabsKey("h", "w")]?.active).toBe("new-1");
    expect(h.ui.getState().focus).toBe("composer");
    t.renderer.destroy();
  } finally {
    console.error = origError;
  }
});

test("when no workspace exists yet, shows start chat at default location and only opens workspace on session start", async () => {
  const origError = console.error;
  console.error = () => {};
  try {
    const store = createSessionStore();
    store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
    store.actions.setActiveHost("h");
    store.actions.setWorkspaces("h", []);
    const ui = createUiStore();
    const settings = createSettingsStore({ ...DEFAULT_SETTINGS, agentDefaults: { provider: "claude", model: "haiku" } }, [], { persist: false });
    const opened: { path: string; create: boolean }[] = [];
    const created: unknown[] = [];
    const runtimes = {
      get: () => ({
        openFolder: async (path: string, create: boolean) => {
          opened.push({ path, create });
          store.actions.upsertWorkspace("h", { id: "w-default", projectId: "p", workspaceDirectory: path, title: "default", status: "idle" } as never);
          return { id: "w-default" };
        },
        createAgent: async (opts: unknown) => {
          created.push(opts);
          return { id: "new-default-1" };
        },
        providers: async () => ({ entries: [{ provider: "claude", label: "Claude", modes: [{ id: "auto", label: "Auto" }] }] }),
      }),
    } as never;

    const t = await testRender(
      <AppContext.Provider value={{ ui, store, runtimes, settings, quit: () => {} } as never}>
        <box width={90} height={22}><WorkspacePane width={90} height={22} /></box>
      </AppContext.Provider>,
      { width: 90, height: 22 },
    );
    await t.renderOnce();
    const initialFrame = t.captureCharFrame();
    const lines = initialFrame.split("\n");
    const capRow = lines.find((l) => l.includes("█▀▀█"));
    const xRow = lines.find((l) => l.includes("█  █ ▄▄▄▄ ▄▄▄▄ ▄▄▄▄ ▄▄▄▄"));
    expect(capRow?.indexOf("█▀▀█")).toBe(xRow?.indexOf("█  █"));
    expect(initialFrame).toContain("█    █▄▄█ ▄▄▄█ █▄▄▄ █▄▄█");
    expect(initialFrame).toContain("Ask anything");
    expect(initialFrame).not.toContain("Select a workspace");
    // Default location is NOT added as a workspace merely by opening the TUI.
    expect(opened).toEqual([]);
    expect(ui.getState().selectedWorkspace.h).toBeUndefined();

    // Initiating a session opens the default location as a workspace and starts the session.
    for (const ch of "start here") t.mockInput.pressKey(ch);
    await Bun.sleep(20);
    await t.renderOnce();
    t.mockInput.pressEnter();
    await Bun.sleep(30);
    await t.renderOnce();

    expect(opened).toEqual([{ path: process.cwd(), create: false }]);
    expect(ui.getState().selectedWorkspace.h).toBe("w-default");
    expect(created).toEqual([{ workspaceId: "w-default", config: { provider: "claude/haiku", modeId: "auto" }, prompt: "start here" }]);
    expect(ui.getState().tabs[tabsKey("h", "w-default")]?.active).toBe("new-default-1");
    t.renderer.destroy();
  } finally {
    console.error = origError;
  }
});

test("when a workspace without sessions already exists and nothing is selected, start chat still shows and focuses cleanly", async () => {
  const origError = console.error;
  console.error = () => {};
  try {
    const store = createSessionStore();
    store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
    store.actions.setActiveHost("h");
    store.actions.setProjects("h", [{ projectId: "p", projectDisplayName: "EmptyProj" } as never]);
    store.actions.setWorkspaces("h", [
      { id: "w-empty", projectId: "p", workspaceDirectory: "/workspace/empty-proj", title: "empty-proj", status: "idle" } as never,
    ]);
    store.actions.setAgents("h", []);
    const ui = createUiStore();
    const settings = createSettingsStore({ ...DEFAULT_SETTINGS, agentDefaults: { provider: "claude", model: "haiku" } }, [], { persist: false });
    const opened: { path: string; create: boolean }[] = [];
    const created: unknown[] = [];
    const runtimes = {
      get: () => ({
        openFolder: async (path: string, create: boolean) => {
          opened.push({ path, create });
          store.actions.upsertWorkspace("h", { id: "w-cwd", projectId: "p2", workspaceDirectory: path, title: "cwd", status: "idle" } as never);
          return { id: "w-cwd" };
        },
        createAgent: async (opts: unknown) => {
          created.push(opts);
          return { id: "new-empty-1" };
        },
        providers: async () => ({ entries: [{ provider: "claude", label: "Claude", modes: [{ id: "auto", label: "Auto" }] }] }),
      }),
    } as never;

    const { AppRoot } = await import("../src/app-root");
    const t = await testRender(<AppRoot state={{ ui, store, runtimes, settings }} />, { width: 132, height: 28 });
    await Bun.sleep(25);
    await t.renderOnce();

    // Even with an existing sessionless workspace and no selectedWorkspace, start chat is shown & focused.
    const initial = t.captureCharFrame();
    expect(initial).toContain("Ask anything");
    expect(initial).not.toContain("Select a workspace");
    expect(ui.getState().focus).toBe("composer");
    expect(opened).toEqual([]);

    // Selecting that sessionless workspace from the sidebar focuses HomeComposer so typing works right away.
    ui.actions.setFocus("sidebar");
    await Bun.sleep(20);
    await t.renderOnce();
    t.mockInput.pressEnter();
    await Bun.sleep(30);
    await t.renderOnce();
    expect(ui.getState().selectedWorkspace.h).toBe("w-empty");
    expect(ui.getState().focus).toBe("composer");
    expect(t.captureCharFrame()).toContain("/workspace/empty-proj");

    for (const ch of "hi empty") t.mockInput.pressKey(ch);
    await Bun.sleep(20);
    await t.renderOnce();
    t.mockInput.pressEnter();
    await Bun.sleep(30);
    await t.renderOnce();
    expect(created).toEqual([{ workspaceId: "w-empty", config: { provider: "claude/haiku", modeId: "auto" }, prompt: "hi empty" }]);
    expect(opened).toEqual([]); // reused selected workspace without opening default cwd
    t.renderer.destroy();
  } finally {
    console.error = origError;
  }
});
