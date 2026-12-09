import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { AppContext } from "../src/stores/context";
import { createSessionStore } from "../src/stores/session";
import { createSettingsStore } from "../src/stores/settings";
import { DEFAULT_SETTINGS } from "../src/config/settings";
import { createUiStore, tabsKey } from "../src/stores/ui";
import { dispatchGlobal, installDispatcher, runCommand } from "../src/keyboard/dispatch";
import { COMMANDS } from "../src/keyboard/commands";
import { SessionDock } from "../src/ui/agent/SessionDock";
import { Composer } from "../src/ui/agent/Composer";

const key = (name: string, o: Partial<{ ctrl: boolean; shift: boolean; meta: boolean; sequence: string }> = {}) =>
  ({ name, ctrl: false, meta: false, shift: false, sequence: name, ...o });

const iso = () => new Date().toISOString();

/** Host "h", workspace "w", one parent agent "a" plus optional children (via Paseo delegation labels). */
function harness(children: Record<string, unknown>[] = []) {
  const store = createSessionStore();
  store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws", serverId: "srv" } as never);
  store.actions.setActiveHost("h");
  store.actions.setWorkspaces("h", [{ id: "w", projectId: "p", title: "W", status: "idle" } as never]);
  store.actions.setAgents("h", [
    { id: "a", status: "idle", cwd: "/r", workspaceId: "w", updatedAt: iso(), provider: "claude", title: "Parent" } as never,
    ...children,
  ] as never);
  const ui = createUiStore();
  ui.actions.selectWorkspace("h", "w");
  ui.actions.updateTabs(tabsKey("h", "w"), (s) => ({ ...s, tabs: ["a"], active: "a" }));
  ui.actions.setFocus("composer");
  const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
  const calls = { cancels: [] as string[], kills: [] as string[], created: [] as unknown[], written: [] as string[], listed: 0, dropped: 0 };
  const observers: Record<string, { snapshot?: unknown; update?: (e: unknown) => void; error?: (e: unknown) => void }[]> = {};
  const runtime = {
    cancel: async (id: string) => { calls.cancels.push(id); },
    dropShell: () => { calls.dropped++; },
    api: {
      workspaces: {
        ref: (workspaceId: string) => ({
          terminals: {
            create: async (opts: unknown) => {
              calls.created.push(opts);
              return { id: `t${calls.created.length}`, write: (text: string) => { calls.written.push(text); } };
            },
            list: async () => {
              calls.listed++;
              return { entries: [{ id: "pty1", workspaceId, cwd: "/r", name: "paseo-tui shell" }] };
            },
          },
        }),
      },
      terminals: { ref: (id: string) => ({ kill: async () => { calls.kills.push(id); } }) },
      daemon: {
        observeTerminal: (id: string, _write: unknown) => ({
          ready: Promise.resolve({}),
          subscribe: (o: { snapshot?: unknown; update?: (e: unknown) => void; error?: (e: unknown) => void }) => {
            (observers[id] ??= []).push(o);
          },
        }),
      },
    },
  };
  const runtimes = { get: () => runtime } as never;
  installDispatcher({ ui, store, runtimes, settings, quit: () => {} });
  return { ui, store, settings, runtimes, calls, observers, runtime };
}

const child = (id: string, title: string, status = "running", extra: Record<string, unknown> = {}) =>
  ({
    id, title, workspaceId: "w", status, cwd: "/r", provider: "claude", updatedAt: iso(),
    labels: { "paseo.parent-agent-id": "a", "paseo.parent-server-id": "srv" }, ...extra,
  }) as never;

const renderDock = async (h: ReturnType<typeof harness>, width = 70) => {
  const t = await testRender(
    <AppContext.Provider value={{ store: h.store, ui: h.ui, runtimes: h.runtimes, settings: h.settings } as never}>
      <box width={width} height={14}><SessionDock hostId="h" workspaceId="w" agentId="a" width={width} /></box>
    </AppContext.Provider>,
    { width, height: 14 },
  );
  await Bun.sleep(30);
  await t.renderOnce();
  return t;
};

