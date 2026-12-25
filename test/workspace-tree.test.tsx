import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { AppRoot, createAppState } from "../src/app-root";
import { AppContext } from "../src/stores/context";
import { createSessionStore } from "../src/stores/session";
import { createSettingsStore } from "../src/stores/settings";
import { DEFAULT_SETTINGS } from "../src/config/settings";
import { createUiStore, tabsKey } from "../src/stores/ui";
import { AgentsModal } from "../src/ui/modals/simple";
import { resolveSlash, visibleSlash } from "../src/ui/agent/slash";
import { THEMES } from "../src/theme/themes";
import { agentStatusGlyph } from "../src/ui/status";
import { buildSidebarRows, projectKey, sessionKey, workspaceKey, type SessionRow, type WorkspaceRow } from "../src/ui/sidebar/model";

const ws = (id: string, projectId: string, extra: Record<string, unknown> = {}) =>
  ({ id, projectId, projectDisplayName: "proj", name: id, title: id, status: "done", workspaceKind: "local_checkout",
     createdAt: "2026-01-01T00:00:00Z", activityAt: null, statusEnteredAt: null, pinnedAt: null, archivingAt: null, ...extra }) as never;

const agent = (id: string, workspaceId: string, extra: Record<string, unknown> = {}) =>
  ({ id, workspaceId, status: "idle", archivedAt: null, provider: "claude", model: "m1", title: id,
     updatedAt: "2026-01-01T00:00:00Z", ...extra }) as never;

const project = (id: string, name: string) => ({ projectId: id, projectDisplayName: name }) as never;

const tabsOf = (ids: string[]) => ({ tabs: ids, active: ids[ids.length - 1] ?? null, mru: [...ids].reverse() });

/** Keeps React's noisy warnings out of the output while a render test runs. */
const quiet = async (fn: () => Promise<void>) => {
  const origError = console.error;
  console.error = () => {};
  try {
    await fn();
  } finally {
    console.error = origError;
  }
};

/** One host, one project, two workspaces (w1 with agent a1, w2 with agent a2); w1 selected with a1 open. */
const appState = () => {
  const state = createAppState();
  state.store.actions.addHost({ id: "h", label: "Host", url: "ws://localhost/ws" });
  state.store.actions.setActiveHost("h");
  state.store.actions.setProjects("h", [project("p", "Alpha")]);
  state.store.actions.setWorkspaces("h", [
    ws("w1", "p", { activityAt: "2026-03-02T00:00:00Z" }),
    ws("w2", "p", { activityAt: "2026-03-01T00:00:00Z" }),
  ]);
  state.store.actions.setAgents("h", [
    agent("a1", "w1", { title: "Agent One", updatedAt: "2026-03-02T01:00:00Z" }),
    agent("a2", "w2", { title: "Agent Two", updatedAt: "2026-03-01T01:00:00Z" }),
  ]);
  state.ui.actions.selectWorkspace("h", "w1");
  state.ui.actions.updateTabs(tabsKey("h", "w1"), (s) => ({ ...s, tabs: ["a1"], active: "a1", mru: ["a1"] }));
  return state;
};

