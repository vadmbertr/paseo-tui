// SPDX-License-Identifier: Apache-2.0
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { useEffect, useMemo, useState } from "react";
import { matchKey } from "../../keyboard/keys";
import { useApp, useSession } from "../../stores/context";
import { useTheme } from "../../theme/theme";
import { truncate } from "../text";
import { formatEmissionsReport, parseEmissionsReport } from "./emissions-report";
import { Overlay, overlayInner, type OverlayRegion } from "./Overlay";

const run = promisify(execFile);
const reportLabel = "Estimated LLM footprint (EcoLogits)";
const scalesTitle = "Orders of magnitude";

const scaleItems = [
  [
    "dishwasher eco cycle ~0.9 kWh · ~10 L water",
    "dishwasher cycle ~0.9 kWh · ~10 L",
    "dishwasher ~0.9 kWh · ~10 L",
  ],
  [
    "washing machine cycle ~0.8 kWh · ~50 L water",
    "washing machine ~0.8 kWh · ~50 L",
    "washer ~0.8 kWh · ~50 L",
  ],
  [
    "toilet flush ~6 L · 5-min shower ~60 L water",
    "flush ~6 L · shower ~60 L water",
    "flush ~6 L · shower ~60 L",
  ],
  [
    "gasoline car 100 km ~24 kg CO2",
    "gas car 100 km ~24 kg CO2",
    "car/100 km ~24 kg CO2",
  ],
  [
    "Paris–NY one-way economy ~400 kg CO2e/person",
    "Paris–NY 1-way ~400 kg CO2e/person",
    "Paris–NY ~400 kg CO2e",
  ],
];