describe("opening the dock", () => {
  test("ctrl+down, <leader>down, and <leader>d open the dock on Subagents when subagents exist", () => {
    const h = harness([child("c1", "Fixer")]);
    expect(dispatchGlobal(key("down", { ctrl: true }))).toBe(true);
    expect(h.ui.getState().dock).toMatchObject({ tab: "subagents", selected: 0 });

    const h2 = harness([child("c1", "Fixer")]);
    expect(dispatchGlobal(key("x", { ctrl: true }))).toBe(true); // leader arms
    expect(dispatchGlobal(key("down"))).toBe(true);
    expect(h2.ui.getState().dock?.tab).toBe("subagents");

    const h3 = harness([child("c1", "Fixer")]);
    expect(dispatchGlobal(key("x", { ctrl: true }))).toBe(true);
    expect(dispatchGlobal(key("d"))).toBe(true);
    expect(h3.ui.getState().dock?.tab).toBe("subagents");
  });

  test("without subagents or shell runs, <leader>down / <leader>d / ctrl+down still open the dock on Terminals while bare ↓ stays in prompt", () => {
    const h = harness();
    expect(dispatchGlobal(key("x", { ctrl: true }))).toBe(true);
    expect(dispatchGlobal(key("down"))).toBe(true);
    expect(h.ui.getState().dock).toMatchObject({ tab: "terminals", selected: 0 });

    h.ui.actions.closeDock();
    expect(dispatchGlobal(key("x", { ctrl: true }))).toBe(true);
    expect(dispatchGlobal(key("d"))).toBe(true);
    expect(h.ui.getState().dock).toMatchObject({ tab: "terminals", selected: 0 });
  });

  test("terminal.select opens the dock on the Terminals tab; /subagents on the Subagents tab", async () => {
    const h = harness();
    runCommand("terminal.select");
    expect(h.ui.getState().dock?.tab).toBe("terminals");
    h.ui.actions.closeDock();
    const { visibleSlash } = await import("../src/ui/agent/slash");
    const slash = visibleSlash({ ui: h.ui, store: h.store, runtimes: h.runtimes }).find((c) => c.name === "subagents")!;
    await slash.run({ ui: h.ui, store: h.store, runtimes: h.runtimes });
    expect(h.ui.getState().dock?.tab).toBe("subagents");
  });
});

