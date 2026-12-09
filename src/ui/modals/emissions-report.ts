// SPDX-License-Identifier: Apache-2.0
import { truncate } from "../text";

const legacyWindows = ["day", "week", "month"] as const;
const fullWindows = ["day", "week", "month", "year"] as const;
export type WindowId = (typeof fullWindows)[number];
export type Bounds = { min: number; max: number };
export type Estimate = {
  estimatedTurns: number;
  co2eGrams: Bounds;
  energyKWh: Bounds;
  waterLiters?: Bounds;
  adpeGramsSb?: Bounds;
};
export type Coverage = Estimate & { unsupportedTurns: number; observedTurns: number; requests?: number };
type Model = Partial<Record<WindowId, Estimate>> & {
  providerID: string;
  modelID: string;
  day: Estimate;
  week: Estimate;
  month: Estimate;
};
export type EmissionsReport = {
  label: string;
  units: { co2e: "gCO2e"; energy: "kWh"; water?: "L"; adpe?: "gSbeq" };
  generatedAt: string;
  windows: { id: WindowId; label: string; since: string }[];
  byModel: Model[];
  total: Partial<Record<WindowId, Coverage>> & { day: Coverage; week: Coverage; month: Coverage };
  session?: Coverage;
  untimeableRecords: number;
  limitations: string[];
};

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && /^[^\x00-\x1f\x7f-\x9f]+$/.test(v);
const date = (v: unknown) => text(v) && v.endsWith("Z") && Number.isFinite(Date.parse(v));
const count = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const amount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const bounds = (v: unknown): v is Bounds => object(v) && amount(v.min) && amount(v.max) && v.min <= v.max;

const estimate = (v: unknown, hasWater: boolean) =>
  object(v)
  && count(v.estimatedTurns)
  && bounds(v.co2eGrams)
  && bounds(v.energyKWh)
  && (hasWater ? bounds(v.waterLiters) : (v.waterLiters === undefined || bounds(v.waterLiters)))
  && (v.adpeGramsSb === undefined || bounds(v.adpeGramsSb));

const coverage = (v: unknown, hasWater: boolean): v is Coverage =>
  object(v)
  && estimate(v, hasWater)
  && count(v.unsupportedTurns)
  && count(v.observedTurns)
  && (v.requests === undefined || count(v.requests));

const model = (v: unknown, ids: readonly WindowId[], hasWater: boolean) =>
  object(v) && text(v.providerID) && text(v.modelID) && ids.every((id) => estimate(v[id], hasWater));

function expectedWindows(defs: unknown): readonly WindowId[] | null {
  if (!Array.isArray(defs)) return null;
  if (defs.length === fullWindows.length) return fullWindows;
  if (defs.length === legacyWindows.length) return legacyWindows;
  return null;
}

function isReport(v: unknown): v is EmissionsReport {
  if (!object(v) || !text(v.label) || !date(v.generatedAt) || !count(v.untimeableRecords)) return false;
  const { units, windows: defs, byModel, total, session, limitations } = v;
  if (!object(units) || units.co2e !== "gCO2e" || units.energy !== "kWh") return false;
  if (units.water !== undefined && units.water !== "L") return false;
  if (units.adpe !== undefined && units.adpe !== "gSbeq") return false;
  const hasWater = units.water === "L";
  const ids = expectedWindows(defs);
  if (!ids) return false;
  return ids.every((id, i) => {
      const w: unknown = (defs as unknown[])[i];
      return object(w) && w.id === id && text(w.label) && date(w.since);
    })
    && Array.isArray(byModel) && byModel.every((item) => model(item, ids, hasWater))
    && object(total) && ids.every((id) => coverage(total[id], hasWater))
    && (session === undefined || coverage(session, hasWater))
    && Array.isArray(limitations) && limitations.every((item) => typeof item === "string");
}

export function parseEmissionsReport(raw: unknown): EmissionsReport {
  const report: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!isReport(report)) throw new Error("Invalid emissions report");
  return report;
}

export function parseSessionFootprint(raw: unknown): Coverage {
  const parsed: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!coverage(parsed, false)) throw new Error("Invalid session footprint");
  return parsed;
}

function compact(n: number) {
  const rounded = Number(n.toPrecision(3));
  if (n === 0 || (rounded >= 0.001 && rounded < 100000)) return String(rounded);
  const [mantissa, exponent] = n.toExponential(2).split("e");
  return `${Number(mantissa)}e${Number(exponent)}`;
}

const sigDigits = new Intl.NumberFormat("en", { maximumSignificantDigits: 2, useGrouping: false });

function scaledRange(v: Bounds, scaleBound: (n: number) => [string, string]) {
  const [min, minUnit] = scaleBound(v.min);
  const [max, maxUnit] = scaleBound(v.max);
  if (!maxUnit) return "0";
  if (v.min === v.max || (min.startsWith("<") && min === max && minUnit === maxUnit)) return `${max} ${maxUnit}`;
  const prefix = minUnit && minUnit !== maxUnit ? `${min} ${minUnit}` : min;
  return `${prefix}–${max} ${maxUnit}`;
}

export function co2eRange(v: Bounds) {
  if (v.max === 0) return "0";
  if (v.max >= 1000) {
    const min = compact(v.min / 1000);
    const max = compact(v.max / 1000);
    return `${v.min === v.max ? max : `${min}–${max}`} kg`;
  }
  const min = compact(v.min);
  const max = compact(v.max);
  return `${v.min === v.max ? max : `${min}–${max}`} g`;
}

