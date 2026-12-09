import { useKeyboard } from "@opentui/react";
import { viewShouldIgnore } from "../../keyboard/dispatch";
import { confirmArchiveAgent, confirmArchiveWorkspace, confirmRemoveProject } from "../../keyboard/commands";
import { TextAttributes, type MouseEvent } from "@opentui/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { useActiveHost, useApp, useUi } from "../../stores/context";
import { useTheme } from "../../theme/theme";
import { isVersionSkewed } from "../../paseo/host-runtime";
import { buildSidebarRows, moveCursor, resolveCursor, sessionKey, type SidebarRow, type SessionRow } from "./model";
import { agentStatusGlyph, workspaceStatusGlyph } from "../status";
import { padEnd, truncate } from "../text";
import { placeRows, scrollToShow, type PlacedRow } from "./layout";
import { Shimmer, Skeleton, SpinnerSpan } from "../motion/Motion";
import { openTab } from "../workspace/tabs-model";
import { tabsKey, type SidebarMenuTarget } from "../../stores/ui";
import { co2eRange, energyRange, parseSessionFootprint, waterRange, type Coverage } from "../modals/emissions-report";

export const SIDEBAR_MAX_WIDTH = 38;
/** Up to 36 columns, but never more than ~40% of a narrow terminal. */
export const sidebarWidth = (terminalWidth: number) => Math.max(22, Math.min(SIDEBAR_MAX_WIDTH, Math.floor(terminalWidth * 0.4)));

