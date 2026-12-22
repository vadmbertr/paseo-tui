import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { testRender } from "@opentui/react/test-utils";
import { useState, useEffect } from "react";
import { AgentPicker } from "../src/ui/workspace/AgentPicker";
import { openTab } from "../src/ui/workspace/tabs-model";
import { AppRoot, createAppState } from "../src/app-root";
import { tabsKey } from "../src/stores/ui";

const agent = { id: "a1", title: "First agent", status: "idle", provider: "claude", model: "m", updatedAt: new Date().toISOString() } as any;

function Harness({ next }: { next: unknown[] }) {
  const [agents, setAgents] = useState<any[]>([]);
  useEffect(() => void setTimeout(() => setAgents(next as any[]), 0), []);
  return <AgentPicker agents={agents} openTabs={[]} cursor={0} width={60} height={10} onOpen={() => {}} />;
}

describe("render regressions", () => {
  test("selecting a session from the empty-workspace view does not crash WorkspacePane hooks", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const state = createAppState();
      state.store.actions.addHost({ id: "h", label: "Host", url: "ws://localhost/ws" });
      state.store.actions.setActiveHost("h");
      state.store.actions.setProjects("h", [{ projectId: "p", projectDisplayName: "Alpha" } as any]);
      state.store.actions.setWorkspaces("h", [{
        id: "w1", projectId: "p", projectDisplayName: "Alpha", name: "w1", title: "w1", status: "done",
        workspaceKind: "local_checkout", createdAt: "2026-01-01T00:00:00Z", activityAt: null,
        statusEnteredAt: null, pinnedAt: null, archivingAt: null,
      } as any]);
      state.store.actions.setAgents("h", [{ ...agent, workspaceId: "w1", archivedAt: null }]);

      // Start with NO workspace selected so WorkspacePane takes its initial !workspace start-chat branch.
      const t = await testRender(<AppRoot state={state} />, { width: 132, height: 32 });
      await Bun.sleep(20);
      await t.renderOnce();
      expect(t.captureCharFrame()).toContain("Ask anything");

      // Now select a session from the right sidebar.
      state.ui.actions.selectWorkspace("h", "w1");
      state.ui.actions.updateTabs(tabsKey("h", "w1"), (s) => ({ ...s, tabs: ["a1"], active: "a1", mru: ["a1"] }));
      await Bun.sleep(20);
      await t.renderOnce();

      const frame = t.captureCharFrame();
      expect(frame).not.toContain("crashed");
      expect(frame).toContain("First agent");
      t.renderer.destroy();
    } finally {
      console.error = origError;
    }
  });
  test("agent picker survives going from 0 agents to 1 (crashed: Native scene text requires a string)", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const t = await testRender(<Harness next={[agent]} />, { width: 60, height: 10 });
      await t.renderOnce();
      await Bun.sleep(20);
      await t.renderOnce();
      expect(t.captureCharFrame()).toContain("First agent");
      t.renderer.destroy();
    } finally {
      console.error = origError;
    }
  });

  test("no <text content=…> in src: mixing content= and children at one position crashes the reconciler", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith(".tsx") && /<text[^>]*\scontent=/.test(readFileSync(p, "utf8"))) offenders.push(p);
      }
    };
    walk(join(import.meta.dir, "../src"));
    expect(offenders).toEqual([]);
  });
});

import { createSessionStore, timelineKey } from "../src/stores/session";
import { createUiStore } from "../src/stores/ui";
import { AppContext } from "../src/stores/context";
import { AgentView } from "../src/ui/agent/AgentView";
import { createSettingsStore } from "../src/stores/settings";
import { DEFAULT_SETTINGS } from "../src/config/settings";
import { applyStreamEvent, hydrateTimeline, emptyTimeline } from "../src/paseo/timeline";

