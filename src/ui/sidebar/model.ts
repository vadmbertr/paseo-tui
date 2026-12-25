/**
 * Pure sidebar model: session state → flat list of rows (project headers and
 * workspace rows), mirroring the Desktop sidebar's project ▸ workspace tree.
 */
import { isDelegatedAgent } from "@getpaseo/protocol/agent-labels";
import type { PaseoAgent, PaseoProject, PaseoWorkspace } from "@getpaseo/client";
import { childIsActive, visibleChildren } from "../../paseo/session-family";
import { tabsKey } from "../../stores/ui";
import type { WorkspaceTabs } from "../workspace/tabs-model";

export type WorkspaceStatus = PaseoWorkspace["status"];

export interface AgentStats {
  total: number;
  running: number;
  attention: number;
  permissions: number;
}

export interface ProjectRow {
  kind: "project";
  key: string;
  projectId: string;
  /** Primary checkout workspace for this project (non-worktree preferred), if any. */
  primaryWorkspaceId: string | null;
  label: string;
  collapsed: boolean;
  workspaceCount: number;
  sessionCount: number;
  permissions: number;
  isSelected: boolean;
  /** Rolled-up status so a project header signals activity. */
  status: WorkspaceStatus | null;
}

export interface WorkspaceRow {
  kind: "workspace";
  key: string;
  projectKey: string;
  workspaceId: string;
  label: string;
  branch: string | null;
  status: WorkspaceStatus;
  pinned: boolean;
  isWorktree: boolean;
  diff: { additions: number; deletions: number } | null;
  agents: AgentStats;
}

export interface SessionRow {
  kind: "session";
  /** Composite: sessionKey(hostId, workspaceId, agentId). */
  key: string;
  projectKey: string;
  workspaceKey: string;
  workspaceId: string;
  agentId: string;
  parentAgentId?: string;
  label: string;
  provider: string;
  model: string | null;
  status: PaseoAgent["status"];
  requiresAttention: boolean;
  pendingPermissions: number;
  hasOpenTab: boolean;
  /** Matches the active tab in this workspace while it is the selected workspace. */
  isActive: boolean;
}

export type SidebarRow = ProjectRow | WorkspaceRow | SessionRow;

export interface SidebarInput {
  hostId: string;
  serverId?: string | null;
  projects: Record<string, PaseoProject>;
  workspaces: Record<string, PaseoWorkspace>;
  agents: Record<string, PaseoAgent>;
  collapsed: Record<string, true>;
  /** Tab state per workspace (tabsKey(hostId, workspaceId)); omittable in tests. */
  tabs?: Record<string, WorkspaceTabs>;
  /** The selected workspace on this host, for the active-session marker. */
  selectedWorkspaceId?: string;
}

/** Most urgent first; used to roll workspace status up to the project. */
const STATUS_PRIORITY: WorkspaceStatus[] = ["needs_input", "attention", "failed", "running", "done"];

export const projectKey = (hostId: string, projectId: string) => `${hostId}:${projectId}`;
export const workspaceKey = (hostId: string, workspaceId: string) => `${hostId}:ws:${workspaceId}`;
export const sessionKey = (hostId: string, workspaceId: string, agentId: string) => `${workspaceKey(hostId, workspaceId)}:agent:${agentId}`;

/**
 * Root sessions of a live workspace. Active delegated children are listed
 * under their root session.
 */
export function isVisibleTopLevelSession(agent: PaseoAgent): boolean {
  if (!agent.workspaceId || agent.archivedAt) return false;
  if (isDelegatedAgent(agent)) return false;
  const bg = agent as { background?: boolean };
  if (bg.background === true || agent.labels?.["paseo.background"] === "true") return false;
  const routed = agent.labels?.["paseo.router-front-agent-id"];
  if (typeof routed === "string" && routed.length > 0) return false;
  return true;
}

export function agentStatsByWorkspace(agents: Record<string, PaseoAgent>): Map<string, AgentStats> {
  const out = new Map<string, AgentStats>();
  for (const a of Object.values(agents)) {
    if (!isVisibleTopLevelSession(a) || !a.workspaceId) continue;
    const s = out.get(a.workspaceId) ?? { total: 0, running: 0, attention: 0, permissions: 0 };
    s.total++;
    if (a.status === "running") s.running++;
    if (a.requiresAttention) s.attention++;
    s.permissions += a.pendingPermissions?.length ?? 0;
    out.set(a.workspaceId, s);
  }
  return out;
}

const recency = (w: PaseoWorkspace) => Date.parse(w.activityAt ?? w.statusEnteredAt ?? w.createdAt ?? "") || 0;

export function compareWorkspaces(a: PaseoWorkspace, b: PaseoWorkspace): number {
  const pa = a.pinnedAt ? 1 : 0;
  const pb = b.pinnedAt ? 1 : 0;
  if (pa !== pb) return pb - pa;
  const wa = a.workspaceKind === "worktree" ? 1 : 0;
  const wb = b.workspaceKind === "worktree" ? 1 : 0;
  if (wa !== wb) return wa - wb;
  return recency(b) - recency(a);
}

export function workspaceLabel(w: PaseoWorkspace): string {
  return (w.title || w.name || w.id).trim();
}