export function EmissionsModal({ region }: { region?: OverlayRegion } = {}) {
  const { ui, runtimes } = useApp();
  const activeHostId = useSession((s) => s.activeHostId);
  const t = useTheme();
  const dims = useTerminalDimensions();
  const paneLeft = region?.left ?? 0;
  const paneWidth = region?.width ?? dims.width;
  const paneHeight = region?.height ?? dims.height;

  const [revision, setRevision] = useState(0);
  const [report, setReport] = useState<ReturnType<typeof parseEmissionsReport> | null>();
  const [scroll, setScroll] = useState(0);
  const [showScales, setShowScales] = useState(false);

  // Occupy ~90% of the left pane width (adapting dynamically on resize) while keeping side margins.
  const modalWidth = Math.max(Math.min(84, paneWidth - 4), Math.floor(paneWidth * 0.9));
  const inner = Math.max(0, overlayInner(modalWidth, paneWidth));

  // Leave aesthetic vertical padding (top + bottom) even when expanded to max height.
  const verticalPad = paneHeight >= 18 ? 6 : paneHeight >= 12 ? 4 : 2;
  const maxModalHeight = Math.max(6, paneHeight - verticalPad);
  const collapsedHeight = Math.min(26, maxModalHeight);
  const modalHeight = showScales ? maxModalHeight : collapsedHeight;
  const body = Math.max(0, modalHeight - 2); // Title and key hints live in the border.

  const table = useMemo(() => report && formatEmissionsReport(report, inner), [report, inner]);
  const fits = (line: string) => Bun.stringWidth(line) <= inner;
  const fit = (line: string) => truncate(line, inner);

  const resolvedScales = scaleItems.map((options) => options.find(fits) ?? fit(options[options.length - 1]!));
  const compactScales = [
    fit("dishwasher ~0.9 kWh, ~10 L · washer ~0.8 kWh, ~50 L · flush ~6 L · shower ~60 L"),
    fit("car 100 km ~24 kg CO2 · Paris–NY 1-way ~400 kg CO2e"),
  ];
  const scaleLines = !showScales
    ? []
    : body < 9
      ? compactScales.slice(0, Math.max(1, body - 3))
      : resolvedScales.slice(0, Math.max(1, body - 4));
  const showScaleHeader = showScales && body >= 9;
  const showScaleSpacer = showScales && body >= 11;
  const scaleRows = showScales ? scaleLines.length + Number(showScaleHeader) + Number(showScaleSpacer) : 0;

  const available = Math.max(0, body - scaleRows);
  const rowHeight = table?.linesPerRow ?? 2;
  const fixedGridRows = 1 + rowHeight;
  const grid = !!table?.fits && available >= fixedGridRows;
  const hasModels = !!table && !table.fits ? false : !!table && !table.empty && table.rows.length > 0;
  const modelSpace = grid && hasModels ? available - fixedGridRows : 0;
  const reserved = Math.min(2, Math.max(0, modelSpace - rowHeight));
  const page = Math.floor((modelSpace - reserved) / rowHeight);
  const last = Math.max(0, (table?.rows.length ?? 0) - page);
  const start = Math.min(scroll, last);
  const rows = page > 0 ? table?.rows.slice(start, start + page) ?? [] : [];
  const usedRows = grid ? fixedGridRows + rows.length * rowHeight : (table ? Math.min(available, table.compactTotals.length) : 0);
  const extras = Math.max(0, available - usedRows);

  const status = table?.empty
    ? table.emptyLabel
    : table
      ? !table.fits
        ? "Widen the terminal to see models."
        : !rows.length && !table.empty && table.rows.length > 0
          ? "Increase terminal height to see models."
          : ""
      : report === null
        ? "Emissions report unavailable (install paseo-ecologits on the daemon)"
        : "Loading emissions report…";
  const showStatus = !!status && extras > 0;
  const metadata = extras - Number(showStatus);

  const scrollPart = page > 0 && last > 0 ? "↑↓ scroll · " : "";
  const scrollShort = page > 0 && last > 0 ? "↑↓ · " : "";
  const keyCandidates = [
    `${scrollPart}? ${showScales ? "hide" : "orders of magnitude"} · r refresh · esc close`,
    `${scrollPart}? scales · r refresh · esc close`,
    `${scrollShort}? scales · r · esc close`,
    page > 0 && last > 0 ? "↑↓ ? r esc" : "? r esc",
  ];
  const footer = keyCandidates.find(fits) ?? keyCandidates[keyCandidates.length - 1]!;
  const title = !table && !showStatus ? status : table?.title ?? reportLabel;

  useEffect(() => {
    const controller = new AbortController();
    const overrideScript = process.env.PC_EMISSIONS_REPORT?.trim();
    void (async () => {
      try {
        if (overrideScript) {
          const { stdout } = await run("node", ["--", overrideScript], { timeout: 10_000, signal: controller.signal });
          if (!controller.signal.aborted) setReport(parseEmissionsReport(stdout));
          return;
        }
        const runtime = activeHostId ? runtimes.get(activeHostId) : undefined;
        if (!runtime) throw new Error("No active host");
        const raw = await runtime.emissionsReport();
        if (!controller.signal.aborted) setReport(parseEmissionsReport(raw));
      } catch {
        if (!controller.signal.aborted) setReport(null);
      }
    })();
    return () => controller.abort();
  }, [revision, activeHostId, runtimes]);

  useKeyboard((k) => {
    if (k.name === "escape") return ui.actions.closeModal();
    if (matchKey(k, "?")) {
      setShowScales((v) => !v);
      return;
    }
    if (matchKey(k, "r")) {
      setReport(undefined);
      setScroll(0);
      setRevision((n) => n + 1);
      return;
    }
    if (page > 0 && k.name === "up") setScroll(Math.max(0, start - 1));
    if (page > 0 && k.name === "down") setScroll(Math.min(last, start + 1));
  });

  return (
    <Overlay
      title={fits(title) ? title : fit(!table && !showStatus ? title : "Emissions estimates")}
      width={modalWidth}
      height={modalHeight}
      footer={footer}
      region={{ left: paneLeft, width: paneWidth, height: paneHeight }}
      verticalAlign="center"
    >
      {table ? (
        <>
          {metadata >= 1 && fits(table.generated) ? <text fg={t.muted} wrapMode="none">{table.generated}</text> : null}
          {grid ? (
            <>
              <text fg={t.accent} wrapMode="none">{rows.length ? table.header : table.totalHeader}</text>
              {rows.map((row, i) => (
                <box key={start + i} flexDirection="column" flexShrink={0}>
                  <text fg={t.text} wrapMode="none">{row.co2e}</text>
                  {row.details.map((detail, j) => (
                    <text key={j} fg={t.muted} wrapMode="none">{detail}</text>
                  ))}
                </box>
              ))}
              {rows.length > 0 && metadata >= 2 ? <box height={1} flexShrink={0} /> : null}
              <text fg={t.text} wrapMode="none">{table.total.co2e}</text>
              {table.total.details.map((detail, j) => (
                <text key={j} fg={t.muted} wrapMode="none">{detail}</text>
              ))}
            </>
          ) : table.compactTotals.slice(0, available).map((line, i) => (
            <text key={i} fg={t.text} wrapMode="none">{fit(line)}</text>
          ))}
        </>
      ) : null}
      {showStatus ? <text fg={report === null ? t.error : t.muted} wrapMode="none">{fit(status)}</text> : null}
      <box flexGrow={1} />
      {showScales ? (
        <box flexDirection="column" flexShrink={0}>
          {showScaleSpacer ? <box height={1} flexShrink={0} /> : null}
          {showScaleHeader ? <text fg={t.accent} wrapMode="none">{fit(scalesTitle)}</text> : null}
          {scaleLines.map((line, i) => <text key={i} fg={t.muted} wrapMode="none">{line}</text>)}
        </box>
      ) : null}
    </Overlay>
  );
}
