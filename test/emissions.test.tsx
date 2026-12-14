// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { AppRoot, createAppState } from "../src/app-root";
import { resolveCommands } from "../src/keyboard/commands";
import { runCommand } from "../src/keyboard/dispatch";
import { collectSessionTreeIds, type HostRuntime } from "../src/paseo/host-runtime";
import { tabsKey } from "../src/stores/ui";
import { formatEmissionsReport, parseEmissionsReport } from "../src/ui/modals/emissions-report";
import fixture from "./fixtures/emissions.json";

test("formats 4 windows (24h, 7d, 30d, last year) with CO2e, energy, and water while omitting minerals", () => {
  const table = formatEmissionsReport(parseEmissionsReport(fixture.populated), 100);
  const cells = (...values: string[]) => values.map((value) => value.padStart(15)).join("");
  expect(table).toMatchObject({
    title: fixture.populated.label,
    generated: "Generated 2026-11-27 14:32:07 UTC · gCO2e · kWh · L",
    header: "Model".padEnd(40) + cells("last 24 hours", "last 7 days", "last 30 days", "last year"),
    linesPerRow: 3,
    empty: false,
    fits: true,
    coverage: "Turns (est./obs.)".padEnd(40) + cells("1/2", "3/4", "4/6", "12/15"),
    total: {
      co2e: "Total".padEnd(40) + cells("1.2–1.4 g", "3–3.4 g", "4.2–4.8 g", "13.2–15.2 g"),
      details: [
        "  energy".padEnd(40) + cells("12–14 mWh", "34–38 mWh", "46–52 mWh", "140–160 mWh"),
        "  water".padEnd(40) + cells("3.2–3.8 mL", "8.4–9.6 mL", "12–13 mL", "36–42 mL"),
      ],
    },
  });
  expect(table.rows[0]).toEqual({
    co2e: "zeta/large".padEnd(40) + cells("1.2–1.4 g", "2.4–2.8 g", "3.6–4.2 g", "12–14 g"),
    dim: "  energy".padEnd(40) + cells("12–14 mWh", "24–28 mWh", "36–42 mWh", "120–140 mWh"),
    details: [
      "  energy".padEnd(40) + cells("12–14 mWh", "24–28 mWh", "36–42 mWh", "120–140 mWh"),
      "  water".padEnd(40) + cells("3.2–3.8 mL", "6.4–7.6 mL", "9.6–11 mL", "32–38 mL"),
    ],
  });
  expect(JSON.stringify(table)).not.toContain("minerals");
  expect(JSON.stringify(table)).not.toContain("Sb");
  expect(table.rows[1]?.co2e).toStartWith("alpha/超-long-");
  expect(table.rows[1]?.co2e).toEndWith("…" + cells("0", "0.6 g", "0.6 g", "1.2 g"));
  for (const line of [table.header, table.coverage, ...table.rows.flatMap((r) => [r.co2e, ...r.details])]) {
    expect(Bun.stringWidth(line)).toBe(100);
  }
});

test("scales energy and water units across orders of magnitude", () => {
  const report = parseEmissionsReport(JSON.stringify(fixture.populated));
  report.total.day.energyKWh = { min: 0.0000002, max: 0.0000008 };
  report.total.week.energyKWh = { min: 0.0419, max: 0.0442 };
  report.total.month.energyKWh = { min: 0.42, max: 0.42 };
  report.total.year!.energyKWh = { min: 1.8, max: 2.1 };
  report.total.day.waterLiters = { min: 0.0002, max: 0.0005 };
  report.total.week.waterLiters = { min: 0.25, max: 0.3 };
  report.total.month.waterLiters = { min: 1.5, max: 1.5 };
  report.total.year!.waterLiters = { min: 12, max: 15 };
  const { total } = formatEmissionsReport(report, 100);
  expect(total.details[0]!.replace(/^  energy\s+/, "").split(/ {2,}/)).toEqual(["<1 mWh", "42–44 Wh", "0.42 kWh", "1.8–2.1 kWh"]);
  expect(total.details[1]!.replace(/^  water\s+/, "").split(/ {2,}/)).toEqual(["<1 mL", "250–300 mL", "1.5 L", "12–15 L"]);
  expect(total.details).toHaveLength(2);
});