describe("AgentView", () => {
  test("renders every item type and streams deltas into the open message", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const store = createSessionStore();
      const ui = createUiStore();
      const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
      store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
      store.actions.setAgents("h", [{ id: "a", status: "running", cwd: "/repo", workspaceId: "w", updatedAt: new Date().toISOString() } as any]);
      const key = timelineKey("h", "a");
      store.actions.updateTimeline(key, () =>
        hydrateTimeline(emptyTimeline(), {
          epoch: "E",
          endCursor: { epoch: "E", seq: 10 },
          entries: [
            { item: { type: "user_message", text: "Please fix the bug" } },
            { item: { type: "reasoning", text: "Looking at the code first" } },
            { item: { type: "tool_call", callId: "c1", name: "Bash", status: "completed", error: null, detail: { type: "shell", command: "git status", output: "clean" } } as any },
            { item: { type: "todo", items: [{ text: "Find bug", completed: true }, { text: "Fix bug", completed: false, status: "in_progress", activeForm: "Fixing bug" }] } },
            { item: { type: "error", message: "Something failed" } },
            { item: { type: "assistant_message", text: "Done with **step one**" } },
          ],
        }),
      );
      const runtimes = { get: () => ({ openTimeline: () => () => {}, loadOlder: async () => {} }) } as any;
      const t = await testRender(
        <AppContext.Provider value={{ store, ui, runtimes, settings }}>
          <AgentView hostId="h" workspaceId="w" agentId="a" width={70} height={20} />
        </AppContext.Provider>,
        { width: 70, height: 20 },
      );
      await t.renderOnce();
      store.actions.updateTimeline(key, (s) => applyStreamEvent(s, { event: { type: "timeline", item: { type: "assistant_message", text: " and two" } }, seq: 11, epoch: "E" }));
      await Bun.sleep(30);
      await t.renderOnce();
      const frame = t.captureCharFrame();
      // The run before the answer has 4 activity entries and the turn is running, but it isn't the
      // last run (an answer follows), so it collapses to a summary.
      expect(frame).toContain("▸ 1 thought · 1 tool · 2 more");
      for (const s of ["┃  Please fix the bug", "Done with step one and two", "Writing…"]) {
        expect(frame).toContain(s);
      }
      t.renderer.destroy();
    } finally {
      console.error = origError;
    }
  });

  test("shows a vertical scrollbar when the conversation overflows while keeping keyboard scrolling working", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const store = createSessionStore();
      const ui = createUiStore();
      ui.actions.setFocus("main");
      ui.actions.updateTabs("h:w", () => ({ tabs: ["a"], active: "a", mru: ["a"] }));
      store.actions.setActiveHost("h");
      const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
      store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
      store.actions.setAgents("h", [{ id: "a", status: "idle", cwd: "/repo", workspaceId: "w", updatedAt: new Date().toISOString() } as any]);
      const key = timelineKey("h", "a");
      store.actions.updateTimeline(key, () =>
        hydrateTimeline(emptyTimeline(), {
          epoch: "E",
          endCursor: { epoch: "E", seq: 30 },
          entries: Array.from({ length: 25 }, (_, i) => ({
            item: { type: "assistant_message", text: `Message line ${i + 1}` },
          })),
        }),
      );
      const runtimes = { get: () => ({ openTimeline: () => () => {}, loadOlder: async () => {} }) } as any;
      const t = await testRender(
        <AppContext.Provider value={{ store, ui, runtimes, settings }}>
          <AgentView hostId="h" workspaceId="w" agentId="a" width={60} height={10} />
        </AppContext.Provider>,
        { width: 60, height: 10 },
      );
      await Bun.sleep(20);
      await t.renderOnce();
      const sb = t.renderer.root.getChildren()[0] as any;
      expect(sb.verticalScrollBar.visible).toBe(true);
      // Keyboard scrolling (g -> top) still moves scrollTop cleanly.
      expect(sb.scrollTop).toBeGreaterThan(0);
      t.mockInput.pressKey("g");
      await Bun.sleep(20);
      await t.renderOnce();
      expect(sb.scrollTop).toBe(0);
      expect(t.captureCharFrame()).toContain("Message line 1");
      t.renderer.destroy();
    } finally {
      console.error = origError;
    }
  });

  test("renders compaction output inline in the conversation pane in chronological order without a dismiss control", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const store = createSessionStore();
      const ui = createUiStore();
      const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
      store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
      store.actions.setAgents("h", [{ id: "a", status: "idle", cwd: "/repo", workspaceId: "w", updatedAt: new Date().toISOString() } as any]);
      const key = timelineKey("h", "a");
      const history = [
        { item: { type: "user_message", text: "Earlier question" } as const, seqStart: 1 },
        { item: { type: "assistant_message", text: "Earlier answer" } as const, seqStart: 2 },
        { item: { type: "notification", level: "info", message: "Hidden notice" } as const, seqStart: 3 },
      ];
      store.actions.updateTimeline(key, () =>
        hydrateTimeline(emptyTimeline(), {
          epoch: "E",
          endCursor: { epoch: "E", seq: 3 },
          entries: history,
        }),
      );
      store.actions.patchCompaction(key, {
        event: { id: "c1", agentId: "a", status: "completed", trigger: "manual", text: "Handover **summary** body" },
      });
      const runtimes = { get: () => ({ openTimeline: () => () => {}, loadOlder: async () => {} }) } as any;
      const t = await testRender(
        <AppContext.Provider value={{ store, ui, runtimes, settings }}>
          <AgentView hostId="h" workspaceId="w" agentId="a" width={70} height={24} />
        </AppContext.Provider>,
        { width: 70, height: 24 },
      );
      const expectInOrder = async (...lines: string[]) => {
        await Bun.sleep(20);
        await t.renderOnce();
        const frame = t.captureCharFrame();
        expect(frame).toContain("Compaction summary");
        expect(frame).not.toContain("Dismiss");
        let last = -1;
        for (const line of lines) {
          const index = frame.indexOf(line);
          expect(index).toBeGreaterThan(last);
          last = index;
        }
      };
      try {
        await expectInOrder("Earlier answer", "Handover summary body");
        const followUp = { type: "user_message", text: "Follow-up after compact" } as const;
        const reply = { type: "assistant_message", text: "Follow-up reply" } as const;
        store.actions.updateTimeline(key, (s) => applyStreamEvent(s, { event: { type: "timeline", item: followUp }, seq: 4, epoch: "E" }));
        store.actions.updateTimeline(key, (s) => applyStreamEvent(s, { event: { type: "timeline", item: reply }, seq: 5, epoch: "E" }));
        await expectInOrder("Earlier answer", "Handover summary body", "Follow-up after compact", "Follow-up reply");
        store.actions.updateTimeline(key, (state) => hydrateTimeline(state, {
          epoch: "E",
          endCursor: { epoch: "E", seq: 5 },
          entries: [
            ...history,
            { item: followUp, seqStart: 4 },
            { item: reply, seqStart: 5 },
          ],
        }));
        await expectInOrder("Earlier answer", "Handover summary body", "Follow-up after compact", "Follow-up reply");
      } finally {
        t.renderer.destroy();
      }
    } finally {
      console.error = origError;
    }
  });
});