describe("workspace tree model", () => {
  test("groups projects > sessions across two hosts; checkouts collapse into one project header and empty projects stay listed", () => {
    const rows = buildSidebarRows({
      hostId: "h",
      projects: { p1: project("p1", "Alpha"), p2: project("p2", "Beta") },
      workspaces: {
        w1: ws("w1", "p1", { name: "main", title: "main", activityAt: "2026-03-02T00:00:00Z" }),
        w2: ws("w2", "p1", { name: "feat-x", title: "feat-x", workspaceKind: "worktree", activityAt: "2026-03-01T00:00:00Z" }),
        w3: ws("w3", "p2"),
      },
      agents: {
        a1: agent("a1", "w1", { title: "Agent One", updatedAt: "2026-03-02T01:00:00Z" }),
        a2: agent("a2", "w2", { title: "Agent Two", updatedAt: "2026-03-01T01:00:00Z" }),
      },
      collapsed: {},
      tabs: { "h:w1": tabsOf(["a1"]) },
      selectedWorkspaceId: "w1",
    });
    // Active project first, all sessions from its checkouts newest-first directly underneath (no "main" row).
    expect(rows.map((r) => `${r.kind}:${r.label}`)).toEqual([
      "project:Alpha", "session:Agent One", "session:Agent Two", "project:Beta",
    ]);
    const p1 = rows[0]!;
    expect(p1.kind === "project" && p1.primaryWorkspaceId).toBe("w1");
    expect(p1.kind === "project" && p1.sessionCount).toBe(2);
    const p2 = rows[3]!;
    expect(p2.kind === "project" && p2.sessionCount).toBe(0); // empty project still listed
    const sessions = rows.filter((r) => r.kind === "session") as SessionRow[];
    expect(sessions.map((s) => s.hasOpenTab)).toEqual([true, false]); // listed with or without an open tab
    expect(sessions.map((s) => s.isActive)).toEqual([true, false]);

    // A second host builds its own tree; keys never collide across hosts.
    const other = buildSidebarRows({
      hostId: "h2",
      projects: { p1: project("p1", "Gamma") },
      workspaces: { w9: ws("w9", "p1", { activityAt: "2026-03-03T00:00:00Z" }) },
      agents: { a9: agent("a9", "w9", { title: "Agent Nine" }) },
      collapsed: {},
    });
    expect(other.map((r) => r.key)).toEqual([projectKey("h2", "p1"), sessionKey("h2", "w9", "a9")]);
  });

  test("hides archived, delegated, background and router-backing sessions; /subagents still lists delegated children", async () => {
    const agents = {
      a1: agent("a1", "w1", { title: "Visible one" }),
      dead: agent("dead", "w1", { title: "Archived one", archivedAt: "2026-01-02T00:00:00Z" }),
      child: agent("child", "w1", { title: "Delegated child", labels: { "paseo.parent-agent-id": "a1", "paseo.parent-server-id": "local" } }),
      bg: agent("bg", "w1", { title: "Background run", background: true }),
      bgLabel: agent("bgLabel", "w1", { title: "Background label", labels: { "paseo.background": "true" } }),
      backing: agent("backing", "w1", { title: "Router backing", labels: { "paseo.router-front-agent-id": "front" } }),
    };
    const rows = buildSidebarRows({
      hostId: "h", projects: { p: project("p", "Alpha") }, workspaces: { w1: ws("w1", "p") }, agents, collapsed: {},
    });
    expect((rows.filter((r) => r.kind === "session") as SessionRow[]).map((s) => s.agentId)).toEqual(["a1"]);
    expect(rows[0]!.kind === "project" && rows[0]!.sessionCount).toBe(1);

    // The delegated child stays reachable through /subagents.
    const store = createSessionStore();
    store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
    store.actions.setActiveHost("h");
    store.actions.setServerInfo("h", { serverId: "local" });
    store.actions.setWorkspaces("h", [ws("w1", "p")]);
    store.actions.setAgents("h", Object.values(agents));
    const ui = createUiStore();
    ui.actions.selectWorkspace("h", "w1");
    ui.actions.updateTabs(tabsKey("h", "w1"), (s) => ({ ...s, tabs: ["a1"], active: "a1", mru: ["a1"] }));
    const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
    const ctx = { ui, store, settings, runtimes: {} as never, quit: () => {} };
    const slash = resolveSlash("/subagents", visibleSlash(ctx));
    expect(slash).not.toBeNull();
    await slash!.run(ctx);
    expect(ui.getState().dock?.tab).toBe("subagents");
    await quiet(async () => {
      const t = await testRender(
        <AppContext.Provider value={ctx}>
          <AgentsModal subagents />
        </AppContext.Provider>,
        { width: 80, height: 24 },
      );
      try {
        await t.renderOnce();
        expect(t.captureCharFrame()).toContain("Delegated child");
      } finally {
        t.renderer.destroy();
      }
    });
  });

  test("surfaces running, pendingPermissions ('needs you'), error, white idle bullet, and ignores idle requiresAttention", async () => {
    const theme = THEMES[0]!;
    // Idle bullet is white (t.text); waiting-for-input bullet is warning (t.warning).
    expect(agentStatusGlyph("idle", false, theme)).toEqual({ glyph: "○", color: theme.text });
    expect(agentStatusGlyph("idle", true, theme)).toEqual({ glyph: "●", color: theme.warning });

    const agents = {
      run: agent("run", "w1", { title: "Runner", status: "running", updatedAt: "2026-03-05T00:00:00Z" }),
      att: agent("att", "w1", { title: "FinishedIdle", requiresAttention: true, pendingPermissions: [], updatedAt: "2026-03-04T00:00:00Z" }),
      perm: agent("perm", "w1", { title: "Asker", pendingPermissions: [{ id: "p1" }, { id: "p2" }], updatedAt: "2026-03-03T00:00:00Z" }),
      err: agent("err", "w1", { title: "Broken", status: "error", updatedAt: "2026-03-02T00:00:00Z" }),
    };
    const rows = buildSidebarRows({
      hostId: "h", projects: { p: project("p", "Alpha") }, workspaces: { w1: ws("w1", "p") }, agents, collapsed: {},
      tabs: { "h:w1": tabsOf(["run"]) }, selectedWorkspaceId: "w1",
    });
    const byId = Object.fromEntries((rows.filter((r) => r.kind === "session") as SessionRow[]).map((s) => [s.agentId, s]));
    expect(byId.run).toMatchObject({ status: "running", isActive: true });
    expect(byId.att).toMatchObject({ requiresAttention: true, pendingPermissions: 0 });
    expect(byId.perm).toMatchObject({ pendingPermissions: 2, isActive: false });
    expect(byId.err).toMatchObject({ status: "error" });

    await quiet(async () => {
      const state = appState();
      state.store.actions.setAgents("h", Object.values(agents));
      state.ui.actions.updateTabs(tabsKey("h", "w1"), (s) => ({ ...s, tabs: ["run"], active: "run", mru: ["run"] }));
      const t = await testRender(<AppRoot state={state} />, { width: 132, height: 38 });
      try {
        await Bun.sleep(25);
        await t.renderOnce();
        const frame = t.captureCharFrame();
        const lines = frame.split("\n");
        expect(frame).toContain("running");
        expect(frame).toContain("error");
        expect(frame).toContain("⚠ 2"); // rolled-up permission badge on the project header
        // Idle session with requiresAttention: true and no pendingPermissions does NOT show "needs you".
        const idleLine = lines.find((l) => l.includes("FinishedIdle"));
        expect(idleLine).toBeDefined();
        expect(idleLine).not.toContain("needs you");
        // Session with pendingPermissions DOES show "needs you".
        const askerLine = lines.find((l) => l.includes("Asker"));
        expect(askerLine).toBeDefined();
        expect(askerLine).toContain("needs you");
      } finally {
        t.renderer.destroy();
      }
    });
  });
});