test("says so once backfilled requests are counted", () => {
  const cells = (...values: string[]) => values.map((value) => value.padStart(15)).join("");
  const report = parseEmissionsReport(JSON.stringify(fixture.populated));
  expect(formatEmissionsReport(report, 100).coverage).toBe("Turns (est./obs.)".padEnd(40) + cells("1/2", "3/4", "4/6", "12/15"));
  report.total.month.requests = 5;
  expect(formatEmissionsReport(report, 100).coverage).toBe("Turns+requests (est./obs.)".padEnd(40) + cells("1/2", "3/4", "4/6", "12/15"));
  report.total.month.requests = -1;
  expect(() => parseEmissionsReport(JSON.stringify(report))).toThrow("Invalid emissions report");
});

test("formats zero records and rejects invalid reports", () => {
  const table = formatEmissionsReport(parseEmissionsReport(fixture.empty), 100);
  expect(table.empty).toBe(true);
  expect(table.emptyLabel).toBe("No estimates in the last year.");
  expect(table.rows).toEqual([]);
  expect(table.total.co2e).toBe("Total".padEnd(40) + "0".padStart(15).repeat(4));
  expect(table.total.details[0]).toBe("  energy".padEnd(40) + "0".padStart(15).repeat(4));
  expect(table.total.details[1]).toBe("  water".padEnd(40) + "0".padStart(15).repeat(4));
  expect(table.total.details).toHaveLength(2);
  expect(table.coverage).toBe("Turns (est./obs.)".padEnd(40) + "0/0".padStart(15).repeat(4));
  expect(() => parseEmissionsReport('{"byModel":[]}')).toThrow("Invalid emissions report");
  expect(() => parseEmissionsReport({ ...fixture.empty, total: {} })).toThrow("Invalid emissions report");
});

test("collectSessionTreeIds resolves router backing agents, subagents, grandchildren, and runtime sessionIds", () => {
  const agents = [
    {
      id: "front-1",
      provider: "router",
      runtimeInfo: {
        sessionId: `plugin:${JSON.stringify({
          version: 1,
          data: {
            backingHistory: ["deleted-backing-0", "backing-1"],
            childAgentIds: [],
            turnLedger: ["x".repeat(500)],
          },
        })}`,
      },
      labels: {},
    },
    {
      id: "backing-1",
      provider: "opencode",
      runtimeInfo: { sessionId: "ses_backing_1" },
      labels: {
        "paseo.parent-agent-id": "front-1",
        "paseo.router-front-agent-id": "front-1",
        "paseo.router-role": "orchestrator",
      },
    },
    {
      id: "sub-explorer",
      provider: "opencode",
      runtimeInfo: { sessionId: "ses_explorer" },
      labels: {
        "paseo.parent-agent-id": "backing-1",
        "paseo.router-front-agent-id": "front-1",
        "paseo.router-role": "explorer",
      },
    },
    {
      id: "grandchild",
      provider: "vibe",
      labels: { "paseo.parent-agent-id": "sub-explorer" },
    },
    { id: "other-session", provider: "codex", labels: {} },
  ] as any[];

  const res = collectSessionTreeIds(agents, "front-1");
  expect(res.subagentCount).toBe(2); // sub-explorer + grandchild (backing-1 wrapper excluded from count)
  expect(res.sessionIds.sort()).toEqual([
    "backing-1",
    "deleted-backing-0",
    "front-1",
    "grandchild",
    "ses_backing_1",
    "ses_explorer",
    "sub-explorer",
  ]);
});