import { Markdown } from "../src/ui/agent/Markdown";
import { SyntaxStyle, RGBA } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { useMemo } from "react";
import { mermaidToText } from "../src/ui/agent/mermaid";

describe("mermaid", () => {
  test("mermaidToText renders flowcharts and returns null for garbage", () => {
    expect(mermaidToText("graph LR\n  A --> B")).toContain("─");
    expect(mermaidToText("this is not mermaid at all {{{")).toBeNull();
  });

  test("markdown draws closed ```mermaid fences as diagrams, open ones as code", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      function M({ md }: { md: string }) {
        const r = useRenderer();
        const style = useMemo(() => SyntaxStyle.fromStyles({ default: { fg: RGBA.fromHex("#ffffff") } }, r.nativeScene!), [r]);
        return <Markdown content={md} syntaxStyle={style} fg="#ffffff" />;
      }
      const closed = await testRender(<M md={"Flow:\n\n```mermaid\ngraph LR\n  Alpha --> Beta\n```\n"} />, { width: 60, height: 14 });
      for (let i = 0; i < 5; i++) await closed.renderOnce();
      const f = closed.captureCharFrame();
      expect(f).toContain("diagram");
      expect(f).toContain("Alpha");
      expect(f).not.toContain("-->");
      closed.renderer.destroy();

      const open = await testRender(<M md={"```mermaid\ngraph LR\n  Alpha --> Beta\n"} />, { width: 60, height: 8 });
      for (let i = 0; i < 5; i++) await open.renderOnce();
      expect(open.captureCharFrame()).toContain("Alpha --> Beta");
      open.renderer.destroy();
    } finally {
      console.error = origError;
    }
  });
});

