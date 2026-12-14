import { getParentAddressFromLabels } from "@getpaseo/protocol/agent-labels";
import type { PaseoAgent } from "@getpaseo/client";
import type { HostState } from "../stores/session";

type AgentHost = Pick<HostState, "agents" | "serverId">;

function routerBackingIds(front: PaseoAgent, agents: AgentHost["agents"], serverId: string): Set<string> {
  const ids = new Set<string>();
  if (front.provider !== "router") return ids;
  const raw = front.runtimeInfo?.sessionId;
  const persisted = front.persistence?.metadata?.pluginProviderPersistence as { data?: { activeBackingAgentId?: unknown; backingHistory?: unknown } } | undefined;
  let data = persisted?.data;
  if (raw?.startsWith("plugin:")) {
    try {
      data = JSON.parse(raw.slice(7))?.data ?? data;
    } catch {
      // Keep using persistence metadata when the runtime snapshot cannot be read.
    }
  }
  if (typeof data?.activeBackingAgentId === "string") ids.add(data.activeBackingAgentId);
  if (Array.isArray(data?.backingHistory)) {
    for (const id of data.backingHistory) if (typeof id === "string") ids.add(id);
  }
  for (const agent of Object.values(agents)) {
    const address = getParentAddressFromLabels(agent.labels, serverId);
    if (address?.agentId === front.id && address.serverId === serverId &&
      agent.labels?.["paseo.router-front-agent-id"] === front.id &&
      agent.labels?.["paseo.router-role"] === "orchestrator") ids.add(agent.id);
  }
  for (const id of ids) {
    if (agents[id] && agents[id].workspaceId !== front.workspaceId) ids.delete(id);
  }
  return ids;
}

export function visibleChildren(host: AgentHost | null | undefined, parentId: string | undefined): PaseoAgent[] {
  const parent = parentId ? host?.agents[parentId] : undefined;
  if (!host || !parent) return [];
  const localServer = host.serverId ?? "";
  const backingIds = routerBackingIds(parent, host.agents, localServer);
  return Object.values(host.agents).filter((agent) => {
    if (agent.id === parent.id || agent.workspaceId !== parent.workspaceId ||
      agent.archivedAt || agent.status === "closed" || backingIds.has(agent.id)) return false;
    const address = getParentAddressFromLabels(agent.labels, localServer);
    if (!address || address.serverId !== localServer) return false;
    if (address.agentId === parent.id || backingIds.has(address.agentId)) return true;
    // The default feed can omit hidden backings before the front records their IDs.
    return parent.provider === "router" && !host.agents[address.agentId] &&
      agent.labels?.["paseo.router-front-agent-id"] === parent.id;
  });
}

export function childIsActive(agent: PaseoAgent): boolean {
  return agent.status === "running" || !!agent.pendingPermissions?.length;
}
