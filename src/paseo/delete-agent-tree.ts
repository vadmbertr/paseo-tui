import { getParentAddressFromLabels } from "@getpaseo/protocol/agent-labels";
import type { HostState, SessionStore } from "../stores/session";
import type { RuntimeManager } from "./runtime-manager";

type DeleteTarget = { hostId: string; agentId: string; workspaceId?: string; title?: string | null };
const addressKey = (hostId: string, agentId: string) => JSON.stringify([hostId, agentId]);

/** Delete descendants first so a failed child leaves its ancestors available for retry. */
export async function deleteAgentTree(
  store: SessionStore,
  runtimes: Pick<RuntimeManager, "get">,
  hostId: string,
  agentId: string,
  onDeleted: (target: DeleteTarget) => void,
) {
  const { hosts } = store.getState();
  const root = hosts[hostId];
  if (!root || !runtimes.get(hostId)) throw new Error("Host unavailable");

  const readHost = async (host: HostState) => {
    const id = host.config.id;
    if (id === hostId || host.connection.status === "connected") {
      const runtime = runtimes.get(id);
      if (!runtime) throw new Error(`Host unavailable: ${host.config.label}`);
      const snapshot = await runtime.listAgentsForDeletion();
      return { id, serverId: snapshot.serverId ?? host.serverId, agents: snapshot.agents, reachable: true };
    }
    return { id, serverId: host.serverId, agents: Object.values(host.agents), reachable: false };
  };
  const snapshots = await Promise.all([root, ...Object.values(hosts).filter((h) => h !== root)].map(readHost));
  const hostForServer = new Map<string, string>();
  const children = new Map<string, DeleteTarget[]>();
  const unreachable = new Set<string>();

  // Prefer one reachable connection per server. The selected host comes first.
  const ordered = [...snapshots.filter((s) => s.reachable), ...snapshots.filter((s) => !s.reachable)];
  for (const snapshot of ordered) {
    if (snapshot.serverId && !hostForServer.has(snapshot.serverId)) hostForServer.set(snapshot.serverId, snapshot.id);
    if (!snapshot.reachable) unreachable.add(snapshot.id);
  }
  for (const snapshot of ordered) {
    if (snapshot.serverId && hostForServer.get(snapshot.serverId) !== snapshot.id) continue;
    for (const agent of snapshot.agents) {
      const parent = getParentAddressFromLabels(agent.labels, snapshot.serverId ?? "");
      if (!parent) continue;
      const parentHost = parent.serverId ? hostForServer.get(parent.serverId) : snapshot.id;
      if (!parentHost) continue;
      const key = addressKey(parentHost, parent.agentId);
      const siblings = children.get(key) ?? [];
      siblings.push({ hostId: snapshot.id, agentId: agent.id, workspaceId: agent.workspaceId, title: agent.title });
      children.set(key, siblings);
    }
  }

  const seen = new Set<string>();
  const targets: DeleteTarget[] = [];
  const visit = (target: DeleteTarget) => {
    const key = addressKey(target.hostId, target.agentId);
    if (seen.has(key)) return;
    seen.add(key);
    if (unreachable.has(target.hostId)) throw new Error(`Subagent host unavailable: ${hosts[target.hostId]!.config.label}`);
    for (const child of children.get(key) ?? []) visit(child);
    targets.push(target);
  };
  const agent = snapshots[0]?.agents.find((a) => a.id === agentId) ?? root.agents[agentId];
  visit({ hostId, agentId, workspaceId: agent?.workspaceId, title: agent?.title });

  for (const target of targets) {
    const runtime = runtimes.get(target.hostId);
    if (!runtime) throw new Error(`Host unavailable: ${target.hostId}`);
    try {
      await runtime.delete(target.agentId);
    } catch (error) {
      throw new Error(`Could not delete ${target.title || target.agentId}: ${error instanceof Error ? error.message : String(error)}`);
    }
    onDeleted(target);
  }
}