import { normalizeStateDiagram } from "../src/ui/agent/mermaid";
test("state diagram [*] becomes labelled start/end states; other diagrams untouched", () => {
  const out = normalizeStateDiagram("stateDiagram-v2\n  [*] --> Idle\n  Idle --> [*]");
  expect(out).toBe('stateDiagram-v2\n  state "start" as __start\n  state "end" as __end\n  __start --> Idle\n  Idle --> __end');
  expect(normalizeStateDiagram("graph LR\n  A --> B")).toBe("graph LR\n  A --> B");
  const drawn = mermaidToText("stateDiagram-v2\n  [*] --> Idle")!;
  expect(drawn).toContain("start");
  expect(drawn).not.toContain("●");
});

describe("streaming markdown lists", () => {
  // Crashed in OpenTUI 0.9.7: updateList read `_shown[item]` while a list was still
  // being applied, so a not-yet-shown item threw. Patched in patches/@opentui%2Fcore@0.9.7.patch.
  test("a bulleted list streamed into AgentView does not crash", async () => {
    const origError = console.error;
    console.error = () => {};
    const md = readFileSync(join(import.meta.dir, "fixtures/streaming-list.md"), "utf8");
    try {
      const store = createSessionStore();
      const ui = createUiStore();
      const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
      store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
      store.actions.setAgents("h", [{ id: "a", status: "running", cwd: "/repo", workspaceId: "w", updatedAt: new Date().toISOString() } as any]);
      const key = timelineKey("h", "a");
      store.actions.updateTimeline(key, () =>
        hydrateTimeline(emptyTimeline(), {
          epoch: "E",
          endCursor: { epoch: "E", seq: 10 },
          entries: [
            { item: { type: "user_message", text: "Status?" } },
            { item: { type: "assistant_message", text: "" } },
          ],
        }),
      );
      const runtimes = { get: () => ({ openTimeline: () => () => {}, loadOlder: async () => {} }) } as any;
      const t = await testRender(
        <AppContext.Provider value={{ store, ui, runtimes, settings }}>
          <AgentView hostId="h" workspaceId="w" agentId="a" width={110} height={40} />
        </AppContext.Provider>,
        { width: 110, height: 40 },
      );
      let seq = 11;
      for (let i = 0; i < md.length; i += 25) {
        store.actions.updateTimeline(key, (s) =>
          applyStreamEvent(s, { event: { type: "timeline", item: { type: "assistant_message", text: md.slice(i, i + 25) } }, seq: seq++, epoch: "E" } as never),
        );
        await Bun.sleep(5);
        await t.renderOnce();
      }
      await Bun.sleep(20);
      await t.renderOnce();
      const frame = t.captureCharFrame();
      expect(frame).not.toContain("crashed");
      expect(frame).toContain("ER diagrams");
      t.renderer.destroy();
    } finally {
      console.error = origError;
    }
  });
});

import { formatElapsed } from "../src/ui/motion/Motion";
test("formatElapsed reads as m:ss", () => {
  expect(formatElapsed(0)).toBe("0:00");
  expect(formatElapsed(42_000)).toBe("0:42");
  expect(formatElapsed(605_000)).toBe("10:05");
});

