import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { AppContext } from "../src/stores/context";
import { createSessionStore } from "../src/stores/session";
import { createSettingsStore } from "../src/stores/settings";
import { DEFAULT_SETTINGS } from "../src/config/settings";
import { createUiStore } from "../src/stores/ui";
import { ModelModal, ThinkingModal, listAllModels, modelKey, modelLabel, normalizeModels } from "../src/ui/modals/simple";

describe("the model list the pickers show", () => {
  test("keeps the upstream provider next to the label, from metadata or the id", () => {
    // The daemon's listModels payload: one entry per upstream model, each carrying
    // metadata.providerId (opencode passes many providers through one socket).
    const list = normalizeModels({
      provider: "opencode",
      models: [
        { id: "mistral/zai-glm-5-3", label: "GLM-5.3", metadata: { providerId: "mistral" } },
        { id: "zai-coding-plan/glm-5.3", label: "GLM-5.3", metadata: { providerId: "zai-coding-plan" } },
        { id: "openai/gpt-6-sol", label: "GPT-6 Sol", metadata: { providerId: "openai" } },
      ],
    });
    expect(list.map((m) => modelLabel(m))).toEqual([
      "mistral/GLM-5.3",
      "zai-coding-plan/GLM-5.3", // same pretty name, different upstream
      "openai/GPT-6 Sol",
    ]);
    // The id the picker sends back is unchanged.
    expect(list[0]!.id).toBe("mistral/zai-glm-5-3");
  });

  test("falls back to the id prefix, and stays quiet without one", () => {
    expect(modelLabel(normalizeModels([{ id: "openai/gpt-5", label: "GPT-5" }])[0]!)).toBe("openai/GPT-5");
    expect(modelLabel(normalizeModels([{ id: "gpt-5", label: "GPT-5" }])[0]!)).toBe("GPT-5"); // e.g. claude's own list
    expect(normalizeModels([])).toEqual([]);
    expect(normalizeModels({ models: "nope" })).toEqual([]); // tolerate odd payloads
  });

  test("keeps each model's thinking levels", () => {
    const [m] = normalizeModels([{ id: "mistral/glm", label: "GLM", thinkingOptions: [{ id: "low", label: "low" }, { id: "high", label: "high" }] }]);
    expect(m!.thinkingOptions).toEqual([
      { id: "low", label: "low" },
      { id: "high", label: "high" },
    ]);
    expect(normalizeModels([{ id: "x", label: "X", thinkingOptions: [{ label: "no id" }, null] }])[0]!.thinkingOptions).toEqual([]); // junk rows drop out
    expect(normalizeModels([{ id: "y", label: "Y" }])[0]!.thinkingOptions).toBeUndefined(); // absent stays absent
  });

  test("the thinking picker lists the current model's levels and writes back", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      const store = createSessionStore();
      store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
      store.actions.setActiveHost("h");
      store.actions.setWorkspaces("h", [{ id: "w", projectId: "p", title: "W", status: "idle" } as never]);
      store.actions.setAgents("h", [{ id: "a", status: "idle", cwd: "/r", workspaceId: "w", updatedAt: new Date().toISOString(), provider: "opencode", model: "mistral/zai-glm-5-3", thinkingOptionId: "high", title: "A" } as never]);
      const ui = createUiStore();
      ui.actions.selectWorkspace("h", "w");
      ui.actions.updateTabs("h:w", (s) => ({ ...s, tabs: ["a"], active: "a" }));
      const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
      const writes: [string, string | null][] = [];
      const runtimes = {
        get: () => ({
          listModels: async () => [
            { id: "mistral/zai-glm-5-3", label: "GLM-5.3", metadata: { providerId: "mistral" }, thinkingOptions: [{ id: "low", label: "low" }, { id: "high", label: "high" }, { id: "max", label: "max" }] },
          ],
          setThinking: async (agentId: string, optionId: string | null) => { writes.push([agentId, optionId]); return null; },
        }),
      } as never;
      const t = await testRender(
        <AppContext.Provider value={{ store, ui, runtimes, settings } as never}>
          <box width={80} height={24}><ThinkingModal /></box>
        </AppContext.Provider>,
        { width: 80, height: 24 },
      );
      try {
        await Bun.sleep(40);
        await t.renderOnce();
        const frame = t.captureCharFrame();
        expect(frame).toContain("mistral/GLM-5.3"); // which model's levels these are
        expect(frame).toContain("Model default");
        expect(frame).toContain("high"); // the current level with its marker
        // The cursor starts on "high" (the agent's current level).
        t.mockInput.pressArrow("up"); // low
        await Bun.sleep(20);
        await t.renderOnce();
        t.mockInput.pressArrow("up"); // Model default
        await Bun.sleep(20);
        await t.renderOnce();
        t.mockInput.pressEnter();
        await Bun.sleep(30);
        await t.renderOnce();
        expect(writes).toEqual([["a", null]]); // the default row resets, not "high"
        expect(ui.getState().modal).toBeNull();
        expect(ui.getState().toasts.at(-1)?.text).toBe("Thinking: Model default");
      } finally {
        t.renderer.destroy();
      }
    } finally {
      console.error = origError;
    }
  });

  test("the change-model picker shows the provider next to every model", async () => {
    const store = createSessionStore();
    store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
    store.actions.setActiveHost("h");
    store.actions.setWorkspaces("h", [{ id: "w", projectId: "p", title: "W", status: "idle" } as never]);
    store.actions.setAgents("h", [{ id: "a", status: "idle", cwd: "/r", workspaceId: "w", updatedAt: new Date().toISOString(), provider: "opencode", model: "mistral/zai-glm-5-3", title: "A" } as never]);
    const ui = createUiStore();
    ui.actions.selectWorkspace("h", "w");
    ui.actions.updateTabs("h:w", (s) => ({ ...s, tabs: ["a"], active: "a" }));
    const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
    const runtimes = {
      get: () => ({
        listModels: async () => [
          { id: "mistral/zai-glm-5-3", label: "GLM-5.3", metadata: { providerId: "mistral" } },
          { id: "zai-coding-plan/glm-5.3", label: "GLM-5.3", metadata: { providerId: "zai-coding-plan" } },
        ],
        setModel: async () => {},
      }),
    } as never;
    const t = await testRender(
      <AppContext.Provider value={{ store, ui, runtimes, settings } as never}>
        <box width={80} height={24}><ModelModal /></box>
      </AppContext.Provider>,
      { width: 80, height: 24 },
    );
    try {
      await Bun.sleep(40);
      await t.renderOnce();
      const frame = t.captureCharFrame();
      expect(frame).toContain("mistral/GLM-5.3");
      expect(frame).toContain("zai-coding-plan/GLM-5.3");
      expect(frame).toContain("current"); // the active one is still marked
    } finally {
      t.renderer.destroy();
    }
  });
});

