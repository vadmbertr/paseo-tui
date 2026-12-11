import { timelineKey, type HostState, type SessionState } from "../stores/session";
import type { ShellRun } from "../stores/ui";
import { visibleChildren } from "./session-family";

export function shellAgents(host: HostState | undefined, agentId: string | undefined) {
  const agent = agentId ? host?.agents[agentId] : undefined;
  return agent ? [agent, ...visibleChildren(host, agentId)] : [];
}

export function runningAgentShells(
  timelines: SessionState["timelines"],
  host: HostState | undefined,
  agentId: string | undefined,
): ShellRun[] {
  if (!host) return [];
  return shellAgents(host, agentId).flatMap((agent) =>
    (timelines[timelineKey(host.config.id, agent.id)]?.entries ?? []).flatMap(({ item, timestamp }) => {
      if (item.type !== "tool_call" || item.status !== "running" || item.detail?.type !== "shell") return [];
      return [{
        id: `agent:${agent.id}:${item.callId}`,
        source: agent.title || agent.id,
        command: item.detail.command,
        output: item.detail.output ?? "",
        status: "running" as const,
        startedAt: timestamp ? Date.parse(timestamp) : 0,
      }];
    }),
  );
}