describe("busy line", () => {
  // An agent can report "running" while its turn is closed (background work); that left
  // a spinner under a finished reply.
  test("no spinner when the daemon reports no active turn", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const store = createSessionStore();
      const ui = createUiStore();
      const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
      store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
      store.actions.setAgents("h", [{ id: "a", status: "running", cwd: "/repo", workspaceId: "w", updatedAt: new Date().toISOString(), activeTurn: null } as any]);
      store.actions.updateTimeline(timelineKey("h", "a"), () =>
        hydrateTimeline(emptyTimeline(), { epoch: "E", endCursor: { epoch: "E", seq: 3 }, entries: [{ item: { type: "assistant_message", text: "All done" } }] }),
      );
      const runtimes = { get: () => ({ openTimeline: () => () => {}, loadOlder: async () => {} }) } as any;
      const t = await testRender(
        <AppContext.Provider value={{ store, ui, runtimes, settings }}>
          <AgentView hostId="h" workspaceId="w" agentId="a" width={70} height={20} />
        </AppContext.Provider>,
        { width: 70, height: 20 },
      );
      await t.renderOnce();
      expect(t.captureCharFrame()).toContain("All done");
      expect(t.captureCharFrame()).not.toContain("Writing…");
      t.renderer.destroy();
    } finally {
      console.error = origError;
    }
  });
});

test("tab close clicks preserve the running session and allow reopening it from the workspace", async () => {
  const state = createAppState();
  const key = tabsKey("h", "w");
  const running = {
    ...agent, workspaceId: "w", title: "開発作業中の長いセッションタイトル",
    status: "running", activeTurn: { id: "turn-1" }, updatedAt: "2026-01-03T00:00:00Z",
  };
  state.store.actions.addHost({ id: "h", label: "Host", url: "ws://localhost/ws" });
  state.store.actions.setActiveHost("h");
  state.store.actions.setWorkspaces("h", [{ id: "w", title: "Workspace" } as never]);
  state.store.actions.setAgents("h", [
    running,
    { ...agent, id: "b", title: "Review", workspaceId: "w", updatedAt: "2026-01-02T00:00:00Z" },
    { ...agent, id: "c", title: "Design", workspaceId: "w", updatedAt: "2026-01-01T00:00:00Z" },
  ]);
  const historyKey = timelineKey("h", running.id);
  state.store.actions.updateTimeline(historyKey, () =>
    hydrateTimeline(emptyTimeline(), { epoch: "E", endCursor: { epoch: "E", seq: 1 }, entries: [
      { item: { type: "assistant_message", text: "Earlier reply" } },
    ] }),
  );
  const history = state.store.getState().timelines[historyKey];
  state.ui.actions.selectWorkspace("h", "w");
  state.ui.actions.updateTabs(key, () => ({ tabs: [running.id, "b", "c"], active: "b", mru: ["b", running.id, "c"] }));
  state.ui.actions.setFocus("main");
  state.runtimes.get = () => undefined;
  const t = await testRender(<AppRoot state={state} />, { width: 86, height: 24 });
  const tabs = () => state.ui.getState().tabs[key];
  const clickClose = async (index: number) => {
    await t.renderOnce();
    const row = t.captureCharFrame().split("\n")[1]!;
    const matches = [...row.matchAll(/×/g)];
    expect(matches[index]).toBeDefined();
    await t.mockMouse.click(Bun.stringWidth(row.slice(0, matches[index]!.index)), 1);
  };
  try {
    await clickClose(2);
    expect(tabs()).toEqual({ tabs: [running.id, "b"], active: "b", mru: ["b", running.id] });
    expect(state.ui.getState().focus).toBe("main");
    await clickClose(1);
    expect(tabs()?.active).toBe(running.id);

    t.resize(20, 24);
    await t.renderOnce();
    expect(t.captureCharFrame().split("\n")[1]).toMatch(/… × +\+/);
    await clickClose(0);
    expect(tabs()?.tabs).toEqual([]);
    expect(tabs()?.active).toBeNull();
    expect(state.store.getState().hosts.h!.agents[running.id]).toMatchObject({
      status: "running", activeTurn: running.activeTurn,
    });
    expect(state.store.getState().timelines[historyKey]).toBe(history);

    await t.renderOnce();
    t.resize(86, 24);
    state.ui.actions.updateTabs(key, (tabs) => openTab(tabs, running.id));
    await t.renderOnce();
    expect(tabs()?.active).toBe(running.id);
    expect(t.captureCharFrame()).toContain("Earlier reply");
  } finally {
    t.renderer.destroy();
    await state.runtimes.disposeAll();
  }
});