describe("the dock's Subagents tab", () => {
  test("lists children with status, ↑/↓ picks, and ←/→ cycles siblings then tabs", async () => {
    const h = harness([child("c1", "Fixer"), child("c2", "Designer", "idle")]);
    h.ui.actions.openDock("subagents", "a");
    const t = await renderDock(h);
    try {
      let frame = t.captureCharFrame();
      expect(frame).toContain("Subagents");
      expect(frame).toContain("Fixer");
      expect(frame).toContain("running");
      t.mockInput.pressArrow("down");
      await Bun.sleep(20);
      await t.renderOnce();
      frame = t.captureCharFrame();
      expect(frame).toContain("Designer");
      t.mockInput.pressArrow("right"); // past the last sibling → next tab
      await Bun.sleep(20);
      await t.renderOnce();
      expect(t.captureCharFrame()).toContain("Shell");
      t.mockInput.pressArrow("left"); // back to Subagents
      await Bun.sleep(20);
      await t.renderOnce();
      expect(t.captureCharFrame()).toContain("Subagents");
    } finally {
      t.renderer.destroy();
    }
  });

  test("ctrl+a filters to active children only", async () => {
    const h = harness([child("c1", "Fixer"), child("c2", "Designer", "idle")]);
    h.ui.actions.openDock("subagents", "a");
    const t = await renderDock(h);
    try {
      expect(t.captureCharFrame()).toContain("Designer");
      t.mockInput.pressKey("a", { ctrl: true });
      await Bun.sleep(20);
      await t.renderOnce();
      const frame = t.captureCharFrame();
      expect(frame).not.toContain("Designer");
      expect(frame).toContain("Fixer");
      t.mockInput.pressKey("a", { ctrl: true });
      await Bun.sleep(20);
      await t.renderOnce();
      expect(t.captureCharFrame()).toContain("Designer");
    } finally {
      t.renderer.destroy();
    }
  });

  test("Enter opens the child session; Esc and ↑ above row 0 return to the parent", async () => {
    const h = harness([child("c1", "Fixer")]);
    h.ui.actions.openDock("subagents", "a");
    const t = await renderDock(h);
    try {
      t.mockInput.pressEnter();
      await Bun.sleep(20);
      expect(h.ui.getState().tabs[tabsKey("h", "w")]?.active).toBe("c1");
      t.mockInput.pressEscape();
      await Bun.sleep(20);
      expect(h.ui.getState().tabs[tabsKey("h", "w")]?.active).toBe("a"); // back to the parent
      expect(h.ui.getState().dock).toBeNull();

      h.ui.actions.openDock("subagents", "a");
      await Bun.sleep(20);
      await t.renderOnce();
      t.mockInput.pressEnter(); // into the child again
      await Bun.sleep(20);
      t.mockInput.pressArrow("up"); // ↑ above row 0 closes and returns
      await Bun.sleep(20);
      expect(h.ui.getState().tabs[tabsKey("h", "w")]?.active).toBe("a");
      expect(h.ui.getState().dock).toBeNull();
    } finally {
      t.renderer.destroy();
    }
  });

  test("ctrl+d interrupts a running subagent", async () => {
    const h = harness([child("c1", "Fixer"), child("c2", "Designer", "idle")]);
    h.ui.actions.openDock("subagents", "a");
    const t = await renderDock(h);
    try {
      t.mockInput.pressKey("d", { ctrl: true });
      await Bun.sleep(20);
      expect(h.calls.cancels).toEqual(["c1"]);
    } finally {
      t.renderer.destroy();
    }
  });
});

describe("the dock's Shell tab", () => {
  test("lists `!` runs, Enter shows a finished run's output, ctrl+d kills a running one", async () => {
    const h = harness();
    h.ui.actions.pushShellRun({ id: "run1", command: "bun test", status: "done", output: "315 pass", startedAt: Date.now() });
    h.ui.actions.pushShellRun({ id: "run2", command: "sleep 100", status: "running", output: "", startedAt: Date.now() });
    h.ui.actions.openDock("shell");
    const t = await renderDock(h);
    try {
      let frame = t.captureCharFrame();
      expect(frame).toContain("Shell");
      expect(frame).toContain("! bun test");
      expect(frame).toContain("! sleep 100");
      t.mockInput.pressKey("d", { ctrl: true }); // the running run is selected
      await Bun.sleep(20);
      expect(h.calls.kills).toEqual(["run2"]);
      t.mockInput.pressArrow("down"); // the finished run
      await Bun.sleep(20);
      await t.renderOnce();
      t.mockInput.pressEnter();
      await Bun.sleep(20);
      // The output opens as an info dialog over the dock.
      const modal = h.ui.getState().modal;
      expect(modal).toMatchObject({ kind: "info", title: "! bun test" });
      expect(modal?.kind === "info" ? modal.body : "").toContain("315 pass");
      h.ui.actions.closeModal();
    } finally {
      t.renderer.destroy();
    }
  });
});

