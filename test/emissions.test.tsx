// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { AppRoot, createAppState } from "../src/app-root";
import { resolveCommands } from "../src/keyboard/commands";
import { runCommand } from "../src/keyboard/dispatch";
import type { HostRuntime } from "../src/paseo/host-runtime";
import { formatEmissionsReport, parseEmissionsReport } from "../src/ui/modals/emissions-report";
import fixture from "./fixtures/emissions.json";

test("formats multi-criteria models, right-aligned ranges, water, minerals, and coverage", () => {
  const table = formatEmissionsReport(parseEmissionsReport(fixture.populated), 88);
  const cells = (...values: string[]) => values.map((value) => value.padStart(16)).join("");
  expect(table).toMatchObject({
    title: fixture.populated.label,
    generated: "Generated 2026-11-27 14:32:07 UTC · gCO2e · kWh · L · gSbeq",
    header: "Model".padEnd(40) + cells("last 24 hours", "last 7 days", "last 30 days"),
    linesPerRow: 4,
    empty: false,
    fits: true,
    coverage: "Turns (est./obs.)".padEnd(40) + cells("1/2", "3/4", "4/6"),
    total: {
      co2e: "Total".padEnd(40) + cells("1.2–1.4 g", "3–3.4 g", "4.2–4.8 g"),
      details: [
        "  energy".padEnd(40) + cells("12–14 mWh", "34–38 mWh", "46–52 mWh"),
        "  water".padEnd(40) + cells("3.2–3.8 mL", "8.4–9.6 mL", "12–13 mL"),
        "  minerals".padEnd(40) + cells("3.8–4.2 µg Sb", "9.6–10 µg Sb", "13–15 µg Sb"),
      ],
    },
  });
  expect(table.rows[0]).toEqual({
    co2e: "zeta/large".padEnd(40) + cells("1.2–1.4 g", "2.4–2.8 g", "3.6–4.2 g"),
    dim: "  energy".padEnd(40) + cells("12–14 mWh", "24–28 mWh", "36–42 mWh"),
    details: [
      "  energy".padEnd(40) + cells("12–14 mWh", "24–28 mWh", "36–42 mWh"),
      "  water".padEnd(40) + cells("3.2–3.8 mL", "6.4–7.6 mL", "9.6–11 mL"),
      "  minerals".padEnd(40) + cells("3.8–4.2 µg Sb", "7.6–8.4 µg Sb", "11–13 µg Sb"),
    ],
  });
  expect(table.rows[1]?.co2e).toStartWith("alpha/超-long-");
  expect(table.rows[1]?.co2e).toEndWith("…" + cells("0", "0.6 g", "0.6 g"));
  for (const line of [table.header, table.coverage, ...table.rows.flatMap((r) => [r.co2e, ...r.details])]) {
    expect(Bun.stringWidth(line)).toBe(88);
  }
});

test("scales energy, water, and mineral units across orders of magnitude", () => {
  const report = parseEmissionsReport(JSON.stringify(fixture.populated));
  report.total.day.energyKWh = { min: 0.0000002, max: 0.0000008 };
  report.total.week.energyKWh = { min: 0.0419, max: 0.0442 };
  report.total.month.energyKWh = { min: 0.42, max: 0.42 };
  report.total.day.waterLiters = { min: 0.0002, max: 0.0005 };
  report.total.week.waterLiters = { min: 0.25, max: 0.3 };
  report.total.month.waterLiters = { min: 1.5, max: 1.5 };
  report.total.day.adpeGramsSb = { min: 1e-10, max: 5e-10 };
  report.total.week.adpeGramsSb = { min: 0.0038, max: 0.0042 };
  report.total.month.adpeGramsSb = { min: 1.2, max: 1.2 };
  const { total } = formatEmissionsReport(report, 88);
  expect(total.details[0]!.replace(/^  energy\s+/, "").split(/ {2,}/)).toEqual(["<1 mWh", "42–44 Wh", "0.42 kWh"]);
  expect(total.details[1]!.replace(/^  water\s+/, "").split(/ {2,}/)).toEqual(["<1 mL", "250–300 mL", "1.5 L"]);
  expect(total.details[2]!.replace(/^  minerals\s+/, "").split(/ {2,}/)).toEqual(["<1 ng Sb", "3.8–4.2 mg Sb", "1.2 g Sb"]);
});

test("says so once backfilled requests are counted", () => {
  const cells = (...values: string[]) => values.map((value) => value.padStart(16)).join("");
  const report = parseEmissionsReport(JSON.stringify(fixture.populated));
  expect(formatEmissionsReport(report, 88).coverage).toBe("Turns (est./obs.)".padEnd(40) + cells("1/2", "3/4", "4/6"));
  report.total.month.requests = 5;
  expect(formatEmissionsReport(report, 88).coverage).toBe("Turns+requests (est./obs.)".padEnd(40) + cells("1/2", "3/4", "4/6"));
  report.total.month.requests = -1;
  expect(() => parseEmissionsReport(JSON.stringify(report))).toThrow("Invalid emissions report");
});

