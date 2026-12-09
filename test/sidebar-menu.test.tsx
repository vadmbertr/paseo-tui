import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { DEFAULT_SETTINGS } from "../src/config/settings";
import { installDispatcher } from "../src/keyboard/dispatch";
import { AppContext } from "../src/stores/context";
import { createSessionStore } from "../src/stores/session";
import { createSettingsStore } from "../src/stores/settings";
import { createUiStore } from "../src/stores/ui";
import { App } from "../src/ui/App";
import { menuPlacement } from "../src/ui/sidebar/ContextMenu";
import { menuAgentTarget, menuItems, projectWorkspace } from "../src/ui/sidebar/menu-model";

const ws = (id: string, extra: Record<string, unknown> = {}) =>
  ({ id, projectId: "p", projectDisplayName: "proj", name: id, title: id, status: "done", workspaceKind: "local_checkout", workspaceDirectory: `/r/${id}`,
     createdAt: "2026-01-01T00:00:00Z", activityAt: null, statusEnteredAt: null, pinnedAt: null, archivingAt: null, ...extra }) as any;
const agent = (id: string, workspaceId: string, extra: Record<string, unknown> = {}) =>
  ({ id, workspaceId, status: "idle", archivedAt: null, ...extra }) as any;

const host = (extra: Record<string, unknown> = {}) => ({
  projects: { p: { projectId: "p", projectDisplayName: "proj" } as any },
  workspaces: { a: ws("a", { activityAt: "2026-02-01T00:00:00Z" }), b: ws("b", { activityAt: "2026-03-01T00:00:00Z" }) },
  agents: {},
  collapsed: {},
  ...extra,
});

describe("sidebar menu model", () => {
  test("a workspace offers open, new agent, copy path and a danger-styled archive", () => {
    const items = menuItems(host(), "h", { kind: "workspace", workspaceId: "a" });
    expect(items.map((i) => i.id)).toEqual(["open", "newAgent", "copyPath", "archive"]);
    expect(items.find((i) => i.id === "archive")?.danger).toBe(true);
  });

  test("copy path is unavailable without a directory; a project with no workspace cannot start an agent", () => {
    const noDir = host({ workspaces: { a: ws("a", { workspaceDirectory: null, projectRootPath: null }) } });
    expect(menuItems(noDir, "h", { kind: "workspace", workspaceId: "a" }).find((i) => i.id === "copyPath")?.disabled).toBe(true);
    const empty = host({ workspaces: {} });
    expect(menuItems(empty, "h", { kind: "project", projectId: "p" }).find((i) => i.id === "newAgent")?.disabled).toBe(true);
  });

  test("a project's menu folds it and starts agents in its most recent workspace", () => {
    expect(projectWorkspace(host(), "p")?.id).toBe("b");
    expect(menuItems(host(), "h", { kind: "project", projectId: "p" }).map((i) => i.label)).toEqual(["Open", "New session", "Copy path", "Collapse", "Remove project…"]);
    expect(menuItems(host({ collapsed: { "h:p": true } }), "h", { kind: "project", projectId: "p" })[3]!.label).toBe("Expand");
    expect(menuAgentTarget(host(), "h", { kind: "project", projectId: "p" })).toEqual({ hostId: "h", workspaceId: "b", cwd: "/r/b", label: "b" });
  });

  test("the menu stays on screen", () => {
    const term = { width: 80, height: 24 };
    expect(menuPlacement(5, 4, 20, 6, term)).toEqual({ left: 5, top: 4 });
    expect(menuPlacement(75, 22, 20, 6, term)).toEqual({ left: 60, top: 17 });
  });
});

function setup() {
  const store = createSessionStore();
  store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
  store.actions.setActiveHost("h");
  store.actions.setProjects("h", [{ projectId: "p", projectDisplayName: "proj" } as never]);
  store.actions.setWorkspaces("h", [ws("w1", { activityAt: "2026-03-01T00:00:00Z" }), ws("w2")]);
  store.actions.setAgents("h", [agent("a1", "w1", { updatedAt: "2026-03-01T00:00:00Z" })]);
  const ui = createUiStore();
  ui.actions.selectWorkspace("h", "w1");
  ui.actions.updateTabs("h:w1", (s) => ({ ...s, tabs: ["a1"], active: "a1", mru: ["a1"] }));
  const archived: string[] = [];
  const removed: string[] = [];
  const runtimes = {
    get: () => ({
      archive: async (id: string) => void archived.push(id),
      removeProject: async (id: string) => { removed.push(id); return ["w1", "w2"]; },
    }),
  } as never;
  const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
  installDispatcher({ ui, store, runtimes, settings, quit: () => {} });
  return { store, ui, runtimes, settings, archived, removed };
}

describe("sidebar menu in the app", () => {
  test("right-click on a session row opens its menu; Archive… confirms, then closes its tab", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const s = setup();
      const t = await testRender(
        <AppContext.Provider value={s}><App /></AppContext.Provider>,
        { width: 100, height: 28 },
      );
      await t.renderOnce();
      // 2-level tree: project "proj" at y=3, session "a1" directly underneath at y=4 (no "w1" branch row).
      expect(t.captureCharFrame()).toContain("proj");
      expect(t.captureCharFrame()).not.toContain("w2");
      await t.mockMouse.click(80, 4, 2); // session row at y=4
      await t.renderOnce();
      expect(s.ui.getState().modal).toMatchObject({ kind: "sidebarMenu", hostId: "h", target: { kind: "session", workspaceId: "w1", agentId: "a1" }, x: 80, y: 4 });

      for (let i = 0; i < 2; i++) t.mockInput.pressArrow("down"); // Open -> Rename… -> Archive…
      await Bun.sleep(10);
      await t.renderOnce();
      t.mockInput.pressEnter();
      await Bun.sleep(10);
      await t.renderOnce();
      expect(s.ui.getState().modal).toMatchObject({ kind: "confirm", action: "agent.archive", payload: "a1" });
      expect(s.archived).toEqual([]);

      t.mockInput.pressKey("y");
      await Bun.sleep(30);
      await t.renderOnce();
      expect(s.archived).toEqual(["a1"]);
      expect(s.ui.getState().tabs["h:w1"]?.tabs).toEqual([]);
      t.renderer.destroy();
    } finally {
      console.error = origError;
    }
  });

  test("clicking outside the menu closes it without acting; a left click never opens it", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const s = setup();
      const t = await testRender(
        <AppContext.Provider value={s}><App /></AppContext.Provider>,
        { width: 100, height: 28 },
      );
      await t.renderOnce();
      await t.mockMouse.click(80, 4, 0); // the tree docks on the right at this width
      await t.renderOnce();
      expect(s.ui.getState().modal).toBeNull();
      await t.mockMouse.click(80, 4, 2);
      await t.renderOnce();
      expect(s.ui.getState().modal?.kind).toBe("sidebarMenu");
      await t.mockMouse.click(90, 20, 0);
      await t.renderOnce();
      expect(s.ui.getState().modal).toBeNull();
      expect(s.archived).toEqual([]);
      t.renderer.destroy();
    } finally {
      console.error = origError;
    }
  });
});
