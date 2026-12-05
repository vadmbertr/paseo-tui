import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { AppContext } from "../src/stores/context";
import { createSessionStore } from "../src/stores/session";
import { createSettingsStore } from "../src/stores/settings";
import { DEFAULT_SETTINGS } from "../src/config/settings";
import { createUiStore } from "../src/stores/ui";
import { NewAgentModal } from "../src/ui/modals/NewAgentModal";
import { makeCtx } from "./slash-commands.test";
import { emptyTimeline } from "../src/paseo/timeline";
import { visibleSlash } from "../src/ui/agent/slash";

const ORCHESTRATOR_PROMPT = "Coordinate through Paseo.";

/** Native mode ids each harness reports, paired with the Orchestrator mode the dialog must preselect. */
const HARNESS_ORCHESTRATOR = [
  ["codex", "full-access", "gpt-6.2-sol", "high"],
  ["opencode", "orchestrator", "zai-coding-plan/glm-5.3", "high"],
  ["claude", "bypassPermissions", "claude-sonnet-5-5", "high"],
  ["antigravity", "auto-approve", "gemini-4-pro", "high"],
  ["vibe", "yolo", "vibe/fast", "medium"],
] as const;

function newAgentHarness(harness: string) {
  const store = createSessionStore();
  store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
  store.actions.setActiveHost("h");
  const ui = createUiStore();
  ui.actions.openModal({ kind: "newAgent", target: { hostId: "h", workspaceId: "w", cwd: "/tmp/w", label: "w" } });
  const created: unknown[] = [];
  const [provider, modeId, model, thinking] = HARNESS_ORCHESTRATOR.find(([h]) => h === harness)!;
  const runtimes = {
    get: () => ({
      providers: async () => ({ entries: [{ provider, label: provider, enabled: true, status: "ready", modes: [{ id: modeId, label: modeId }] }] }),
      listModels: async () => ({ models: [{ id: model, label: model, thinkingOptions: [{ id: thinking, label: thinking }] }] }),
      createAgent: async (opts: unknown) => { created.push(opts); return { id: "a-new" }; },
    }),
  } as never;
  const settings = createSettingsStore({
    ...DEFAULT_SETTINGS,
    agentDefaults: {
      orchestratorPrompt: ORCHESTRATOR_PROMPT,
      orchestratorModes: {
        [provider]: { modeId, model, thinkingOptionId: thinking, options: { approval: "never" } },
      },
    },
  }, [], { persist: false });
  return { ui, store, runtimes, settings, created };
}

async function mountModal(parts: ReturnType<typeof newAgentHarness>) {
  const origError = console.error;
  console.error = () => {};
  const t = await testRender(
    <AppContext.Provider value={parts as never}>
      <box width={90} height={24}><NewAgentModal target={{ hostId: "h", workspaceId: "w", cwd: "/tmp/w", label: "w" }} /></box>
    </AppContext.Provider>,
    { width: 90, height: 24 },
  );
  const settle = async (steps = 4) => { for (let i = 0; i < steps; i++) { await Bun.sleep(25); await t.renderOnce(); } };
  return { t, settle, done: () => { t.renderer.destroy(); console.error = origError; } };
}

describe("orchestrator create defaults for every harness", () => {
  test.each(HARNESS_ORCHESTRATOR.map(([harness]) => harness))(
    "picking %s directly preselects its full-access Orchestrator mode, model and reasoning",
    async (harness) => {
      const parts = newAgentHarness(harness);
      const { t, settle, done } = await mountModal(parts);
      try {
        await settle();
        expect(t.captureCharFrame()).toContain("Orchestrator");
        t.mockInput.pressEnter(); // launch from the prompt field with everything preselected
        await settle();
        const [provider, modeId, model, thinking] = HARNESS_ORCHESTRATOR.find(([h]) => h === harness)!;
        expect(parts.created).toEqual([{
          workspaceId: "w",
          cwd: "/tmp/w",
          config: {
            provider: `${provider}/${model}`,
            modeId,
            thinkingOptionId: thinking,
            options: { approval: "never" },
            systemPrompt: ORCHESTRATOR_PROMPT,
          },
        }]);
        expect(parts.ui.getState().modal).toBeNull();
        expect(parts.ui.getState().tabs["h:w"]?.tabs).toEqual(["a-new"]);
      } finally {
        done();
      }
    },
  );

  test("a harness without an Orchestrator entry falls back to its native default mode", async () => {
    const store = createSessionStore();
    store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
    store.actions.setActiveHost("h");
    const ui = createUiStore();
    ui.actions.openModal({ kind: "newAgent", target: { hostId: "h", workspaceId: "w", cwd: "/tmp/w", label: "w" } });
    const created: unknown[] = [];
    const runtimes = {
      get: () => ({
        providers: async () => ({ entries: [{ provider: "codex", label: "Codex", enabled: true, status: "ready", modes: [{ id: "auto", label: "Default Permissions" }] }] }),
        listModels: async () => ({ models: [{ id: "gpt-6.2-sol", label: "GPT-6.2 Sol" }] }),
        createAgent: async (opts: unknown) => { created.push(opts); return { id: "a-new" }; },
      }),
    } as never;
    const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
    const { t, settle, done } = await mountModal({ ui, store, runtimes, settings, created } as never);
    try {
      await settle();
      expect(t.captureCharFrame()).not.toContain("Orchestrator");
      t.mockInput.pressEnter();
      await settle();
      expect(created).toEqual([{
        workspaceId: "w",
        cwd: "/tmp/w",
        config: { provider: "codex/gpt-6.2-sol", modeId: "auto" },
      }]);
    } finally {
      done();
    }
  });
});

describe("capability-gated rewind", () => {
  test("/undo rewinds files only when files-only is the best supported mode", async () => {
    const ctx = makeCtx({
      agent: { capabilities: { supportsRewindFiles: true, supportsRewindConversation: false, supportsRewindBoth: false } },
      timeline: [
        { item: { type: "user_message", text: "first", messageId: "m1" } },
        { item: { type: "assistant_message", text: "hi" } },
        { item: { type: "user_message", text: "second", clientMessageId: "m2" } },
      ],
    });
    expect(visibleSlash(ctx).map((c) => c.name)).toContain("undo");
    await visibleSlash(ctx).find((c) => c.name === "undo")!.run(ctx);
    expect(ctx.rewinds).toEqual([{ messageId: "m2", mode: "files" }]);
  });
});
