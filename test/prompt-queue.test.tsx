import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { DEFAULT_SETTINGS } from "../src/config/settings";
import { AppContext } from "../src/stores/context";
import { createSessionStore } from "../src/stores/session";
import { createSettingsStore } from "../src/stores/settings";
import { createUiStore, tabsKey } from "../src/stores/ui";
import { emptyTimeline, hydrateTimeline } from "../src/paseo/timeline";
import { AgentView } from "../src/ui/agent/AgentView";
import { Composer } from "../src/ui/agent/Composer";

describe("FIFO prompt queueing during running turns", () => {
  test("submitting messages while running queues them without interrupting, then dispatches FIFO as turns finish", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const store = createSessionStore();
      store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
      store.actions.setActiveHost("h");
      store.actions.setWorkspaces("h", [{ id: "w", projectId: "p", title: "W", status: "idle" } as never]);
      const baseAgent = {
        id: "a",
        workspaceId: "w",
        status: "running",
        cwd: "/r",
        updatedAt: new Date().toISOString(),
        provider: "router",
        model: "orchestrator",
        currentModeId: "orchestrator",
      };
      store.actions.setAgents("h", [baseAgent as never]);
      store.actions.updateTimeline("h:a", () => hydrateTimeline(emptyTimeline(), { epoch: "E", entries: [] }));

      const ui = createUiStore();
      ui.actions.selectWorkspace("h", "w");
      ui.actions.updateTabs(tabsKey("h", "w"), () => ({ tabs: ["a"], active: "a", mru: ["a"] }));
      ui.actions.setFocus("composer");

      let watchReady: (() => void) | undefined;
      const sent: string[] = [];
      const cancels: string[] = [];
      const runtimes = {
        get: () => ({
          openTimeline: () => () => {},
          watchCompaction: (_id: string, ready: () => void) => {
            watchReady = ready;
            return () => {};
          },
          send: async (_id: string, text: string) => {
            sent.push(text);
            // Sending starts the next turn on the daemon.
            store.actions.upsertAgent("h", { ...baseAgent, status: "running" } as never);
          },
          cancel: async (id: string) => {
            cancels.push(id);
          },
        }),
      } as never;
      const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });

      const t = await testRender(
        <AppContext.Provider value={{ store, ui, runtimes, settings } as never}>
          <box width={90} height={24} flexDirection="column">
            <AgentView hostId="h" workspaceId="w" agentId="a" width={90} height={14} />
            <Composer hostId="h" agentId="a" width={90} />
          </box>
        </AppContext.Provider>,
        { width: 90, height: 24 },
      );
      const settle = async () => {
        await Bun.sleep(25);
        await t.renderOnce();
      };

      try {
        await settle();

        // Submit 2 prompts while turn 1 is still running.
        await t.mockInput.typeText("First follow-up");
        await settle();
        t.mockInput.pressEnter();
        await settle();

        await t.mockInput.typeText("Second follow-up");
        await settle();
        t.mockInput.pressEnter();
        await settle();

        // Neither was sent yet and turn 1 was NOT interrupted!
        expect(sent).toEqual([]);
        expect(cancels).toEqual([]);
        expect(ui.getState().queuedPrompts["h:a"]).toEqual(["First follow-up", "Second follow-up"]);
        const frame = t.captureCharFrame();
        expect(frame).toContain("┃ queued");
        expect(frame).toContain("First follow-up");
        expect(frame).toContain("Second follow-up");

        const handover = { id: "compact", agentId: "a", trigger: "auto", status: "loading", text: "Working summary" } as const;
        store.actions.upsertAgent("h", { ...baseAgent, status: "idle" } as never);
        await settle();
        expect(sent).toEqual([]);
        expect(watchReady).toBeDefined();
        store.actions.patchCompaction("h:a", { event: handover });
        watchReady!();
        await settle();
        await t.mockInput.typeText("Draft during handover");
        await settle();
        t.mockInput.pressEnter();
        await settle();
        expect(sent).toEqual([]);
        expect(ui.getState().drafts["h:a"]).toBe("Draft during handover");
        const compactFrame = t.captureCharFrame();
        expect(compactFrame).toContain("Compacting session");
        expect(compactFrame).toContain("Working summary");
        expect(compactFrame).not.toContain("Dismiss");
        expect(ui.getState().queuedPrompts["h:a"]).toEqual(["First follow-up", "Second follow-up"]);

        store.actions.patchCompaction("h:a", { event: { ...handover, status: "completed" } });
        await settle();
        const doneFrame = t.captureCharFrame();
        expect(doneFrame).toContain("Compaction summary");
        expect(doneFrame).toContain("Working summary");
        expect(doneFrame).not.toContain("Dismiss");
        expect(sent).toEqual(["First follow-up"]);
        expect(ui.getState().queuedPrompts["h:a"]).toEqual(["Second follow-up"]);

        // Turn 2 finishes -> "Second follow-up" dispatches and queue is now empty.
        store.actions.upsertAgent("h", { ...baseAgent, status: "idle" } as never);
        await settle();
        expect(sent).toEqual(["First follow-up", "Second follow-up"]);
        expect(ui.getState().queuedPrompts["h:a"]).toBeUndefined();
      } finally {
        t.renderer.destroy();
      }
    } finally {
      console.error = origError;
    }
  });

  test("double-Esc interrupts a running turn, shows 'press esc again to interrupt' after 1st Esc, and pops queued messages back into the draft", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const store = createSessionStore();
      store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
      store.actions.setActiveHost("h");
      store.actions.setWorkspaces("h", [{ id: "w", projectId: "p", title: "W", status: "idle" } as never]);
      const baseAgent = {
        id: "a",
        workspaceId: "w",
        status: "running",
        cwd: "/r",
        updatedAt: new Date().toISOString(),
        provider: "router",
        model: "orchestrator",
        currentModeId: "orchestrator",
      };
      store.actions.setAgents("h", [baseAgent as never]);
      store.actions.updateTimeline("h:a", () => hydrateTimeline(emptyTimeline(), { epoch: "E", entries: [] }));

      const ui = createUiStore();
      ui.actions.selectWorkspace("h", "w");
      ui.actions.updateTabs(tabsKey("h", "w"), () => ({ tabs: ["a"], active: "a", mru: ["a"] }));
      ui.actions.setFocus("composer");

      const sent: string[] = [];
      const cancels: string[] = [];
      const runtimes = {
        get: () => ({
          send: async (_id: string, text: string) => { sent.push(text); },
          cancel: async (id: string) => {
            cancels.push(id);
            store.actions.upsertAgent("h", { ...baseAgent, status: "idle" } as never);
          },
        }),
      } as never;
      const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });

      const t = await testRender(
        <AppContext.Provider value={{ store, ui, runtimes, settings } as never}>
          <box width={90} height={20}><Composer hostId="h" agentId="a" width={90} /></box>
        </AppContext.Provider>,
        { width: 90, height: 20 },
      );
      const settle = async () => {
        await Bun.sleep(25);
        await t.renderOnce();
      };

      try {
        await settle();
        expect(t.captureCharFrame()).toContain("esc interrupt");

        // Queue a prompt while running.
        await t.mockInput.typeText("Steer right now");
        await settle();
        t.mockInput.pressEnter();
        await settle();
        expect(ui.getState().queuedPrompts["h:a"]).toEqual(["Steer right now"]);

        // 1st Esc: arms interrupt, shows message, does NOT cancel!
        t.mockInput.pressEscape();
        await settle();
        expect(cancels).toEqual([]);
        expect(t.captureCharFrame()).toContain("press esc again to interrupt");

        // 2nd Esc: cancels turn AND pops "Steer right now" back into the draft without auto-sending!
        t.mockInput.pressEscape();
        await settle();
        expect(cancels).toEqual(["a"]);
        expect(sent).toEqual([]);
        expect(ui.getState().queuedPrompts["h:a"]).toBeUndefined();
        expect(ui.getState().drafts["h:a"]).toBe("Steer right now");
        expect(t.captureCharFrame()).toContain("Steer right now");
      } finally {
        t.renderer.destroy();
      }
    } finally {
      console.error = origError;
    }
  });
});
