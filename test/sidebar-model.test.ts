import { describe, expect, test } from "bun:test";
import { buildSidebarRows, moveCursor, resolveCursor, projectKey } from "../src/ui/sidebar/model";

const ws = (id: string, projectId: string, extra: Record<string, unknown> = {}) =>
  ({ id, projectId, projectDisplayName: projectId, name: id, title: null, status: "done", workspaceKind: "local_checkout",
     createdAt: "2026-01-01T00:00:00Z", activityAt: null, statusEnteredAt: null, pinnedAt: null, archivingAt: null, ...extra }) as any;
const agent = (id: string, workspaceId: string, extra: Record<string, unknown> = {}) =>
  ({ id, workspaceId, status: "idle", archivedAt: null, requiresAttention: false, pendingPermissions: [], ...extra }) as any;

const input = (collapsed: Record<string, true> = {}) => ({
  hostId: "h",
  projects: { p1: { projectId: "p1", projectDisplayName: "alpha" } as any, p2: { projectId: "p2", projectDisplayName: "beta" } as any },
  workspaces: {
    a: ws("a", "p1", { activityAt: "2026-02-01T00:00:00Z" }),
    b: ws("b", "p1", { activityAt: "2026-03-01T00:00:00Z", status: "running" }),
    c: ws("c", "p1", { pinnedAt: "2026-01-01T00:00:00Z" }),
    d: ws("d", "p2", { activityAt: "2026-04-01T00:00:00Z" }),
  },
  agents: {
    x: agent("x", "b", { status: "running" }),
    y: agent("y", "b", { requiresAttention: true, pendingPermissions: [{}, {}] }),
    z: agent("z", "b", { archivedAt: "2026-01-01" }),
  },
  collapsed,
});

describe("sidebar model", () => {
  test("projects ordered by latest activity; sessions from all checkouts sit directly under their project without branch rows", () => {
    const rows = buildSidebarRows(input());
    expect(rows.map((r) => (r.kind === "project" ? r.label : r.kind === "session" ? `ws:${r.workspaceId}/${r.agentId}` : r.workspaceId)))
      .toEqual(["beta", "alpha", "ws:b/x", "ws:b/y"]);
    expect(rows.some((r) => r.kind === "workspace")).toBe(false);
  });

  test("project header rolls up session count and permissions, excluding archived agents", () => {
    const alpha = buildSidebarRows(input()).find((r) => r.kind === "project" && r.label === "alpha") as any;
    expect(alpha.sessionCount).toBe(2);
    expect(alpha.permissions).toBe(2);
    expect(alpha.primaryWorkspaceId).toBe("c"); // pinned non-worktree preferred
  });

  test("collapsed project hides sessions and rolls up status", () => {
    const rows = buildSidebarRows(input({ [projectKey("h", "p1")]: true }));
    const alpha = rows.find((r) => r.kind === "project" && r.label === "alpha") as any;
    expect(alpha.collapsed).toBe(true);
    expect(alpha.status).toBe("needs_input");
    expect(rows.filter((r) => r.kind === "session")).toEqual([]);
  });

  test("project status rollup ignores daemon attention/needs_input when permissions === 0", () => {
    const rows = buildSidebarRows({
      hostId: "h",
      projects: { p1: { projectId: "p1", projectDisplayName: "idle-proj" } as any },
      workspaces: {
        w1: ws("w1", "p1", { status: "attention" }),
        w2: ws("w2", "p1", { status: "needs_input" }),
      },
      agents: {
        a1: agent("a1", "w1", { status: "idle", requiresAttention: true, pendingPermissions: [] }),
      },
      collapsed: {},
    });
    const proj = rows.find((r) => r.kind === "project" && r.label === "idle-proj") as any;
    expect(proj.permissions).toBe(0);
    expect(proj.status).toBeNull();
  });

  test("cursor helpers", () => {
    const rows = buildSidebarRows(input());
    expect(resolveCursor(rows, null)).toBe(rows.find((r) => r.kind === "session")!.key);
    expect(resolveCursor(rows, "gone")).toBe(rows.find((r) => r.kind === "session")!.key);
    expect(moveCursor(rows, rows[0]!.key, -1)).toBe(rows[0]!.key);
    expect(moveCursor(rows, rows[0]!.key, 99)).toBe(rows.at(-1)!.key);
  });
});
