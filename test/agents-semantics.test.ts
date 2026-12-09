import { describe, expect, test } from "bun:test";
import { availableAgents, currentAgent, switchAgent } from "../src/paseo/agents";

describe("OpenCode agent semantics across harnesses", () => {
  test("router maps legacy and v2 modes to Orchestrator, Build, and Plan", () => {
    const legacy = {
      id: "r1",
      provider: "router",
      currentModeId: "router",
      availableModes: [{ id: "router", label: "Router" }, { id: "plan", label: "Plan" }],
    } as never;
    expect(availableAgents(legacy).map((a) => a.label)).toEqual(["Orchestrator", "Plan"]);
    expect(currentAgent(legacy)).toMatchObject({ id: "router", label: "Orchestrator" });

    const modern = {
      id: "r2",
      provider: "router",
      currentModeId: "build",
      availableModes: [
        { id: "orchestrator", label: "Orchestrator" },
        { id: "build", label: "Build" },
        { id: "plan", label: "Plan" },
      ],
    } as never;
    expect(availableAgents(modern).map((a) => a.id)).toEqual(["orchestrator", "build", "plan"]);
    expect(currentAgent(modern)).toMatchObject({ id: "build", label: "Build" });
  });

  test("direct harnesses expose Build and Plan instead of raw permission modes, preserving permissions on switch", async () => {
    const claude = {
      id: "c1",
      provider: "claude",
      currentModeId: "bypassPermissions",
      availableModes: [{ id: "default", label: "Default" }, { id: "bypassPermissions", label: "Bypass" }, { id: "plan", label: "Plan" }],
    } as never;
    expect(availableAgents(claude).map((a) => a.id)).toEqual(["build", "plan"]);
    expect(currentAgent(claude)?.label).toBe("Build");

    const calls: unknown[] = [];
    const rt = {
      setMode: async (id: string, m: string) => { calls.push(["mode", id, m]); },
      setOptions: async (id: string, o: Record<string, unknown>) => { calls.push(["opts", id, o]); },
    };
    await switchAgent(rt, claude, "plan");
    expect(calls).toEqual([["mode", "c1", "plan"]]);

    calls.length = 0;
    const codexFull = {
      id: "cx1",
      provider: "codex",
      currentModeId: "full-access",
      options: { sandbox_mode: "danger-full-access", plan_mode: true },
    } as never;
    expect(currentAgent(codexFull)?.label).toBe("Plan");
    await switchAgent(rt, codexFull, "build");
    expect(calls).toEqual([
      ["mode", "cx1", "full-access"],
      ["opts", "cx1", { plan_mode: false, sandbox_mode: "danger-full-access" }],
    ]);

    calls.length = 0;
    const vibe = {
      id: "v1",
      provider: "vibe",
      currentModeId: "auto-approve",
      options: { auto_accept: true },
    } as never;
    expect(currentAgent(vibe)?.label).toBe("Build");
    await switchAgent(rt, vibe, "plan");
    expect(calls).toEqual([
      ["mode", "v1", "ask"],
      ["opts", "v1", { auto_accept: false }],
    ]);
  });
});
