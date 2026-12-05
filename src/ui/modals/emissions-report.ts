// SPDX-License-Identifier: Apache-2.0
import { truncate } from "../text";

const windows = ["day", "week", "month"] as const;
type WindowId = (typeof windows)[number];
type Bounds = { min: number; max: number };
type Estimate = {
  estimatedTurns: number;
  co2eGrams: Bounds;
  energyKWh: Bounds;
  waterLiters?: Bounds;
  adpeGramsSb?: Bounds;
};
type Coverage = Estimate & { unsupportedTurns: number; observedTurns: number; requests?: number };
type Model = Record<WindowId, Estimate> & { providerID: string; modelID: string };
export type EmissionsReport = {
  label: string;
  units: { co2e: "gCO2e"; energy: "kWh"; water?: "L"; adpe?: "gSbeq" };
  generatedAt: string;
  windows: { id: WindowId; label: string; since: string }[];
  byModel: Model[];
  total: Record<WindowId, Coverage>;
  untimeableRecords: number;
  limitations: string[];
};

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && /^[^\x00-\x1f\x7f-\x9f]+$/.test(v);
const date = (v: unknown) => text(v) && v.endsWith("Z") && Number.isFinite(Date.parse(v));
const count = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const amount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;
const bounds = (v: unknown): v is Bounds => object(v) && amount(v.min) && amount(v.max) && v.min <= v.max;

const estimate = (v: unknown, multi: boolean) =>
  object(v)
  && count(v.estimatedTurns)
  && bounds(v.co2eGrams)
  && bounds(v.energyKWh)
  && (multi ? bounds(v.waterLiters) && bounds(v.adpeGramsSb)
    : (v.waterLiters === undefined || bounds(v.waterLiters)) && (v.adpeGramsSb === undefined || bounds(v.adpeGramsSb)));

const coverage = (v: unknown, multi: boolean) =>
  object(v)
  && estimate(v, multi)
  && count(v.unsupportedTurns)
  && count(v.observedTurns)
  && (v.requests === undefined || count(v.requests));

const model = (v: unknown, multi: boolean) =>
  object(v) && text(v.providerID) && text(v.modelID) && windows.every((id) => estimate(v[id], multi));

function isReport(v: unknown): v is EmissionsReport {
  if (!object(v) || !text(v.label) || !date(v.generatedAt) || !count(v.untimeableRecords)) return false;
  const { units, windows: defs, byModel, total, limitations } = v;
  if (!object(units) || units.co2e !== "gCO2e" || units.energy !== "kWh") return false;
  if (units.water !== undefined && units.water !== "L") return false;
  if (units.adpe !== undefined && units.adpe !== "gSbeq") return false;
  if ((units.water === "L") !== (units.adpe === "gSbeq")) return false;
  const multi = units.water === "L" && units.adpe === "gSbeq";
  return Array.isArray(defs) && defs.length === windows.length && windows.every((id, i) => {
      const w: unknown = defs[i];
      return object(w) && w.id === id && text(w.label) && date(w.since);
    })
    && Array.isArray(byModel) && byModel.every((item) => model(item, multi))
    && object(total) && windows.every((id) => coverage(total[id], multi))
    && Array.isArray(limitations) && limitations.every((item) => typeof item === "string");
}

export function parseEmissionsReport(raw: unknown): EmissionsReport {
  const report: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!isReport(report)) throw new Error("Invalid emissions report");
  return report;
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