describe("workspace tree in the app", () => {
  test("lists running and waiting subagents under their main session in Workspaces", async () => {
    await quiet(async () => {
      const state = appState();
      state.store.actions.setServerInfo("h", { serverId: "local" });
      const parent = state.store.getState().hosts.h!.agents.a1!;
      state.store.actions.upsertAgent("h", { ...parent, provider: "router" });
      const childLabels = {
        "paseo.parent-agent-id": "hidden-backing",
        "paseo.parent-server-id": "local",
        "paseo.router-front-agent-id": "a1",
        "paseo.router-role": "fixer",
      };
      state.store.actions.upsertAgent("h", agent("run", "w1", { title: "Active worker", status: "running", labels: childLabels }));
      state.store.actions.upsertAgent("h", agent("wait", "w1", { title: "Waiting worker", pendingPermissions: [{ id: "p1" }], labels: childLabels }));
      state.store.actions.upsertAgent("h", agent("done", "w1", { title: "Finished worker", labels: childLabels }));
      const t = await testRender(<AppRoot state={state} />, { width: 132, height: 38 });
      try {
        await t.renderOnce();
        const frame = t.captureCharFrame();
        expect(frame).toMatch(/Agent One[^\n]*\n[^\n]*Active worker[^\n]*\n[^\n]*Waiting worker[^\n]*\n[^\n]*Agent Two/);
        expect(frame).not.toContain("Finished worker");

        const running = state.store.getState().hosts.h!.agents.run!;
        state.store.actions.upsertAgent("h", { ...running, status: "idle" });
        await t.renderOnce();
        expect(t.captureCharFrame()).not.toContain("Active worker");
        expect(t.captureCharFrame()).toContain("Waiting worker");
      } finally {
        t.renderer.destroy();
      }
    });
  });

  test("keyboard j/k h/l move and fold; Enter opens a session in another workspace and focuses the composer; Space keeps the tree", async () => {
    await quiet(async () => {
      const state = appState();
      const t = await testRender(<AppRoot state={state} />, { width: 132, height: 38 });
      const settle = async () => {
        await Bun.sleep(25);
        await t.renderOnce();
      };
      try {
        await settle();
        state.ui.actions.setFocus("sidebar"); // tree navigation is deliberate; the prompt is the default focus
        await settle();
        await settle();
        // 2-level rows: project p (y=3), Agent One (y=4), Agent Two (y=5) — cursor starts on the first session.
        expect(state.ui.getState().cursor).toBe(sessionKey("h", "w1", "a1"));
        t.mockInput.pressKey("h"); // jump up to project header
        await settle();
        expect(state.ui.getState().cursor).toBe(projectKey("h", "p"));
        t.mockInput.pressKey("h"); // fold project p
        await settle();
        expect(t.captureCharFrame()).not.toContain("Agent Two");
        t.mockInput.pressKey("l"); // unfold again
        await settle();
        expect(t.captureCharFrame()).toContain("Agent Two");
        t.mockInput.pressKey("j"); // -> Agent One
        await settle();
        t.mockInput.pressKey("j"); // -> Agent Two
        await settle();
        expect(state.ui.getState().cursor).toBe(sessionKey("h", "w2", "a2"));

        t.mockInput.pressEnter();
        await settle();
        expect(state.ui.getState().selectedWorkspace.h).toBe("w2");
        expect(state.ui.getState().tabs["h:w2"]).toMatchObject({ active: "a2" });
        expect(state.ui.getState().focus).toBe("composer");

        // Space opens the session but keeps the focus in the tree.
        state.ui.actions.setFocus("sidebar");
        state.ui.actions.setCursor(sessionKey("h", "w1", "a1"));
        await settle();
        t.mockInput.pressKey("space");
        await settle();
        expect(state.ui.getState().focus).toBe("sidebar");
        expect(state.ui.getState().tabs["h:w1"]).toMatchObject({ active: "a1" });

        // Mouse: clicking a session row switches workspace, opens its tab, stays in the tree.
        await t.mockMouse.click(100, 5, 0); // sidebar docks on the right; Agent Two sits at y=5
        await settle();
        expect(state.ui.getState().selectedWorkspace.h).toBe("w2");
        expect(state.ui.getState().tabs["h:w2"]).toMatchObject({ active: "a2" });
        expect(state.ui.getState().focus).toBe("sidebar");
        await t.mockMouse.click(100, 3, 0); // the project header row at y=3 folds/selects primary workspace
        await settle();
        expect(state.ui.getState().focus).toBe("sidebar");
      } finally {
        t.renderer.destroy();
      }
    });
  });

  test("live updates: status change shows, removal archives prune tabs and the cursor falls back, reconnect refreshes", async () => {
    await quiet(async () => {
      const state = appState();
      const t = await testRender(<AppRoot state={state} />, { width: 132, height: 38 });
      const settle = async () => {
        await Bun.sleep(25);
        await t.renderOnce();
      };
      try {
        await settle();
        expect(t.captureCharFrame()).toContain("Agent One");
        state.store.actions.upsertAgent("h", agent("a1", "w1", { title: "Agent One", status: "running", updatedAt: "2026-03-03T00:00:00Z" }));
        await settle();
        expect(t.captureCharFrame()).toContain("running");

        // Removing the selected session: its tab is pruned and the cursor falls back to the project header.
        state.ui.actions.setCursor(sessionKey("h", "w1", "a1"));
        await settle();
        state.store.actions.removeAgent("h", "a1");
        await settle();
        expect(state.ui.getState().cursor).toBe(projectKey("h", "p"));
        expect(state.ui.getState().tabs["h:w1"]?.tabs).toEqual([]);
        expect(t.captureCharFrame()).not.toContain("Agent One");

        // A reconnect delivers a fresh snapshot: the new session appears.
        state.store.actions.setConnection("h", { status: "disconnected" });
        state.store.actions.setAgents("h", [agent("a3", "w1", { title: "Agent Three", updatedAt: "2026-03-04T00:00:00Z" })]);
        await settle();
        expect(t.captureCharFrame()).toContain("Agent Three");

        // Archiving the last session hides it and the cursor falls back to the project header.
        state.ui.actions.setCursor(sessionKey("h", "w1", "a3"));
        await settle();
        state.store.actions.upsertAgent("h", agent("a3", "w1", { title: "Agent Three", archivedAt: "2026-03-05T00:00:00Z" }));
        await settle();
        expect(state.ui.getState().cursor).toBe(projectKey("h", "p"));
        expect(t.captureCharFrame()).not.toContain("Agent Three");
      } finally {
        t.renderer.destroy();
      }
    });
  });

  test("a cross-provider model switch replaces the agent id; tab and sidebar cursor follow", async () => {
    await quiet(async () => {
      const state = appState();
      state.ui.actions.setCursor(sessionKey("h", "w1", "a1"));
      const base: Record<string, unknown> = {
        listModels: async (provider: string) => (provider === "gemini" ? [{ id: "gemini-pro" }] : [{ id: "m1" }]),
        providers: async () => ({ entries: [{ provider: "gemini", label: "Gemini", modes: [] }] }),
        compact: async () => {
          // The daemon publishes the replacement before the RPC resolves, and archives the old agent moments later.
          state.store.actions.upsertAgent("h", agent("a9", "w1", { title: "Agent Nine", provider: "gemini", model: "gemini-pro", updatedAt: "2026-03-06T01:00:00Z" }));
          setTimeout(() => {
            state.store.actions.upsertAgent("h", agent("a1", "w1", { title: "Agent One", archivedAt: "2026-03-06T00:00:00Z" }));
          }, 0);
          return { mode: "replaced", agentId: "a9", previousAgentId: "a1", compactedBy: "test", provider: "gemini", model: "gemini-pro" };
        },
      };
      state.runtimes.get = (() => new Proxy(base, { get: (t, k) => (t as Record<string | symbol, unknown>)[k] ?? (async () => {}) })) as never;
      const t = await testRender(<AppRoot state={state} />, { width: 100, height: 28 });
      const settle = async () => {
        await Bun.sleep(25);
        await t.renderOnce();
      };
      try {
        await settle();
        state.ui.actions.openModal({ kind: "model" });
        await settle(); // the model list loads
        await t.mockInput.pressArrow("down"); // from the current claude model to the gemini one
        await settle();
        t.mockInput.pressEnter();
        await settle();
        await settle(); // the replacement snapshot lands
        expect(state.ui.getState().modal).toBeNull();
        expect(state.ui.getState().tabs["h:w1"]?.tabs).toEqual(["a9"]);
        expect(state.ui.getState().tabs["h:w1"]).toMatchObject({ active: "a9" });
        expect(state.ui.getState().cursor).toBe(sessionKey("h", "w1", "a9"));
        const frame = t.captureCharFrame();
        expect(frame).toContain("Agent Nine");
        expect(frame).not.toContain("Agent One");
      } finally {
        t.renderer.destroy();
      }
    });
  });

  test("narrow layout: no docked tree; Ctrl+B opens the overlay, Enter opens the session and closes it, Esc and outside clicks close", async () => {
    await quiet(async () => {
      const state = appState();
      const t = await testRender(<AppRoot state={state} />, { width: 80, height: 38 });
      const settle = async () => {
        await Bun.sleep(25);
        await t.renderOnce();
      };
      try {
        await settle();
        expect(state.ui.getState().narrowLayout).toBe(true);
        t.mockInput.pressKey("x", { ctrl: true });
        await settle();
        t.mockInput.pressKey("b");
        await settle();
        expect(state.ui.getState().modal).toMatchObject({ kind: "workspaceTree" });
        expect(state.ui.getState().focus).toBe("sidebar");
        expect(t.captureCharFrame()).toContain("Agent Two"); // the overlay drawer lists every workspace
        t.mockInput.pressEscape();
        await settle();
        expect(state.ui.getState().modal).toBeNull();
        expect(state.ui.getState().focus).toBe("composer"); // w1 still has an open tab

        // Enter on a session in another workspace opens it, closes the overlay, focuses the composer.
        t.mockInput.pressKey("x", { ctrl: true });
        await settle();
        t.mockInput.pressKey("b");
        await settle();
        t.mockInput.pressKey("j"); // Agent One -> Agent Two
        await settle();
        t.mockInput.pressEnter();
        await settle();
        expect(state.ui.getState().modal).toBeNull();
        expect(state.ui.getState().selectedWorkspace.h).toBe("w2");
        expect(state.ui.getState().tabs["h:w2"]).toMatchObject({ active: "a2" });
        expect(state.ui.getState().focus).toBe("composer");

        // A click outside the drawer closes it.
        t.mockInput.pressKey("x", { ctrl: true });
        await settle();
        t.mockInput.pressKey("b");
        await settle();
        await t.mockMouse.click(10, 10, 0);
        await settle();
        expect(state.ui.getState().modal).toBeNull();
      } finally {
        t.renderer.destroy();
      }
    });
  });

  test("wide layout docks the tree on the right; Ctrl+B undocks it instead of opening the overlay", async () => {
    await quiet(async () => {
      const state = appState();
      const t = await testRender(<AppRoot state={state} />, { width: 132, height: 38 });
      const settle = async () => {
        await Bun.sleep(25);
        await t.renderOnce();
      };
      try {
        await settle();
        expect(state.ui.getState().narrowLayout).toBe(false);
        expect(t.captureCharFrame()).toContain("Agent Two"); // the docked tree lists sessions
        t.mockInput.pressKey("x", { ctrl: true });
        await settle();
        t.mockInput.pressKey("b");
        await settle();
        expect(state.ui.getState().modal).toBeNull();
        expect(state.ui.getState().sidebarVisible).toBe(false);
        expect(t.captureCharFrame()).not.toContain("Workspaces"); // the docked tree is gone
        t.mockInput.pressKey("x", { ctrl: true });
        await settle();
        t.mockInput.pressKey("b");
        await settle();
        expect(state.ui.getState().sidebarVisible).toBe(true);
      } finally {
        t.renderer.destroy();
      }
    });
  });
});