test("EmissionsModal centers wrt left pane, toggles ? Orders of magnitude, and Sidebar shows 1/3-height Session footprint", async () => {
  expect(resolveCommands({}).find((c) => c.id === "emissions.open")?.keys).toEqual([]);
  expect(resolveCommands({ "emissions.open": ["alt+e"] }).find((c) => c.id === "emissions.open")?.keys).toEqual(["alt+e"]);

  let rpcImpl: () => Promise<unknown> = async () => ({
    ...fixture.populated,
    byModel: [
      ...fixture.populated.byModel,
      ...Array.from({ length: 6 }, (_, i) => ({ ...fixture.populated.byModel[0]!, modelID: `extra-${i}` })),
    ],
  });

  const state = createAppState({
    hostsFile: { defaultHostId: "local", hosts: [{ id: "local", label: "local", url: "ws://127.0.0.1:6767/ws" }] },
  });
  state.store.actions.addHost({ id: "local", label: "local", url: "ws://127.0.0.1:6767/ws" });
  state.store.actions.setActiveHost("local");
  state.store.actions.setProjects("local", [{ projectId: "p1", projectDisplayName: "Proj" } as any]);
  state.store.actions.setWorkspaces("local", [{
    id: "w1", projectId: "p1", projectDisplayName: "Proj", name: "w1", title: "w1", status: "done",
    workspaceKind: "local_checkout", createdAt: "2026-01-01T00:00:00Z", activityAt: null,
    statusEnteredAt: null, pinnedAt: null, archivingAt: null,
  } as any]);
  state.store.actions.setAgents("local", [{
    id: "ag-1", workspaceId: "w1", title: "Auth refactor", provider: "router", model: "orchestrator",
    status: "idle", updatedAt: "2026-11-27T14:00:00.000Z", archivedAt: null,
  } as any]);
  state.ui.actions.selectWorkspace("local", "w1");
  state.ui.actions.updateTabs(tabsKey("local", "w1"), (s) => ({ ...s, tabs: ["ag-1"], active: "ag-1", mru: ["ag-1"] }));

  const fakeRuntime = {
    emissionsReport: () => rpcImpl(),
    openTimeline: () => () => {},
    loadOlder: async () => {},
    sessionFootprint: async () => ({
      subagentCount: 2,
      footprint: {
        estimatedTurns: 5,
        unsupportedTurns: 1,
        observedTurns: 6,
        requests: 0,
        co2eGrams: { min: 2.1, max: 2.7 },
        energyKWh: { min: 0.000025, max: 0.000031 },
        waterLiters: { min: 0.0065, max: 0.0082 },
        adpeGramsSb: { min: 0.000008, max: 0.00001 },
      },
    }),
  } as unknown as HostRuntime;
  state.runtimes.get = (id: string) => (id === "local" ? fakeRuntime : undefined);

  const previous = process.env.PC_EMISSIONS_REPORT;
  delete process.env.PC_EMISSIONS_REPORT;

  // At 150x30, Sidebar (38 cols + 1 divider = 39 cols) docks on the right, so left pane is cols 0..111.
  const t = await testRender(<AppRoot state={state} />, { width: 150, height: 30 });
  const waitFor = async (text: string) => {
    for (let i = 0; i < 50; i++) {
      await t.renderOnce();
      if (t.captureCharFrame().includes(text)) break;
      await act(async () => { await Bun.sleep(20); });
    }
    expect(t.captureCharFrame()).toContain(text);
  };
  try {
    await waitFor("Session footprint");
    await waitFor("2.1–2.7 g");
    const sidebarFrame = t.captureCharFrame();
    expect(sidebarFrame).toContain("Auth refactor");
    expect(sidebarFrame).not.toContain("Auth refactor +2");
    expect(sidebarFrame).not.toContain("+2 subagents");
    expect(sidebarFrame).toContain("2.1–2.7 g");
    expect(sidebarFrame).toContain("25–31 mWh");
    expect(sidebarFrame).toContain("6.5–8.2 mL");
    expect(sidebarFrame).not.toContain("Turns");
    expect(sidebarFrame).not.toContain("5/6");

    // Verify Session footprint box starts at ~2/3 of the sidebar height (row ~20 of 30).
    const linesBefore = sidebarFrame.split("\n");
    const fpTopRow = linesBefore.findIndex((l) => l.includes("Session footprint"));
    expect(fpTopRow).toBeGreaterThanOrEqual(18);
    expect(fpTopRow).toBeLessThanOrEqual(21);

    runCommand("emissions.open");
    expect(state.ui.getState().modal).toEqual({ kind: "emissions" });
    await waitFor("zeta/large");

    const initialModal = t.captureCharFrame();
    expect(initialModal).toContain("last year");
    expect(initialModal).not.toContain("minerals");
    expect(initialModal).not.toContain("µg Sb");
    expect(initialModal).not.toContain("Turns");
    // Orders of magnitude are hidden by default to save space!
    expect(initialModal).not.toContain("dishwasher");
    expect(initialModal).toContain("? orders of magnitude");

    // Verify horizontal centering wrt the LEFT pane (cols 0..111), NOT full 150 cols:
    const topBorderLine = initialModal.split("\n").find((l) => l.includes("╭─ Estimated LLM footprint"))!;
    const leftMargin = topBorderLine.indexOf("╭");
    const modalEnd = topBorderLine.indexOf("╮") + 1;
    const rightMarginToSidebar = 111 - modalEnd;
    expect(Math.abs(leftMargin - rightMarginToSidebar)).toBeLessThanOrEqual(1);
    expect(modalEnd - leftMargin).toBeGreaterThanOrEqual(95); // ~90% of 111-col left pane

    // Pressing `?` reveals Orders of magnitude (without `Ref:`) and expands pane height!
    await act(async () => { t.mockInput.pressKey("?"); });
    await t.renderOnce();
    const withScales = t.captureCharFrame();
    expect(withScales).toContain("Orders of magnitude");
    expect(withScales).toContain("dishwasher eco cycle ~0.9 kWh · ~10 L water");
    expect(withScales).toContain("washing machine cycle ~0.8 kWh · ~50 L water");
    expect(withScales).toContain("toilet flush ~6 L · 5-min shower ~60 L water");
    expect(withScales).toContain("gasoline car 100 km ~24 kg CO2");
    expect(withScales).toContain("Paris–NY one-way economy ~400 kg CO2e/person");
    expect(withScales).not.toContain("Ref:");

    // Pressing `?` again hides Orders of magnitude cleanly.
    await act(async () => { t.mockInput.pressKey("?"); });
    await t.renderOnce();
    expect(t.captureCharFrame()).not.toContain("dishwasher");

    // Scroll down to reach bottom extra models.
    for (let i = 0; i < 6; i++) await act(async () => { t.mockInput.pressArrow("down"); });
    await t.renderOnce();
    expect(t.captureCharFrame()).toContain("zeta/extra-5");

    // Resize to narrow/short (48x10) and verify modal adapts cleanly without clipping/crashing.
    await act(async () => { t.resize(48, 10); });
    await t.renderOnce();
    const narrow = t.captureCharFrame();
    expect(narrow).toContain("24h 1.2–1.4 g / 12–14 mWh / 3.2–3.8 mL");
    expect(narrow).toContain("1y 13.2–15.2 g / 140–160 mWh / 36–42 mL");

    // Resize wider (170x30) and verify left-pane centering adapts dynamically!
    await act(async () => { t.resize(170, 30); });
    await waitFor("zeta/extra-5");
    const widerBorderLine = t.captureCharFrame().split("\n").find((l) => l.includes("╭─ Estimated LLM footprint"))!;
    const widerLeft = widerBorderLine.indexOf("╭");
    const widerEnd = widerBorderLine.indexOf("╮") + 1;
    // At 170 cols, left pane is 170 - 39 = 131 cols!
    expect(Math.abs(widerLeft - (131 - widerEnd))).toBeLessThanOrEqual(1);
    expect(widerEnd - widerLeft).toBeGreaterThan(modalEnd - leftMargin);

    rpcImpl = async () => {
      await Bun.sleep(150);
      return fixture.empty;
    };
    await act(async () => { t.mockInput.pressKey("r"); });
    await t.renderOnce();
    expect(t.captureCharFrame()).toContain("Loading emissions report…");
    await waitFor("No estimates in the last year.");

    await act(async () => {
      t.mockInput.pressEscape();
      await Bun.sleep(25);
    });
    expect(state.ui.getState().modal).toBeNull();
  } finally {
    await act(async () => { t.renderer.destroy(); });
    if (previous === undefined) delete process.env.PC_EMISSIONS_REPORT;
    else process.env.PC_EMISSIONS_REPORT = previous;
  }
});
