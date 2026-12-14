import { TextAttributes } from "@opentui/core";
import type { PaseoAgent } from "@getpaseo/client";
import { useTheme } from "../../theme/theme";
import { SpinnerSpan } from "../motion/Motion";
import { truncate } from "../text";

const MAX_LABEL = 28;
const TAB_CHROME_WIDTH = 7; // status, title padding, close button and margin
const NEW_TAB_WIDTH = 3;
const OVERFLOW_MARKER_WIDTH = 2;

interface TabSpec {
  id: string;
  label: string;
  width: number;
}

/**
 * Picks the window of tabs that fits `width`, always containing the active tab.
 * Exported for tests.
 */
export function fitTabs(specs: TabSpec[], activeIndex: number, width: number): { start: number; end: number } {
  if (specs.length === 0) return { start: 0, end: 0 };
  const a = Math.max(0, activeIndex);
  let start = a;
  let end = a + 1;
  let used = specs[a]!.width;
  const budget = width - 2 * OVERFLOW_MARKER_WIDTH;
  while (end < specs.length && used + specs[end]!.width <= budget) used += specs[end++]!.width;
  while (start > 0 && used + specs[start - 1]!.width <= budget) used += specs[--start]!.width;
  return { start, end };
}

/** Quiet tab row: plain titles, the active one on a raised background. A dot only when an agent is busy or needs you. */
export function TabBar(props: {
  tabs: string[];
  active: string | null;
  agents: Record<string, PaseoAgent>;
  width: number;
  focused: boolean;
  pickerOpen: boolean;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
}) {
  const t = useTheme();
  const { tabs, active, agents, width } = props;
  const activeIndex = Math.max(0, tabs.indexOf(active ?? ""));
  const markerWidth = OVERFLOW_MARKER_WIDTH * (Number(activeIndex > 0) + Number(activeIndex < tabs.length - 1));
  const labelBudget = Math.max(0, width - NEW_TAB_WIDTH - markerWidth - TAB_CHROME_WIDTH);
  const specs: TabSpec[] = tabs.map((id) => {
    const title = agents[id]?.title || "Untitled session";
    let limit = Math.min(MAX_LABEL, labelBudget);
    let label = truncate(title, limit);
    while (Bun.stringWidth(label) > labelBudget) label = truncate(title, --limit);
    return { id, label, width: Bun.stringWidth(label) + TAB_CHROME_WIDTH };
  });
  const { start, end } = fitTabs(specs, activeIndex, width - NEW_TAB_WIDTH);

  return (
    <box height={1} flexShrink={0} flexDirection="row">
      {start > 0 ? <text fg={t.subtle}>{"‹ "}</text> : null}
      {specs.slice(start, end).map((s) => {
        const agent = agents[s.id];
        const isActive = s.id === active && !props.pickerOpen;
        const running = agent ? (agent.activeTurn !== undefined ? !!agent.activeTurn : agent.status === "running") : false;
        const attention = !!agent?.requiresAttention || (agent?.pendingPermissions?.length ?? 0) > 0;
        return (
          <box key={s.id} flexDirection="row" flexShrink={0} marginRight={1} backgroundColor={isActive ? t.raised : undefined} onMouseDown={() => props.onSelect(s.id)}>
            <text wrapMode="none">
              {running ? <><span>{" "}</span><SpinnerSpan color={t.accent} /></> : attention ? <span fg={t.warning}>{" ●"}</span> : <span fg={t.subtle}>{"  "}</span>}
              <span fg={isActive ? t.text : t.subtle} attributes={isActive ? TextAttributes.BOLD : TextAttributes.NONE}>{` ${s.label} `}</span>
            </text>
            <box width={2} flexShrink={0} onMouseDown={(event) => {
              if (event.button !== 0) return;
              event.stopPropagation();
              props.onClose(s.id);
            }}>
              <text fg={isActive ? t.text : t.subtle} wrapMode="none">{"× "}</text>
            </box>
          </box>
        );
      })}
      {end < specs.length ? <text fg={t.subtle}>{" ›"}</text> : null}
      <box backgroundColor={props.pickerOpen ? t.raised : undefined} onMouseDown={props.onNew}>
        <text fg={props.pickerOpen ? t.text : t.subtle}>{" + "}</text>
      </box>
    </box>
  );
}
