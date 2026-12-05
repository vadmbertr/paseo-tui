import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { DEFAULT_SETTINGS } from "../src/config/settings";
import { currentAgent } from "../src/paseo/agents";
import { currentPermissions, setPermissions } from "../src/paseo/permissions";
import { AppContext } from "../src/stores/context";
import { createSessionStore } from "../src/stores/session";
import { createSettingsStore } from "../src/stores/settings";
import { createUiStore, tabsKey } from "../src/stores/ui";
import { PermissionsModal } from "../src/ui/modals/PermissionsModal";

describe("independent permission switching", () => {
  test("switches ask <-> full-access across router and all 5 concrete harnesses without changing logical agent", async () => {
    const calls: unknown[] = [];
    const runtime = {
      setMode: async (id: string, mode: string) => { calls.push(["mode", id, mode]); },
      setOptions: async (id: string, opts: Record<string, unknown>) => { calls.push(["opts", id, opts]); },
      configureRouter: async (id: string, patch: unknown) => { calls.push(["router", id, patch]); },
    };

    // 1. router
    const router = { id: "r1", provider: "router", currentModeId: "orchestrator", sessionMetrics: [{ label: "Permissions", value: "full-access" }] } as never;
    expect(currentPermissions(router)).toBe("full-access");
    expect(currentAgent(router)?.label).toBe("Orchestrator");
    await setPermissions(runtime, router, "ask");
    expect(calls).toEqual([["router", "r1", { permissions: "ask" }]]);

    // 2. opencode
    calls.length = 0;
    const opencode = { id: "oc1", provider: "opencode", currentModeId: "orchestrator", options: { auto_accept: true } } as never;
    expect(currentPermissions(opencode)).toBe("full-access");
    expect(currentAgent(opencode)?.label).toBe("Orchestrator");
    await setPermissions(runtime, opencode, "ask");
    expect(calls).toEqual([["opts", "oc1", { auto_accept: false }]]);

    // 3. claude
    calls.length = 0;
    const claude = { id: "cl1", provider: "claude", currentModeId: "default" } as never;
    expect(currentPermissions(claude)).toBe("ask");
    expect(currentAgent(claude)?.label).toBe("Build");
    await setPermissions(runtime, claude, "full-access");
    expect(calls).toEqual([["mode", "cl1", "bypassPermissions"]]);

    // 4. codex
    calls.length = 0;
    const codex = { id: "cx1", provider: "codex", currentModeId: "full-access", options: { sandbox_mode: "danger-full-access" } } as never;
    expect(currentPermissions(codex)).toBe("full-access");
    expect(currentAgent(codex)?.label).toBe("Build");
    await setPermissions(runtime, codex, "ask");
    expect(calls).toEqual([
      ["mode", "cx1", "auto"],
      ["opts", "cx1", { plan_mode: false, sandbox_mode: "workspace-write" }],
    ]);

    // 5. antigravity
    calls.length = 0;
    const antigravity = { id: "ag1", provider: "antigravity", currentModeId: "default" } as never;
    expect(currentPermissions(antigravity)).toBe("ask");
    await setPermissions(runtime, antigravity, "full-access");
    expect(calls).toEqual([["mode", "ag1", "full-access"]]);

    // 6. vibe
    calls.length = 0;
    const vibe = { id: "vb1", provider: "vibe", currentModeId: "auto-approve", options: { auto_accept: true } } as never;
    expect(currentPermissions(vibe)).toBe("full-access");
    await setPermissions(runtime, vibe, "ask");
    expect(calls).toEqual([
      ["mode", "vb1", "accept-edits"],
      ["opts", "vb1", { auto_accept: false }],
    ]);

    // Plan refuses full-access escalation.
    const plan = { id: "pl1", provider: "router", currentModeId: "plan" } as never;
    expect(currentPermissions(plan)).toBe("ask");
    await expect(setPermissions(runtime, plan, "full-access")).rejects.toThrow(/Plan agent is read-only/);
  });

  test("PermissionsModal offers Full access vs Ask picker when no approval request is pending", async () => {
    const store = createSessionStore();
    store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
    store.actions.setActiveHost("h");
    store.actions.setWorkspaces("h", [{ id: "w", projectId: "p", title: "W", status: "idle" } as never]);
    store.actions.setAgents("h", [{
      id: "a",
      workspaceId: "w",
      status: "idle",
      cwd: "/r",
      updatedAt: new Date().toISOString(),
      provider: "router",
      model: "orchestrator",
      currentModeId: "orchestrator",
      sessionMetrics: [{ label: "Permissions", value: "full-access" }],
    } as never]);
    const ui = createUiStore();
    ui.actions.selectWorkspace("h", "w");
    ui.actions.updateTabs(tabsKey("h", "w"), () => ({ tabs: ["a"], active: "a", mru: ["a"] }));
    ui.actions.openModal({ kind: "permissions" });
    const configured: unknown[] = [];
    const runtimes = {
      get: () => ({
        configureRouter: async (id: string, patch: unknown) => { configured.push({ id, patch }); },
      }),
    } as never;
    const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
    const t = await testRender(
      <AppContext.Provider value={{ store, ui, runtimes, settings } as never}>
        <box width={80} height={20}><PermissionsModal /></box>
      </AppContext.Provider>,
      { width: 80, height: 20 },
    );
    try {
      await Bun.sleep(25);
      await t.renderOnce();
      const frame = t.captureCharFrame();
      expect(frame).toContain("Permissions · Orchestrator");
      expect(frame).toContain("Full access");
      expect(frame).toContain("Ask");
      t.mockInput.pressArrow("down"); // Full access -> Ask
      await Bun.sleep(20);
      await t.renderOnce();
      t.mockInput.pressEnter();
      await Bun.sleep(30);
      await t.renderOnce();
      expect(configured).toEqual([{ id: "a", patch: { permissions: "ask" } }]);
      expect(ui.getState().modal).toBeNull();
    } finally {
      t.renderer.destroy();
    }
  });
});