export function Sidebar({ height, width, overlay = false, onClose }: { height: number; width: number; overlay?: boolean; onClose?: () => void }) {
  const t = useTheme();
  const { ui, store } = useApp();
  const host = useActiveHost();
  const sidebarFocused = useUi((s) => s.focus === "sidebar");
  const focused = overlay || sidebarFocused;
  const collapsed = useUi((s) => s.collapsed);
  const allTabs = useUi((s) => s.tabs);
  const cursorRaw = useUi((s) => s.cursor);
  const selected = useUi((s) => (host ? s.selectedWorkspace[host.config.id] : undefined));

  const rows = useMemo(
    () =>
      host
        ? buildSidebarRows({
            hostId: host.config.id,
            projects: host.projects,
            workspaces: host.workspaces,
            agents: host.agents,
            collapsed,
            tabs: allTabs,
            selectedWorkspaceId: selected,
          })
        : [],
    [host?.config.id, host?.projects, host?.workspaces, host?.agents, collapsed, allTabs, selected],
  );
  const cursor = resolveCursor(rows, cursorRaw);
  // Key handlers read live values: several keys can arrive before React re-renders.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  useEffect(() => {
    if (cursor !== cursorRaw) ui.actions.setCursor(cursor);
  }, [cursor, cursorRaw]);

  // Bottom sub-pane takes 1/3 of available sidebar height when tall enough.
  const footprintHeight = height >= 12 ? Math.max(5, Math.floor(height / 3)) : 0;
  const workspacesHeight = height - footprintHeight;
  // Line-based windowing (rows have different heights); keeps the cursor's row fully visible.
  // Borders (2) + host header + spacer.
  const listHeight = Math.max(2, workspacesHeight - 4);
  const activeAgentId = host && selected ? allTabs[tabsKey(host.config.id, selected)]?.active ?? null : null;
  const { placed, totalLines } = useMemo(() => placeRows(rows), [rows]);
  const [scroll, setScroll] = useState(0);
  const nextScroll = scrollToShow(placed, totalLines, cursor, scroll, listHeight);
  useEffect(() => {
    if (nextScroll !== scroll) setScroll(nextScroll);
  }, [nextScroll]);

  /** Opens (or reuses) a session's tab; `keepFocus` stays in the tree (Space), else lands in the composer. */
  const activateSession = (row: SessionRow, keepFocus: boolean) => {
    const hostId = store.getState().activeHostId;
    if (!hostId) return;
    ui.actions.setCursor(row.key);
    ui.actions.selectWorkspace(hostId, row.workspaceId);
    ui.actions.updateTabs(tabsKey(hostId, row.workspaceId), (s) => openTab(s, row.agentId, { after: "active" }));
    ui.actions.setPickerOpen(false);
    ui.actions.setDiffPath(null);
    ui.actions.setFilePath(null);
    if (overlay) onClose?.();
    if (keepFocus) ui.actions.setFocus("sidebar");
    else setTimeout(() => ui.actions.setFocus("composer"), 0);
  };

  const activate = (row: SidebarRow, focusMain: boolean) => {
    const hostId = store.getState().activeHostId;
    if (!hostId) return;
    ui.actions.setCursor(row.key);
    if (row.kind === "project") {
      if (!focusMain) {
        ui.actions.toggleCollapsed(row.key);
        return;
      }
      if (row.primaryWorkspaceId) {
        ui.actions.selectWorkspace(hostId, row.primaryWorkspaceId);
        if (overlay) onClose?.();
        setTimeout(() => ui.actions.setFocus("composer"), 0);
      } else {
        ui.actions.toggleCollapsed(row.key);
      }
    } else if (row.kind === "session") activateSession(row, !focusMain);
    else {
      ui.actions.selectWorkspace(hostId, row.workspaceId);
      if (overlay) onClose?.();
      if (focusMain) setTimeout(() => ui.actions.setFocus("composer"), 0);
    }
  };

  const targetOf = (row: SidebarRow): SidebarMenuTarget =>
    row.kind === "project"
      ? { kind: "project", projectId: row.projectId }
      : row.kind === "session"
        ? { kind: "session", workspaceId: row.workspaceId, agentId: row.agentId }
        : { kind: "workspace", workspaceId: row.workspaceId };
  /** Opens the row's menu at a screen cell (the click, or just under the row for `m`). */
  const openMenu = (row: SidebarRow, x: number, y: number) => {
    const hostId = store.getState().activeHostId;
    if (!hostId) return;
    ui.actions.setFocus("sidebar");
    ui.actions.setCursor(row.key);
    ui.actions.openModal({ kind: "sidebarMenu", hostId, target: targetOf(row), x, y });
  };

  useKeyboard((k) => {
    const modal = ui.getState().modal;
    if (overlay) {
      // The overlay drawer owns input while it is open; Ctrl+B closes it (the global
      // command is suppressed by the modal, so handle the toggle key here too).
      if (modal && modal.kind !== "workspaceTree") return;
      if (k.name === "escape" || (k.ctrl && k.name === "b" && !k.shift && !k.meta)) return onClose?.();
    } else {
      if (viewShouldIgnore(k)) return;
      if (ui.getState().focus !== "sidebar") return;
    }
    const hostId = store.getState().activeHostId;
    if (!hostId) return;
    const rows = rowsRef.current;
    const cursor = resolveCursor(rows, ui.getState().cursor);
    const row = rows.find((r) => r.key === cursor);
    const move = (d: number) => ui.actions.setCursor(moveCursor(rows, ui.getState().cursor ?? cursor, d));
    switch (k.name) {
      case "a":
        if (!k.shift && !k.ctrl && !k.meta && !k.option && !k.super) {
          if (row?.kind === "workspace") confirmArchiveWorkspace({ ui, store }, hostId, row.workspaceId);
          if (row?.kind === "project") confirmRemoveProject({ ui, store }, hostId, row.projectId);
          if (row?.kind === "session") confirmArchiveAgent({ ui }, row.agentId, row.label);
        }
        return;
      case "j":
      case "down":
        return move(1);
      case "k":
      case "up":
        return move(-1);
      case "pagedown":
        return move(Math.max(1, Math.floor(listHeight / 2)));
      case "pageup":
        return move(-Math.max(1, Math.floor(listHeight / 2)));
      case "g":
        return ui.actions.setCursor(k.shift ? rows.at(-1)?.key ?? null : rows[0]?.key ?? null);
      case "home":
        return ui.actions.setCursor(rows[0]?.key ?? null);
      case "end":
        return ui.actions.setCursor(rows.at(-1)?.key ?? null);
      case "m": {
        const at = placed.find((p) => p.row.key === cursor);
        return row && at && openMenu(row, 3, 3 + at.top - nextScroll + (at.gapBefore ? 1 : 0) + at.height);
      }
      case "return":
      case "enter":
        return row && activate(row, true);
      case "space":
        // Projects and workspaces fold; a session opens without leaving the tree.
        return row && activate(row, false);
      case "l":
      case "right":
        if (row?.kind === "project" && collapsed[row.key]) return ui.actions.toggleCollapsed(row.key, false);
        if (row?.kind === "workspace" && collapsed[row.key]) return ui.actions.toggleCollapsed(row.key, false);
        return row && activate(row, true);
      case "h":
      case "left":
        if (row?.kind === "project") return ui.actions.toggleCollapsed(row.key, true);
        if (row?.kind === "workspace") {
          if (collapsed[row.key]) return ui.actions.setCursor(row.projectKey);
          return ui.actions.toggleCollapsed(row.key, true);
        }
        if (row?.kind === "session") return ui.actions.setCursor(row.projectKey);
        return;
      case "escape":
        if (!overlay) {
          return ui.actions.setFocus(ui.getState().pickerOpen ? "main" : "composer");
        }
        return;
    }
  });

  const loading = host && !(host.loaded.projects && host.loaded.workspaces);
  const view = nextScroll;
  // Rows fully inside the window; a project's gap line is dropped when it would sit at the top.
  const visible = placed.filter((p) => p.top + (p.gapBefore ? 1 : 0) >= view && p.top + p.height <= view + listHeight);
  const inner = width - 4;
  const above = placed.some((p) => p.top + p.height <= view);
  const below = placed.some((p) => p.top + p.height > view + listHeight);

  return (
    <box width={width} height={height} flexShrink={0} flexDirection="column">
      <box
        width={width}
        height={workspacesHeight}
        flexShrink={0}
        flexDirection="column"
        backgroundColor={overlay ? t.overlay : t.panel}
        border
        borderStyle="rounded"
        borderColor={focused ? t.borderActive : t.border}
        title=" Workspaces "
        titleColor={focused ? t.accent : t.muted}
        bottomTitle={above || below ? ` ${above ? "▲" : " "}${below ? "▼" : " "} ` : undefined}
        bottomTitleAlignment="right"
        paddingLeft={1}
        paddingRight={1}
      >
        <HostHeader width={inner} />
        <box height={1} flexShrink={0} />
        {!host ? (
          <text fg={t.muted}>{"No host configured"}</text>
        ) : loading ? (
          <box flexDirection="column">
            <text wrapMode="none">
              <Shimmer text={host.connection.status === "connected" ? "Loading workspaces…" : "Waiting for daemon…"} />
            </text>
            <box height={1} />
            <Skeleton rows={Math.max(2, Math.min(8, Math.floor((workspacesHeight - 6) / 2)))} width={inner} widths={[0.45, 0.8, 0.6, 0.35, 0.75, 0.55]} indent={1} gap={1} />
          </box>
        ) : rows.length === 0 ? (
          <text fg={t.muted}>{"No projects yet"}</text>
        ) : (
          visible.map((p) => (
            <Row
              key={p.row.key}
              placed={p}
              showGap={p.gapBefore && p.top >= view}
              width={inner}
              isCursor={p.row.key === cursor}
              isSelected={(p.row.kind === "project" && p.row.isSelected) || (p.row.kind === "workspace" && p.row.workspaceId === selected)}
              focused={focused}
              onMouse={(e) => {
                if (e.button === 2) return openMenu(p.row, e.x, e.y);
                if (e.button !== 0) return;
                ui.actions.setFocus("sidebar");
                activate(p.row, false);
              }}
            />
          ))
        )}
      </box>
      {footprintHeight > 0 ? (
        <SessionFootprintPane
          width={width}
          height={footprintHeight}
          overlay={overlay}
          activeAgentId={activeAgentId}
        />
      ) : null}
    </box>
  );
}