export function workspaceBranch(w: PaseoWorkspace): string | null {
  const checkout = (w as { project?: { checkout?: { currentBranch?: string | null } } }).project?.checkout;
  return checkout?.currentBranch ?? null;
}

export function buildSidebarRows(input: SidebarInput): SidebarRow[] {
  const { hostId, serverId = null, projects, workspaces, agents, collapsed, tabs, selectedWorkspaceId } = input;
  const host = { agents, serverId };
  const stats = agentStatsByWorkspace(agents);

  const byProject = new Map<string, PaseoWorkspace[]>();
  for (const w of Object.values(workspaces)) {
    if (w.archivingAt) continue;
    const list = byProject.get(w.projectId) ?? [];
    list.push(w);
    byProject.set(w.projectId, list);
  }

  // Projects known only through a workspace still get a header.
  const projectIds = new Set([...Object.keys(projects), ...byProject.keys()]);
  const groups = [...projectIds].map((projectId) => {
    const list = (byProject.get(projectId) ?? []).sort(compareWorkspaces);
    const p = projects[projectId];
    const label = p?.projectCustomName || p?.projectDisplayName || list[0]?.projectDisplayName || projectId;
    return { projectId, label, list, latest: list.length ? Math.max(...list.map(recency)) : 0 };
  });
  // Active projects first (by latest workspace activity), then empty ones alphabetically.
  groups.sort((a, b) => b.latest - a.latest || a.label.localeCompare(b.label));

  const rows: SidebarRow[] = [];
  for (const g of groups) {
    const pk = projectKey(hostId, g.projectId);
    const isCollapsed = !!collapsed[pk];
    const wsIds = new Set(g.list.map((w) => w.id));
    const sessions = Object.values(agents)
      .filter((a) => a.workspaceId && wsIds.has(a.workspaceId) && isVisibleTopLevelSession(a))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
    const permissions = g.list.reduce((n, w) => n + (stats.get(w.id)?.permissions ?? 0), 0);
    const statuses = new Set(g.list.map((w) => w.status));
    if (permissions > 0) statuses.add("needs_input");
    else {
      statuses.delete("needs_input");
      statuses.delete("attention");
    }
    if (sessions.some((s) => s.status === "running")) statuses.add("running");
    const primary = g.list.find((w) => w.workspaceKind !== "worktree") ?? g.list[0] ?? null;
    rows.push({
      kind: "project",
      key: pk,
      projectId: g.projectId,
      primaryWorkspaceId: primary?.id ?? null,
      label: g.label,
      collapsed: isCollapsed,
      workspaceCount: g.list.length,
      sessionCount: sessions.length,
      permissions,
      isSelected: !!selectedWorkspaceId && wsIds.has(selectedWorkspaceId),
      status: STATUS_PRIORITY.find((s) => statuses.has(s)) ?? null,
    });
    if (isCollapsed) continue;
    const appendSession = (a: PaseoAgent, parentAgentId?: string) => {
      const wsId = a.workspaceId!;
      const wsTabs = tabs?.[tabsKey(hostId, wsId)];
      rows.push({
        kind: "session",
        key: sessionKey(hostId, wsId, a.id),
        projectKey: pk,
        workspaceKey: workspaceKey(hostId, wsId),
        workspaceId: wsId,
        agentId: a.id,
        parentAgentId,
        label: a.title || "Untitled agent",
        provider: a.provider,
        model: a.model ?? null,
        status: a.status,
        requiresAttention: !!a.requiresAttention,
        pendingPermissions: a.pendingPermissions?.length ?? 0,
        hasOpenTab: wsTabs?.tabs.includes(a.id) ?? false,
        isActive: selectedWorkspaceId === wsId && wsTabs?.active === a.id,
      });
    };
    for (const session of sessions) {
      appendSession(session);
      for (const child of visibleChildren(host, session.id).filter(childIsActive)) {
        appendSession(child, session.id);
      }
    }
  }
  return rows;
}

/** Keeps the cursor on a valid row after the list changes (collapse moves it explicitly). */
export function resolveCursor(rows: SidebarRow[], cursor: string | null): string | null {
  if (rows.length === 0) return null;
  if (cursor && rows.some((r) => r.key === cursor)) return cursor;
  // A vanished session (archived, deleted, replaced) falls back to its project header.
  if (cursor?.includes(":agent:")) {
    const wsPrefix = cursor.split(":agent:")[0]!;
    const wsId = wsPrefix.split(":ws:")[1];
    const sibling = wsId ? rows.find((r) => r.kind === "session" && r.workspaceId === wsId) : undefined;
    if (sibling) return sibling.key;
    const parent = wsId ? rows.find((r) => r.kind === "project" && r.primaryWorkspaceId === wsId) : undefined;
    if (parent) return parent.key;
  }
  return rows.find((r) => r.kind === "session")?.key ?? rows[0]!.key;
}

export function moveCursor(rows: SidebarRow[], cursor: string | null, delta: number): string | null {
  if (rows.length === 0) return null;
  const i = Math.max(0, rows.findIndex((r) => r.key === cursor));
  return rows[Math.min(rows.length - 1, Math.max(0, i + delta))]!.key;
}