function energyBound(kwh: number): [string, string] {
  if (kwh === 0) return ["0", ""];
  if (kwh < 0.000001) return ["<1", "mWh"];
  if (kwh < 0.001) {
    const mwh = sigDigits.format(kwh * 1_000_000);
    return mwh === "1000" ? ["1", "Wh"] : [mwh, "mWh"];
  }
  if (kwh < 0.1) return [sigDigits.format(kwh * 1000), "Wh"];
  return [sigDigits.format(kwh), "kWh"];
}

function waterBound(liters: number): [string, string] {
  if (liters === 0) return ["0", ""];
  if (liters < 0.001) return ["<1", "mL"];
  if (liters < 1) {
    const ml = sigDigits.format(liters * 1000);
    return ml === "1000" ? ["1", "L"] : [ml, "mL"];
  }
  return [sigDigits.format(liters), "L"];
}

export const energyRange = (v: Bounds) => scaledRange(v, energyBound);
export const waterRange = (v: Bounds) => scaledRange(v, waterBound);

function fit(s: string, width: number) {
  let chars = width;
  let value = truncate(s, chars);
  while (Bun.stringWidth(value) > width) value = truncate(s, --chars);
  return value;
}

const shortWindowLabels: Record<WindowId, string> = {
  day: "24h",
  week: "7d",
  month: "30d",
  year: "1y",
};

export function formatEmissionsReport(report: EmissionsReport, width: number) {
  const activeWindows = report.windows.map((w) => w.id);
  const hasWater = report.units.water === "L";
  const metrics = (entry: Partial<Record<WindowId, Estimate>>) => ({
    co2e: activeWindows.map((id) => co2eRange(entry[id]!.co2eGrams)),
    energy: activeWindows.map((id) => energyRange(entry[id]!.energyKWh)),
    ...(hasWater ? {
      water: activeWindows.map((id) => waterRange(entry[id]!.waterLiters!)),
    } : {}),
  });
  const models = report.byModel.map((m) => ({ name: `${m.providerID}/${m.modelID}`, ...metrics(m) }));
  const totals = metrics(report.total);
  const labels = report.windows.map((w) => w.label);
  const counts = activeWindows.map((id) => {
    const { estimatedTurns, observedTurns } = report.total[id]!;
    return `${estimatedTurns}/${observedTurns}`;
  });
  const allCells = [
    labels,
    counts,
    totals.co2e,
    totals.energy,
    ...(totals.water ? [totals.water] : []),
    ...models.flatMap((row) => [
      row.co2e,
      row.energy,
      ...(row.water ? [row.water] : []),
    ]),
  ];
  const minCol = activeWindows.length >= 4 ? 15 : 16;
  const column = allCells.reduce((max, cells) => Math.max(max, ...cells.map((s) => Bun.stringWidth(s) + 1)), minCol);
  const left = Math.max(0, width - column * activeWindows.length);
  const line = (name: string, cells: string[]) => {
    const label = fit(name, left);
    return label + " ".repeat(left - Bun.stringWidth(label))
      + cells.map((s) => " ".repeat(column - Bun.stringWidth(s)) + s).join("");
  };
  const row = (name: string, values: typeof totals) => {
    const details = hasWater
      ? [
          line("  energy", values.energy),
          line("  water", values.water!),
        ]
      : [line("", values.energy)];
    return {
      co2e: line(name, values.co2e),
      dim: details[0]!,
      details,
    };
  };
  const unitSummary = hasWater
    ? `${report.units.co2e} · ${report.units.energy} · ${report.units.water}`
    : report.units.co2e;
  const widestWindow = activeWindows[activeWindows.length - 1]!;
  return {
    title: report.label,
    generated: `Generated ${new Date(report.generatedAt).toISOString().slice(0, 19).replace("T", " ")} UTC · ${unitSummary}`,
    header: line("Model", labels),
    linesPerRow: hasWater ? 3 : 2,
    rows: models.map((m) => row(m.name, m)),
    total: row("Total", totals),
    totalHeader: line("", labels),
    compactTotals: activeWindows.map((id, i) => {
      const label = shortWindowLabels[id];
      const co2e = totals.co2e[i] === "0" ? "0 g" : totals.co2e[i];
      const energy = totals.energy[i] === "0" ? "0 Wh" : totals.energy[i];
      const candidates: string[] = [];
      if (hasWater) {
        const water = totals.water![i] === "0" ? "0 mL" : totals.water![i];
        candidates.push(
          `Total ${label}: ${co2e}CO2e / ${energy} / ${water}`,
          `${label}: ${co2e}CO2e / ${energy} / ${water}`,
          `${label} ${co2e} / ${energy} / ${water}`,
        );
      }
      candidates.push(
        `Total ${label}: ${co2e}CO2e / ${energy}`,
        `${label}: ${co2e}CO2e / ${energy}`,
        `${label} ${co2e} / ${energy}`,
      );
      return candidates.find((c) => Bun.stringWidth(c) <= width) ?? candidates[candidates.length - 1]!;
    }),
    // Backfilled records count OpenCode requests rather than turns; say so when the report holds any.
    coverage: line(activeWindows.some((id) => (report.total[id]!.requests ?? 0) > 0) ? "Turns+requests (est./obs.)" : "Turns (est./obs.)", counts),
    empty: report.total[widestWindow]!.estimatedTurns === 0,
    emptyLabel: activeWindows.includes("year") ? "No estimates in the last year." : "No estimates in the last 30 days.",
    fits: left >= 16,
  };
}