function SessionFootprintPane({
  width,
  height,
  overlay,
  activeAgentId,
}: {
  width: number;
  height: number;
  overlay: boolean;
  activeAgentId: string | null;
}) {
  const t = useTheme();
  const { ui, runtimes } = useApp();
  const host = useActiveHost();
  const inner = Math.max(4, width - 4);
  const innerRows = Math.max(0, height - 2);
  const activeAgent = activeAgentId && host ? host.agents[activeAgentId] : undefined;

  const [state, setState] = useState<{
    agentId: string | null;
    footprint: Coverage | null;
    subagentCount: number;
    unavailable: boolean;
  }>({ agentId: null, footprint: null, subagentCount: 0, unavailable: false });

  const activitySig = useMemo(() => {
    if (!host || !activeAgentId) return "";
    return Object.values(host.agents)
      .map((a) => `${a.id}:${a.status}:${a.updatedAt ?? ""}:${(a as { lastUsage?: { outputTokens?: number } }).lastUsage?.outputTokens ?? ""}`)
      .join("|");
  }, [host?.agents, activeAgentId]);

  const connectionStatus = host?.connection.status;
  const prevAgentRef = useRef<string | null>(null);
  useEffect(() => {
    const hostId = host?.config.id;
    if (!hostId || !activeAgentId) {
      prevAgentRef.current = null;
      return;
    }
    if (connectionStatus === "connecting" || connectionStatus === "disconnected") {
      return;
    }
    const runtime = runtimes.get(hostId) as { sessionFootprint?: (id: string) => Promise<{ footprint: unknown; subagentCount: number }> } | undefined;
    if (!runtime || typeof runtime.sessionFootprint !== "function") {
      prevAgentRef.current = activeAgentId;
      return;
    }
    const immediate = prevAgentRef.current !== activeAgentId;
    prevAgentRef.current = activeAgentId;
    let cancelled = false;
    let followUpTimer: ReturnType<typeof setTimeout> | undefined;
    const fetchOnce = async () => {
      try {
        const res = await runtime.sessionFootprint!(activeAgentId);
        const parsed = parseSessionFootprint(res.footprint);
        if (!cancelled) {
          setState({
            agentId: activeAgentId,
            footprint: parsed,
            subagentCount: res.subagentCount,
            unavailable: false,
          });
        }
      } catch {
        if (!cancelled) {
          setState((prev) =>
            prev.agentId === activeAgentId && prev.footprint
              ? prev
              : { agentId: activeAgentId, footprint: null, subagentCount: 0, unavailable: true },
          );
        }
      }
    };
    const timer = setTimeout(() => {
      void fetchOnce();
      if (!immediate) {
        followUpTimer = setTimeout(() => void fetchOnce(), 1200);
      }
    }, immediate ? 0 : 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (followUpTimer) clearTimeout(followUpTimer);
    };
  }, [host?.config.id, connectionStatus, activeAgentId, activitySig, runtimes]);

  const current = state.agentId === activeAgentId ? state : null;
  const fp = current?.footprint ?? null;
  const subagents = current?.subagentCount ?? 0;

  const kv = (label: string, val: string) => {
    const v = truncate(val, Math.max(3, inner - 6));
    const lMax = Math.max(1, inner - Bun.stringWidth(v) - 1);
    const l = truncate(label, lMax);
    const gap = " ".repeat(Math.max(1, inner - Bun.stringWidth(l) - Bun.stringWidth(v)));
    return (
      <text wrapMode="none">
        <span fg={t.muted}>{l}</span>
        <span>{gap}</span>
        <span fg={t.text}>{v}</span>
      </text>
    );
  };

  const sessionTitle = activeAgent?.title || "Untitled session";
  const subSuffix = subagents > 0 ? ` · +${subagents} subagent${subagents === 1 ? "" : "s"}` : "";
  const subShort = subagents > 0 ? ` +${subagents}` : "";
  const titleMax = Math.max(4, inner - Bun.stringWidth(subSuffix));
  const useFullSub = Bun.stringWidth(subSuffix) + 6 <= inner;
  const shownTitle = truncate(sessionTitle, useFullSub ? titleMax : Math.max(4, inner - Bun.stringWidth(subShort)));
  const shownSub = subagents > 0 ? (useFullSub ? subSuffix : subShort) : "";

  const co2eVal = fp ? (fp.co2eGrams.max === 0 ? "0 g" : co2eRange(fp.co2eGrams)) : "—";
  const energyVal = fp ? (fp.energyKWh.max === 0 ? "0 Wh" : energyRange(fp.energyKWh)) : "—";
  const waterVal = fp ? (!fp.waterLiters || fp.waterLiters.max === 0 ? "0 mL" : waterRange(fp.waterLiters)) : "—";

  return (
    <box
      width={width}
      height={height}
      flexShrink={0}
      flexDirection="column"
      backgroundColor={overlay ? t.overlay : t.panel}
      border
      borderStyle="rounded"
      borderColor={t.border}
      title=" Session footprint "
      titleColor={t.muted}
      paddingLeft={1}
      paddingRight={1}
      onMouseDown={(e) => {
        if (e.button === 0) ui.actions.openModal({ kind: "emissions" });
      }}
    >
      {innerRows >= 5 ? <box height={1} flexShrink={0} /> : null}
      {!host || !activeAgentId ? (
        <text fg={t.subtle} wrapMode="none">{truncate("No active session", inner)}</text>
      ) : current?.unavailable ? (
        <text fg={t.subtle} wrapMode="none">{truncate("Footprint unavailable", inner)}</text>
      ) : !fp ? (
        <text fg={t.subtle} wrapMode="none">{truncate("Loading…", inner)}</text>
      ) : (
        <>
          {innerRows >= 4 ? (
            <text wrapMode="none">
              <span fg={t.text} attributes={TextAttributes.BOLD}>{shownTitle}</span>
              {shownSub ? <span fg={t.subtle}>{shownSub}</span> : null}
            </text>
          ) : null}
          {innerRows >= 6 ? <box height={1} flexShrink={0} /> : null}
          {kv("CO2e", co2eVal)}
          {kv("Energy", energyVal)}
          {innerRows >= 3 ? kv("Water", waterVal) : null}
        </>
      )}
    </box>
  );
}

