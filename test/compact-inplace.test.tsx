import { describe, expect, mock, test } from "bun:test";
import { isCompacting, type CompactionEvent, type CompactionResult } from "../src/paseo/compaction";
import { HostRuntime } from "../src/paseo/host-runtime";
import { createSessionStore } from "../src/stores/session";
import { createUiStore, tabsKey } from "../src/stores/ui";
import { resolveSlash, visibleSlash } from "../src/ui/agent/slash";
import { replaceTab } from "../src/ui/workspace/tabs-model";

test("host runtime invokes compaction on the SDK's underlying daemon client", async () => {
  const runtime = new HostRuntime({ id: "h", label: "local", url: "ws://x/ws" }, createSessionStore());
  const result = { mode: "in-place", agentId: "a1", compactedBy: "alan/test", provider: "router", model: "orchestrator" } as const;
  const invokePluginRpc = mock(async (_id: string, _method: string, _input: unknown) => result);
  Object.defineProperty(runtime, "client", { value: { daemon: { invokePluginRpc } } });

  expect(await runtime.compact("a1")).toEqual(result);
  expect(invokePluginRpc).toHaveBeenCalledWith("paseo-box-router", "router.compact", { agentId: "a1", archiveOld: true });
});

test("switch falls back only when the router is absent", async () => {
  const runtime = new HostRuntime({ id: "h", label: "local", url: "ws://x/ws" }, createSessionStore());
  const invokePluginRpc = mock(async () => { throw new Error("Handover failed"); });
  Object.defineProperty(runtime, "client", { value: { daemon: { invokePluginRpc } } });
  runtime.fork = mock(async () => "a2");
  runtime.archive = mock(async () => ({ archivedAt: "2026-01-01" }));
  const target = { provider: "opencode", model: "alan/test" };

  await expect(runtime.compact("a1", target)).rejects.toThrow("Handover failed");
  expect(runtime.fork).not.toHaveBeenCalled();

  invokePluginRpc.mockImplementation(async () => { throw new Error("Plugin is not available: paseo-box-router"); });
  expect(await runtime.compact("a1", target)).toMatchObject({ mode: "replaced", agentId: "a2", previousAgentId: "a1" });
  expect(runtime.archive).toHaveBeenCalledWith("a1");
});

describe("replaceTab", () => {
  test("swaps an agent in-place at its exact tab index and updates MRU without creating a second tab", () => {
    const before = { tabs: ["a", "b", "c"], active: "b", mru: ["b", "a", "c"] };
    expect(replaceTab(before, "b", "b2")).toEqual({
      tabs: ["a", "b2", "c"],
      active: "b2",
      mru: ["b2", "a", "c"],
    });
  });

  test("preserves active tab when replacing a background tab", () => {
    const before = { tabs: ["a", "b"], active: "a", mru: ["a", "b"] };
    expect(replaceTab(before, "b", "b2")).toEqual({
      tabs: ["a", "b2"],
      active: "a",
      mru: ["b2", "a"],
    });
  });
});