describe("the change-model picker across providers", () => {
  // A host with two providers that can list, one that is disabled, one not ready, one that
  // answers with an error instead of models, and one that fails: listModels does both.
  const snapshot = {
    entries: [
      { provider: "codex", enabled: true, status: "ready", label: "Codex", modes: [{ id: "auto", label: "Auto" }, { id: "plan", label: "Plan" }] },
      { provider: "claude", enabled: false, status: "unavailable", label: "Claude", modes: [] },
      { provider: "opencode", enabled: true, status: "ready", label: "OpenCode", modes: [{ id: "build", label: "Build" }, { id: "plan", label: "Plan" }] },
      { provider: "vibe", enabled: true, status: "error", label: "Mistral Vibe", modes: [] },
      { provider: "antigravity", enabled: true, status: "ready", label: "Antigravity", modes: [{ id: "auto", label: "Auto" }] },
      { provider: "pi", enabled: true, status: "ready", label: "Pi", modes: [] },
    ],
  };
  const lists: Record<string, unknown> = {
    opencode: { provider: "opencode", models: [
      { provider: "opencode", id: "mistral/zai-glm-5-3", label: "GLM-5.3", metadata: { providerId: "mistral" } },
      { provider: "opencode", id: "openai/gpt-6-sol", label: "GPT-6 Sol", metadata: { providerId: "openai" } },
    ] },
    codex: { provider: "codex", models: [{ provider: "codex", id: "gpt-6.2-sol", label: "GPT-6.2-Sol", description: "Fast, go-to model for coding and everyday work." }] },
    antigravity: { provider: "antigravity", error: "Provider antigravity is not available" },
  };
  const runtime = (asked?: string[]) => ({
    providers: async () => snapshot,
    listModels: async (p: string) => {
      asked?.push(p);
      if (!(p in lists)) throw new Error(`${p} is down`);
      return lists[p];
    },
  });

  test("lists the agent's own provider first, then the others that can list", async () => {
    const asked: string[] = [];
    const list = await listAllModels(runtime(asked), "opencode");
    expect(list.map((p) => [p.provider, p.modes.map((m) => m.id)])).toEqual([
      ["opencode", ["build", "plan"]], // its models switch in place, so they come first
      ["codex", ["auto", "plan"]],
    ]);
    expect(list.flatMap((p) => p.models.map((m) => [m.agentProvider, m.id]))).toEqual([
      ["opencode", "mistral/zai-glm-5-3"],
      ["opencode", "openai/gpt-6-sol"],
      ["codex", "gpt-6.2-sol"],
    ]);
    // Disabled and not-ready providers are never asked; the two that answered nothing or failed are dropped.
    expect(asked.slice().sort()).toEqual(["antigravity", "codex", "opencode", "pi"]);
  });

  test("still lists the agent's own provider without a snapshot, and fails when that one fails", async () => {
    const own = [{ id: "mistral/zai-glm-5-3", label: "GLM-5.3" }];
    expect(await listAllModels({ listModels: async () => own, providers: async () => { throw new Error("no snapshot"); } }, "opencode")).toEqual([
      { provider: "opencode", modes: [], models: [{ id: "mistral/zai-glm-5-3", label: "GLM-5.3", provider: "mistral", agentProvider: "opencode" }] },
    ]);
    await expect(listAllModels({ listModels: async () => { throw new Error("boom"); }, providers: async () => snapshot }, "opencode")).rejects.toThrow("boom");
  });

  test("a list that spans providers names the provider on every row", () => {
    const oc = { id: "openai/gpt-6-sol", label: "GPT-6 Sol", provider: "openai", agentProvider: "opencode" };
    const cx = { id: "gpt-6.2-sol", label: "GPT-6.2-Sol", agentProvider: "codex" };
    expect(modelLabel(oc)).toBe("openai/GPT-6 Sol"); // one provider: as before
    expect(modelLabel(cx)).toBe("GPT-6.2-Sol");
    expect(modelLabel(oc, true)).toBe("opencode/openai/GPT-6 Sol");
    expect(modelLabel(cx, true)).toBe("codex/GPT-6.2-Sol");
    expect(modelKey(oc)).toBe("opencode/openai/gpt-6-sol"); // the "provider/model" agents.create takes
    expect(modelKey({ id: "gpt-6.2-sol" })).toBe("gpt-6.2-sol"); // untagged lists keep their ids
  });

  const setup = (calls: unknown[]) => {
    const store = createSessionStore();
    store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
    store.actions.setActiveHost("h");
    store.actions.setWorkspaces("h", [{ id: "w", projectId: "p", title: "W", status: "idle" } as never]);
    store.actions.setAgents("h", [{ id: "a", status: "idle", cwd: "/r", workspaceId: "w", updatedAt: new Date().toISOString(), provider: "opencode", model: "mistral/zai-glm-5-3", currentModeId: "plan", title: "A" } as never]);
    const ui = createUiStore();
    ui.actions.selectWorkspace("h", "w");
    ui.actions.updateTabs("h:w", (s) => ({ ...s, tabs: ["a"], active: "a", mru: ["a"] }));
    const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
    const runtimes = {
      get: () => ({
        ...runtime(),
        setModel: async (...args: unknown[]) => { calls.push(["setModel", ...args]); },
        fork: async (...args: unknown[]) => { calls.push(["fork", ...args]); return "n1"; },
      }),
    } as never;
    return { store, ui, settings, runtimes };
  };
  const render = (s: ReturnType<typeof setup>) =>
    testRender(
      <AppContext.Provider value={s as never}>
        <box width={80} height={24}><ModelModal /></box>
      </AppContext.Provider>,
      { width: 80, height: 24 },
    );

  test("shows every provider's models, its own first, one line each", async () => {
    const t = await render(setup([]));
    try {
      await Bun.sleep(40);
      await t.renderOnce();
      const frame = t.captureCharFrame();
      expect(frame).toContain("opencode/mistral/GLM-5.3"); // the upstream label as before, with the provider in front
      expect(frame.indexOf("opencode/mistral/GLM-5.3")).toBeLessThan(frame.indexOf("codex/GPT-6.2-Sol"));
      expect(frame).toContain("opencode/openai/GPT-6 Sol");
      expect(frame).toContain("current"); // the active one is still marked
      expect(frame.match(/codex\/GPT-6\.2-Sol\s+switch/g)?.length).toBe(1); // what picking another provider's model does
      expect(frame).not.toContain("go-to"); // descriptions give way to one line per model
      // The search reaches the other providers too.
      await t.mockInput.typeText("codex");
      await Bun.sleep(20);
      await t.renderOnce();
      const narrowed = t.captureCharFrame();
      expect(narrowed).toContain("codex/GPT-6.2-Sol");
      expect(narrowed).not.toContain("opencode/");
    } finally {
      t.renderer.destroy();
    }
  });

  test("a model of the agent's own provider still switches in place", async () => {
    const calls: unknown[][] = [];
    const s = setup(calls);
    const t = await render(s);
    try {
      await Bun.sleep(40);
      await t.renderOnce();
      t.mockInput.pressArrow("down"); // opencode/openai/GPT-6 Sol, right after the current one
      await Bun.sleep(20);
      await t.renderOnce();
      t.mockInput.pressEnter();
      await Bun.sleep(30);
      await t.renderOnce();
      expect(calls).toEqual([["setModel", "a", "openai/gpt-6-sol"]]);
      expect(s.ui.getState().tabs["h:w"]!.tabs).toEqual(["a"]);
      expect(s.ui.getState().toasts.at(-1)?.text).toBe("Model: opencode/openai/GPT-6 Sol");
    } finally {
      t.renderer.destroy();
    }
  });

  test("another provider's model switches in place without opening a second tab", async () => {
    const calls: unknown[][] = [];
    const s = setup(calls);
    const t = await render(s);
    try {
      await Bun.sleep(40);
      await t.renderOnce();
      await t.mockInput.typeText("codex"); // narrows to the codex row
      await Bun.sleep(20);
      await t.renderOnce();
      t.mockInput.pressEnter();
      await Bun.sleep(30);
      await t.renderOnce();
      // Falls back to fork when runtime.compact is absent, replacing the tab slot in-place.
      expect(calls).toEqual([["fork", "a", { provider: "codex", model: "gpt-6.2-sol", modes: [{ id: "auto" }, { id: "plan" }] }]]);
      expect(s.ui.getState().tabs["h:w"]).toEqual({ tabs: ["n1"], active: "n1", mru: ["n1"] });
      expect(s.ui.getState().pickerOpen).toBe(false);
      expect(s.ui.getState().modal).toBeNull();
      expect(s.ui.getState().toasts.at(-1)?.text).toBe("Switched to codex/GPT-6.2-Sol (fork)");
    } finally {
      t.renderer.destroy();
    }
  });
});