function HostHeader({ width }: { width: number }) {
  const t = useTheme();
  const host = useActiveHost();
  if (!host) return <text fg={t.muted}>{"—"}</text>;
  const c = host.connection;
  const dot = c.status === "connected" ? t.success : c.status === "connecting" ? t.warning : t.error;
  const version = host.serverVersion ? `v${host.serverVersion}` : c.status === "connected" ? "" : c.status;
  const skew = isVersionSkewed(host.serverVersion);
  const label = truncate(host.config.label, Math.max(4, width - version.length - 5));
  return (
    <text flexShrink={0}>
      {c.status === "connected" ? <span fg={dot}>{"●"}</span> : <SpinnerSpan color={dot} />}
      <span>{" "}</span>
      <span fg={t.text} attributes={TextAttributes.BOLD}>{label}</span>
      <span fg={skew ? t.warning : t.subtle}>{`  ${version}${skew ? " ⚠" : ""}`}</span>
    </text>
  );
}

function Row(props: {
  placed: PlacedRow;
  showGap: boolean;
  width: number;
  isCursor: boolean;
  isSelected: boolean;
  focused: boolean;
  onMouse: (e: MouseEvent) => void;
}) {
  const t = useTheme();
  const { width, isCursor, isSelected, focused } = props;
  const row = props.placed.row;
  const gap = props.showGap ? <box height={1} flexShrink={0} /> : null;

  if (row.kind === "project") {
    const empty = row.sessionCount === 0;
    const caret = empty ? " " : row.collapsed ? "▸" : "▾";
    const roll = row.status && row.status !== "done" ? workspaceStatusGlyph(row.status, t) : null;
    const badge = row.permissions > 0 ? `⚠ ${row.permissions}` : row.collapsed && !empty ? `${row.sessionCount}` : "";
    const labelWidth = Math.max(4, width - 3 - badge.length - (roll?.glyph.trim() ? 2 : 0) - 1);
    const bg = isCursor && focused ? t.element : isSelected ? t.raised : undefined;
    return (
      <>
        {gap}
        <box height={1} flexShrink={0} backgroundColor={bg} onMouseDown={props.onMouse}>
          <text>
            <span fg={isSelected ? t.accent : t.subtle}>{isSelected ? "▌" : " "}</span>
            <span fg={t.subtle}>{`${caret} `}</span>
            <span fg={empty && row.workspaceCount === 0 ? t.subtle : isSelected ? t.text : t.muted} attributes={row.workspaceCount === 0 ? TextAttributes.NONE : TextAttributes.BOLD}>
              {padEnd(truncate(row.label, labelWidth), labelWidth)}
            </span>
            {roll?.glyph.trim() ? (
              row.status === "running" ? <><span>{" "}</span><SpinnerSpan color={roll.color} /></> : <span fg={roll.color}>{` ${roll.glyph}`}</span>
            ) : null}
            <span fg={row.permissions > 0 ? t.warning : t.subtle}>{badge ? ` ${badge}` : ""}</span>
          </text>
        </box>
      </>
    );
  }

  // Session: one indented line under its workspace — active bar, status glyph, title, badge.
  if (row.kind === "session") {
    const g = agentStatusGlyph(row.status, row.requiresAttention || row.pendingPermissions > 0, t);
    const bg = isCursor && focused ? t.element : undefined;
    const badge = row.pendingPermissions > 0
      ? { text: `⚠ ${row.pendingPermissions}`, color: t.warning }
      : row.requiresAttention
        ? { text: "needs you", color: t.warning }
        : row.status === "error"
          ? { text: "error", color: t.error }
          : row.status === "running"
            ? { text: "running", color: t.subtle }
            : null;
    const textWidth = Math.max(4, width - 6 - (badge ? badge.text.length + 1 : 0));
    return (
      <box height={1} flexShrink={0} backgroundColor={bg} onMouseDown={props.onMouse}>
        <text>
          <span fg={row.isActive ? t.accent : t.subtle}>{row.isActive ? "▌" : " "}</span>
          <span>{"  "}</span>
          {row.status === "running" ? <SpinnerSpan color={g.color} /> : <span fg={g.color}>{g.glyph}</span>}
          <span>{" "}</span>
          <span fg={row.hasOpenTab || row.isActive ? t.text : t.muted}>
            {padEnd(truncate(row.label, textWidth), textWidth)}
          </span>
          {badge ? <span fg={badge.color}>{` ${badge.text}`}</span> : null}
        </text>
      </box>
    );
  }

  // Workspace: two lines (title, then branch/agents), the selected one as a filled block with an accent bar.
  const st = workspaceStatusGlyph(row.status, t);
  const glyph = row.status === "done" ? { glyph: "○", color: t.subtle } : st;
  const bg = isCursor && focused ? t.element : isSelected ? t.raised : undefined;
  const bar = isSelected ? "▌" : " ";
  const agents = row.agents.total === 0 ? "no agents" : `${row.agents.total} agent${row.agents.total === 1 ? "" : "s"}`;
  const meta = [row.branch ? `⑂ ${row.branch}` : row.isWorktree ? "worktree" : null, agents].filter(Boolean).join(" · ");
  const warn = row.agents.permissions > 0 ? `⚠ ${row.agents.permissions} waiting` : "";
  const textWidth = Math.max(4, width - 4);
  return (
    <box flexDirection="column" flexShrink={0} backgroundColor={bg} onMouseDown={props.onMouse}>
      <text>
        <span fg={t.accent}>{bar}</span>
        <span>{" "}</span>
        {row.status === "running" ? <SpinnerSpan color={glyph.color} /> : <span fg={glyph.color}>{glyph.glyph}</span>}
        <span>{" "}</span>
        <span fg={isSelected ? t.text : t.muted} attributes={isSelected ? TextAttributes.BOLD : TextAttributes.NONE}>
          {padEnd(truncate(row.label, textWidth), textWidth)}
        </span>
      </text>
      <text>
        <span fg={t.accent}>{bar}</span>
        <span>{"   "}</span>
        {warn ? (
          <span fg={t.warning}>{truncate(warn, textWidth)}</span>
        ) : (
          <span fg={t.subtle}>{padEnd(truncate(meta, textWidth), textWidth)}</span>
        )}
      </text>
    </box>
  );
}