test("formats zero records and rejects invalid reports", () => {
  const table = formatEmissionsReport(parseEmissionsReport(fixture.empty), 88);
  expect(table.empty).toBe(true);
  expect(table.rows).toEqual([]);
  expect(table.total.co2e).toBe("Total".padEnd(40) + "0".padStart(16).repeat(3));
  expect(table.total.details[0]).toBe("  energy".padEnd(40) + "0".padStart(16).repeat(3));
  expect(table.total.details[1]).toBe("  water".padEnd(40) + "0".padStart(16).repeat(3));
  expect(table.total.details[2]).toBe("  minerals".padEnd(40) + "0".padStart(16).repeat(3));
  expect(table.coverage).toBe("Turns (est./obs.)".padEnd(40) + "0/0".padStart(16).repeat(3));
  expect(() => parseEmissionsReport('{"byModel":[]}')).toThrow("Invalid emissions report");
  expect(() => parseEmissionsReport({ ...fixture.empty, total: {} })).toThrow("Invalid emissions report");
});

test("EmissionsModal fetches standalone via paseo-ecologits plugin RPC, scrolls, refreshes, and closes", async () => {
  expect(resolveCommands({}).find((c) => c.id === "emissions.open")?.keys).toEqual([]);
  expect(resolveCommands({ "emissions.open": ["alt+e"] }).find((c) => c.id === "emissions.open")?.keys).toEqual(["alt+e"]);

  let rpcImpl: () => Promise<unknown> = async () => ({
    ...fixture.populated,
    byModel: [
      ...fixture.populated.byModel,
      ...Array.from({ length: 5 }, (_, i) => ({ ...fixture.populated.byModel[0]!, modelID: `extra-${i}` })),
    ],
  });

  const state = createAppState({
    hostsFile: { defaultHostId: "local", hosts: [{ id: "local", label: "local", url: "ws://127.0.0.1:6767/ws" }] },
  });
  state.store.actions.addHost({ id: "local", label: "local", url: "ws://127.0.0.1:6767/ws" });
  state.store.actions.setActiveHost("local");
  const fakeRuntime = { emissionsReport: () => rpcImpl() } as unknown as HostRuntime;
  state.runtimes.get = (id: string) => (id === "local" ? fakeRuntime : undefined);

  const previous = process.env.PC_EMISSIONS_REPORT;
  delete process.env.PC_EMISSIONS_REPORT;

  const t = await testRender(<AppRoot state={state} />, { width: 100, height: 30 });
  const waitFor = async (text: string) => {
    for (let i = 0; i < 50; i++) {
      await t.renderOnce();
      if (t.captureCharFrame().includes(text)) break;
      await act(async () => { await Bun.sleep(20); });
    }
    expect(t.captureCharFrame()).toContain(text);
  };
  try {
    await t.renderOnce();
    runCommand("emissions.open");
    expect(state.ui.getState().modal).toEqual({ kind: "emissions" });
    await waitFor("zeta/large");
    const checkFrame = (...lines: string[]) => {
      const frame = t.captureCharFrame();
      for (const line of lines) expect(frame).toContain(line);
      return frame;
    };
    const fullRefs = [
      "full wired phone charge at wall ~20 Wh · glass of water 250 mL",
      "100 km ~24 kg CO2 tailpipe/car",
      "one-way economy ~400 kg CO2e/person (excl. contrails/non-CO2)",
    ];
    checkFrame(...fullRefs, "↑↓ scroll", "12–14 mWh", "3.2–3.8 mL", "3.8–4.2 µg Sb", "Turns (est./obs.)");
    expect(t.captureCharFrame()).not.toContain("zeta/extra-4");
    for (let i = 0; i < 6; i++) await act(async () => { t.mockInput.pressArrow("down"); });
    await t.renderOnce();
    checkFrame(...fullRefs, "zeta/extra-4", "46–52 mWh", "12–13 mL", "13–15 µg Sb", "esc close");

    await act(async () => { t.resize(48, 10); });
    await t.renderOnce();
    const narrow = checkFrame("Total 24h: 1.2–1.4 gCO2e / 12–14 mWh", "Total 7d: 3–3.4 gCO2e / 34–38 mWh",
      "Total 30d: 4.2–4.8 gCO2e / 46–52 mWh", "~20 Wh", "~24 kg CO2 tailpipe", "~400 kg CO2e/person", "esc close");
    expect(narrow).not.toContain("zeta/extra");

    await act(async () => { t.resize(100, 30); });
    await waitFor("zeta/extra-4");

    rpcImpl = async () => {
      await Bun.sleep(200);
      return fixture.empty;
    };
    await act(async () => { t.mockInput.pressKey("r"); });
    await t.renderOnce();
    expect(checkFrame(...fullRefs, "Loading emissions report…")).not.toContain("Total");
    await waitFor("No estimated turns in the last 30 days.");
    const empty = checkFrame(...fullRefs, "Total", "0/0");
    expect(empty).not.toContain("zeta/extra-4");

    rpcImpl = async () => {
      throw new Error("Plugin is not available: paseo-ecologits");
    };
    await act(async () => { t.mockInput.pressKey("r"); });
    await waitFor("Emissions report unavailable");
    const error = checkFrame(...fullRefs);
    expect(error).not.toContain("Total");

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