describe("the dock's Terminals tab", () => {
  test("lists workspace PTYs plus + New terminal; Enter focuses the pane, + attaches a fresh PTY", async () => {
    const h = harness();
    h.ui.actions.openDock("terminals");
    let reportedHeight = 0;
    const t38 = await testRender(
      <AppContext.Provider value={{ store: h.store, ui: h.ui, runtimes: h.runtimes, settings: h.settings } as never}>
        <box width={80} height={38}><SessionDock hostId="h" workspaceId="w" agentId="a" width={80} onHeight={(n) => { reportedHeight = n; }} /></box>
      </AppContext.Provider>,
      { width: 80, height: 38 },
    );
    await Bun.sleep(20);
    await t38.renderOnce();
    expect(reportedHeight).toBeGreaterThanOrEqual(13); // roomy inner body (8+ rows) even with 1-2 items
    t38.renderer.destroy();

    const t = await renderDock(h);
    try {
      await Bun.sleep(20);
      await t.renderOnce();
      const frame = t.captureCharFrame();
      expect(frame).toContain("Terminals");
      expect(frame).toContain("paseo-tui shell");
      expect(frame).toContain("+ New terminal");
      t.mockInput.pressEnter(); // the PTY row: opens and focuses the right pane
      await Bun.sleep(20);
      expect(h.ui.getState().dock).toBeNull();
      expect(h.ui.getState().terminalOpen).toBe(true);
      expect(h.ui.getState().focus).toBe("terminal");

      h.ui.actions.openDock("terminals");
      h.ui.actions.setDock({ selected: 1 }); // + New terminal
      await Bun.sleep(20);
      await t.renderOnce();
      t.mockInput.pressEnter();
      await Bun.sleep(20);
      expect(h.calls.dropped).toBe(1);
      expect(h.ui.getState().shellEpoch).toBe(1);
      expect(h.ui.getState().terminalOpen).toBe(true);
    } finally {
      t.renderer.destroy();
    }
  });
});

describe("! shell mode in the prompt", () => {
  test("typing ! on an empty prompt enters shell mode, submitting runs the command, Esc exits", async () => {
    const h = harness();
    const t = await testRender(
      <AppContext.Provider value={{ store: h.store, ui: h.ui, runtimes: h.runtimes, settings: h.settings } as never}>
        <box width={70} height={10}><Composer hostId="h" agentId="a" width={70} /></box>
      </AppContext.Provider>,
      { width: 70, height: 10 },
    );
    try {
      await Bun.sleep(30);
      await t.renderOnce();
      t.mockInput.pressKey("!");
      await Bun.sleep(20);
      await t.renderOnce();
      expect(t.captureCharFrame()).toContain("! shell");
      for (const ch of "ls -la") t.mockInput.pressKey(ch);
      await Bun.sleep(20);
      t.mockInput.pressEnter();
      await Bun.sleep(40);
      expect(h.calls.created).toHaveLength(1);
      expect((h.calls.created[0] as { command?: string }).command).toBe("sh");
      expect(h.calls.written).toEqual(["ls -la\nexit\n"]);
      const runs = h.ui.getState().shellRuns;
      expect(runs).toHaveLength(1);
      expect(runs[0]!.status).toBe("running");
      // The prompt is clear and out of shell mode; Esc exits when re-entered.
      t.mockInput.pressKey("!");
      await Bun.sleep(20);
      t.mockInput.pressEscape();
      await Bun.sleep(20);
      expect(h.ui.getState().drafts["h:a"] ?? "").toBe("");
    } finally {
      t.renderer.destroy();
    }
  });

  test("Down on an empty prompt with something to show opens the dock; with nothing it stays", async () => {
    const h = harness([child("c1", "Fixer")]);
    const t = await testRender(
      <AppContext.Provider value={{ store: h.store, ui: h.ui, runtimes: h.runtimes, settings: h.settings } as never}>
        <box width={70} height={10}><Composer hostId="h" agentId="a" width={70} /></box>
      </AppContext.Provider>,
      { width: 70, height: 10 },
    );
    try {
      await Bun.sleep(30);
      await t.renderOnce();
      t.mockInput.pressArrow("down");
      await Bun.sleep(20);
      expect(h.ui.getState().dock?.tab).toBe("subagents");
      // The dock takes the keys: the prompt no longer sees ↓.
      expect(h.ui.getState().drafts["h:a"] ?? "").toBe("");
    } finally {
      t.renderer.destroy();
    }
  });
});