function co2eRange(v: Bounds) {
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

function adpeBound(gramsSb: number): [string, string] {
  if (gramsSb === 0) return ["0", ""];
  if (gramsSb < 1e-9) return ["<1", "ng Sb"];
  if (gramsSb < 1e-6) {
    const ng = sigDigits.format(gramsSb * 1e9);
    return ng === "1000" ? ["1", "µg Sb"] : [ng, "ng Sb"];
  }
  if (gramsSb < 1e-3) {
    const ug = sigDigits.format(gramsSb * 1e6);
    return ug === "1000" ? ["1", "mg Sb"] : [ug, "µg Sb"];
  }
  if (gramsSb < 1) {
    const mg = sigDigits.format(gramsSb * 1e3);
    return mg === "1000" ? ["1", "g Sb"] : [mg, "mg Sb"];
  }
  return [sigDigits.format(gramsSb), "g Sb"];
}

function fit(s: string, width: number) {
  let chars = width;
  let value = truncate(s, chars);
  while (Bun.stringWidth(value) > width) value = truncate(s, --chars);
  return value;
}

export function formatEmissionsReport(report: EmissionsReport, width: number) {
  const multi = report.units.water === "L" && report.units.adpe === "gSbeq";
  const metrics = (entry: Record<WindowId, Estimate>) => ({
    co2e: windows.map((id) => co2eRange(entry[id].co2eGrams)),
    energy: windows.map((id) => scaledRange(entry[id].energyKWh, energyBound)),
    ...(multi ? {
      water: windows.map((id) => scaledRange(entry[id].waterLiters!, waterBound)),
      adpe: windows.map((id) => scaledRange(entry[id].adpeGramsSb!, adpeBound)),
    } : {}),
  });
  const models = report.byModel.map((m) => ({ name: `${m.providerID}/${m.modelID}`, ...metrics(m) }));
  const totals = metrics(report.total);
  const labels = report.windows.map((w) => w.label);
  const counts = windows.map((id) => {
    const { estimatedTurns, observedTurns } = report.total[id];
    return `${estimatedTurns}/${observedTurns}`;
  });
  const allCells = [
    labels,
    counts,
    totals.co2e,
    totals.energy,
    ...(totals.water ? [totals.water] : []),
    ...(totals.adpe ? [totals.adpe] : []),
    ...models.flatMap((row) => [
      row.co2e,
      row.energy,
      ...(row.water ? [row.water] : []),
      ...(row.adpe ? [row.adpe] : []),
    ]),
  ];
  const column = allCells.reduce((max, cells) => Math.max(max, ...cells.map((s) => Bun.stringWidth(s) + 1)), 16);
  const left = Math.max(0, width - column * windows.length);
  const line = (name: string, cells: string[]) => {
    const label = fit(name, left);
    return label + " ".repeat(left - Bun.stringWidth(label))
      + cells.map((s) => " ".repeat(column - Bun.stringWidth(s)) + s).join("");
  };
  const row = (name: string, values: typeof totals) => {
    const details = multi
      ? [
          line("  energy", values.energy),
          line("  water", values.water!),
          line("  minerals", values.adpe!),
        ]
      : [line("", values.energy)];
    return {
      co2e: line(name, values.co2e),
      dim: details[0]!,
      details,
    };
  };
  const unitSummary = multi
    ? `${report.units.co2e} · ${report.units.energy} · ${report.units.water} · ${report.units.adpe}`
    : report.units.co2e;
  return {
    title: report.label,
    generated: `Generated ${new Date(report.generatedAt).toISOString().slice(0, 19).replace("T", " ")} UTC · ${unitSummary}`,
    header: line("Model", labels),
    linesPerRow: multi ? 4 : 2,
    rows: models.map((m) => row(m.name, m)),
    total: row("Total", totals),
    totalHeader: line("", labels),
    compactTotals: ["24h", "7d", "30d"].map((label, i) => {
      const co2e = totals.co2e[i] === "0" ? "0 g" : totals.co2e[i];
      const energy = totals.energy[i] === "0" ? "0 Wh" : totals.energy[i];
      const candidates: string[] = [];
      if (multi) {
        const water = totals.water![i] === "0" ? "0 mL" : totals.water![i];
        const adpe = totals.adpe![i] === "0" ? "0 µg Sb" : totals.adpe![i];
        candidates.push(
          `Total ${label}: ${co2e}CO2e / ${energy} / ${water} / ${adpe}`,
          `${label}: ${co2e}CO2e / ${energy} / ${water} / ${adpe}`,
          `Total ${label}: ${co2e}CO2e / ${energy} / ${water}`,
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
    coverage: line(windows.some((id) => (report.total[id].requests ?? 0) > 0) ? "Turns+requests (est./obs.)" : "Turns (est./obs.)", counts),
    empty: report.total.month.estimatedTurns === 0,
    fits: left >= 17,
  };
}