describe("/compact slash command", () => {
  const makeCtx = (provider: string, compactImpl: (id: string) => Promise<any>) => {
    const store = createSessionStore();
    store.actions.addHost({ id: "h", label: "local", url: "ws://x/ws" });
    store.actions.setActiveHost("h");
    store.actions.setWorkspaces("h", [{ id: "w", projectId: "p", title: "W", status: "idle" } as never]);
    store.actions.setAgents("h", [{
      id: "a1",
      provider,
      model: provider === "router" ? "orchestrator" : "GPT-5",
      workspaceId: "w",
      cwd: "/tmp/p",
      status: "idle",
      title: "Agent",
      updatedAt: new Date().toISOString(),
      currentModeId: provider === "router" ? "router" : "full-access",
      availableModes: [],
    } as never]);
    const ui = createUiStore();
    ui.actions.selectWorkspace("h", "w");
    ui.actions.updateTabs(tabsKey("h", "w"), () => ({ tabs: ["a1"], active: "a1", mru: ["a1"] }));
    const runtimes = { get: () => ({ compact: compactImpl }) } as never;
    return { store, ui, runtimes };
  };

  test("keeps the exact same agent and tab when compacting a router session in-place", async () => {
    const calls: string[] = [];
    const ctx = makeCtx("router", async (id) => {
      calls.push(id);
      return { mode: "in-place", agentId: id, compactedBy: "alan/gpt-oss-120b", provider: "router", model: "orchestrator" };
    });
    const cmd = resolveSlash("/compact", visibleSlash(ctx));
    expect(cmd?.name).toBe("compact");
    await cmd!.run(ctx);
    expect(calls).toEqual(["a1"]);
    expect(ctx.ui.getState().tabs[tabsKey("h", "w")]).toEqual({ tabs: ["a1"], active: "a1", mru: ["a1"] });
    expect(ctx.ui.getState().toasts.at(-1)?.text).toBe("Compacted via alan/gpt-oss-120b");
  });

  test("replaces the tab and moves the buffered summary, draft, and queue", async () => {
    const { promise, resolve } = Promise.withResolvers<CompactionResult>();
    const ctx = makeCtx("codex", () => promise);
    ctx.ui.actions.setDraft("h:a1", "draft to keep");
    ctx.ui.actions.enqueuePrompt("h:a1", "queued prompt");
    const cmd = resolveSlash("/compact", visibleSlash(ctx));
    const operation = cmd!.run(ctx);
    expect(isCompacting(ctx.store.getState(), "h:a1")).toBe(true);
    expect(ctx.ui.getState().tabs[tabsKey("h", "w")]?.active).toBe("a1");
    resolve({
      mode: "replaced", agentId: "a2", previousAgentId: "a1",
      compactedBy: "fallback", provider: "codex", model: "GPT-5", summary: "Buffered handover",
    });
    await operation;
    expect(ctx.ui.getState().tabs[tabsKey("h", "w")]).toEqual({ tabs: ["a2"], active: "a2", mru: ["a2"] });
    expect(ctx.ui.getState().drafts).toEqual({ "h:a2": "draft to keep" });
    expect(ctx.ui.getState().queuedPrompts).toEqual({ "h:a2": ["queued prompt"] });
    expect(ctx.store.getState().compactions["h:a2"]?.event).toMatchObject({ status: "completed", text: "Buffered handover" });
    expect(isCompacting(ctx.store.getState(), "h:a1")).toBe(false);
    expect(isCompacting(ctx.store.getState(), "h:a2")).toBe(false);
  });

  test("failed compaction restores input and leaves draft and queue intact", async () => {
    const { promise, reject } = Promise.withResolvers<CompactionResult>();
    const ctx = makeCtx("router", () => promise);
    ctx.ui.actions.setDraft("h:a1", "draft to keep");
    ctx.ui.actions.enqueuePrompt("h:a1", "queued prompt");
    const cmd = resolveSlash("/compact", visibleSlash(ctx));
    const operation = Promise.resolve(cmd!.run(ctx));
    ctx.store.actions.patchCompaction("h:a1", {
      event: { id: "op", agentId: "a1", status: "loading", trigger: "manual", text: "partial handover" },
    });
    reject(new Error("Compactor unavailable"));
    await expect(operation).rejects.toThrow("Compactor unavailable");
    expect(isCompacting(ctx.store.getState(), "h:a1")).toBe(false);
    expect(ctx.store.getState().compactions["h:a1"]?.event).toMatchObject({ status: "failed", text: "partial handover" });
    expect(ctx.ui.getState().drafts["h:a1"]).toBe("draft to keep");
    expect(ctx.ui.getState().queuedPrompts["h:a1"]).toEqual(["queued prompt"]);
  });
});

test("uses router subscription events for incremental summaries and cancellation", async () => {
  const store = createSessionStore();
  const runtime = new HostRuntime({ id: "h", label: "local", url: "ws://x/ws" }, store);
  const event: CompactionEvent = { id: "op", agentId: "a1", status: "loading", trigger: "auto", text: "" };
  let update!: (message: unknown) => void;
  const unsubscribe = mock(() => {});
  const release = mock(async () => {});
  const observePluginRpc = mock(() => ({
    ready: Promise.resolve({}),
    subscribe: (observer: { update: (message: unknown) => void }) => {
      update = observer.update;
      return unsubscribe;
    },
    release,
  }));
  const invokePluginRpc = mock(async () => ({ canceled: true }));
  Object.defineProperty(runtime, "client", { value: { daemon: { observePluginRpc, invokePluginRpc } } });
  const stop = runtime.watchCompaction("a1");
  const push = (patch: Partial<CompactionEvent>) => update({ type: "plugin.rpc.event", payload: { event: { ...event, ...patch } } });
  try {
    expect(observePluginRpc).toHaveBeenCalledWith("paseo-box-router", "router.compaction", { agentId: "a1" });
    push({ agentId: "other", text: "Wrong tab" });
    expect(store.getState().compactions["h:a1"]).toBeUndefined();
    push({ text: "First chunk" });
    expect(isCompacting(store.getState(), "h:a1")).toBe(true);
    expect(() => runtime.send("a1", "blocked")).toThrow("Session compaction is running");
    expect(store.getState().compactions["h:a1"]?.event?.text).toBe("First chunk");
    push({ text: "First chunk and more" });
    expect(store.getState().compactions["h:a1"]?.event?.text).toBe("First chunk and more");
    expect(await runtime.cancelCompaction("a1")).toEqual({ canceled: true });
    expect(invokePluginRpc).toHaveBeenCalledWith("paseo-box-router", "router.cancel_compaction", { agentId: "a1" });
    expect(isCompacting(store.getState(), "h:a1")).toBe(true);
    push({ status: "canceled", text: "First chunk and more" });
    expect(isCompacting(store.getState(), "h:a1")).toBe(false);
  } finally {
    stop();
  }
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(1);
});
