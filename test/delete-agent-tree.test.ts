import { describe, expect, test } from "bun:test";
import type { PaseoAgent } from "@getpaseo/client";
import { parentAddressLabels } from "@getpaseo/protocol/agent-labels";
import { deleteAgentTree } from "../src/paseo/delete-agent-tree";
import type { RuntimeManager } from "../src/paseo/runtime-manager";
import { createSessionStore } from "../src/stores/session";

function agent(id: string, attributes: Partial<PaseoAgent> = {}): PaseoAgent {
  return { id, title: id, workspaceId: "w", ...attributes } as PaseoAgent;
}

function fixture() {
  const store = createSessionStore();
  for (const id of ["local", "remote", "other"]) {
    store.actions.addHost({ id, label: id, url: `ws://${id}/ws` });
    store.actions.setConnection(id, { status: "connected" });
    store.actions.setServerInfo(id, { serverId: `${id}-server` });
  }
  const parent = (server: string, agentId: string) => parentAddressLabels({ serverId: `${server}-server`, agentId });
  const snapshots: Record<string, PaseoAgent[]> = {
    local: [
      agent("root"),
      agent("child", { labels: { "paseo.parent-agent-id": "root" } }),
      agent("archived", { labels: parent("local", "child"), archivedAt: "2026-01-01", workspaceId: "archive" }),
      agent("grandchild", { labels: parent("remote", "delegated") }),
      agent("unrelated", { labels: parent("other", "root") }),
    ],
    remote: [agent("delegated", { labels: parent("local", "child"), workspaceId: "elsewhere" })],
    other: [agent("root")],
  };
  const requests: string[] = [];
  const deleted: string[] = [];
  let failure: string | undefined;
  const runtimes = {
    get: (hostId: string) => ({
      listAgentsForDeletion: async () => ({ agents: snapshots[hostId]!, serverId: `${hostId}-server` }),
      delete: async (id: string) => {
        requests.push(`${hostId}/${id}`);
        if (id === failure) throw new Error("request rejected");
        snapshots[hostId] = snapshots[hostId]!.filter((a) => a.id !== id);
      },
    }),
  } as unknown as Pick<RuntimeManager, "get">;
  return {
    store, snapshots, requests, deleted,
    failOn: (id?: string) => { failure = id; },
    deleteTree: () => deleteAgentTree(store, runtimes, "local", "root", (target) => {
      deleted.push(`${target.hostId}/${target.workspaceId}/${target.agentId}`);
    }),
  };
}

describe("recursive agent deletion", () => {
  test("deletes descendants before their parents across hosts and workspaces, including archived records", async () => {
    const f = fixture();
    await f.deleteTree();
    expect(f.requests).toEqual(["local/archived", "local/grandchild", "remote/delegated", "local/child", "local/root"]);
    expect(f.deleted).toEqual(["local/archive/archived", "local/w/grandchild", "remote/elsewhere/delegated", "local/w/child", "local/w/root"]);
    expect(f.snapshots.other?.map((a) => a.id)).toEqual(["root"]);
    expect(f.snapshots.local?.map((a) => a.id)).toEqual(["unrelated"]);
  });

  test("keeps the ancestors on failure and retries against the latest records", async () => {
    const f = fixture();
    f.failOn("grandchild");
    await expect(f.deleteTree()).rejects.toThrow("Could not delete grandchild: request rejected");
    expect(f.requests).toEqual(["local/archived", "local/grandchild"]);
    expect(f.deleted).toEqual(["local/archive/archived"]);
    f.failOn();
    await f.deleteTree();
    expect(f.requests.slice(2)).toEqual(["local/grandchild", "remote/delegated", "local/child", "local/root"]);
  });

  test("preserves the tree when a known descendant's host is offline", async () => {
    const f = fixture();
    f.store.actions.setAgents("remote", f.snapshots.remote!);
    f.store.actions.setConnection("remote", { status: "disconnected" });
    await expect(f.deleteTree()).rejects.toThrow("Subagent host unavailable: remote");
    expect(f.requests).toEqual([]);
  });
});
