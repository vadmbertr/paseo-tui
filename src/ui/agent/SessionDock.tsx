import { runningAgentShells } from "../../paseo/agent-shell-runs";
/**
 * The bottom dock (OpenCode v2's composer dock): it takes the prompt's key focus
 * while open and shows Subagents, Shell (`!` runs) and Terminals. Rendered in place
 * of the Composer; the draft stays in the store, Esc/↑ hands keys back to the prompt.
 */
import { TextAttributes } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useEffect, useState } from "react";
import { childIsActive, visibleChildren } from "../../paseo/session-family";
import { killShellRun } from "../../paseo/shell";
import { useApp, useSession, useUi } from "../../stores/context";
import { DOCK_TABS, tabsKey, type DockTab } from "../../stores/ui";
import { useTheme } from "../../theme/theme";
import { truncate } from "../text";
import { relativeTime } from "../time";
import { agentStatusGlyph } from "../status";
import { openTab } from "../workspace/tabs-model";

const MIN_ROWS = 8;
const MAX_ROWS = 14;

export function SessionDock({ hostId, workspaceId, agentId, width, onHeight }: {
  hostId: string;
  workspaceId: string;
  agentId: string;
  width: number;
  onHeight?: (h: number) => void;
}) {
  const t = useTheme();
  const dims = useTerminalDimensions();
  const { ui, store, runtimes } = useApp();
  // When the dock closes it unmounts; React renders once more first, so compute against a
  // neutral dock for that pass and skip the output after the hooks below.
  const dock = useUi((s) => s.dock) ?? { tab: "subagents" as const, selected: 0, activeOnly: false };
  const shellRuns = useUi((s) => s.shellRuns);
  const host = useSession((s) => s.hosts[hostId]);
  const tabs = useUi((s) => s.tabs[tabsKey(hostId, workspaceId)]);
  const [terminals, setTerminals] = useState<{ id: string; name: string }[]>([]);
  const runtime = runtimes.get(hostId);

  const origin = dock.originAgentId ? host?.agents[dock.originAgentId] : undefined;
  const children = visibleChildren(host, origin?.workspaceId === workspaceId ? origin.id : agentId);
  const timelines = useSession((s) => s.timelines);
  const localRuns = shellRuns.filter((r) => !r.hostId || (r.hostId === hostId && r.workspaceId === workspaceId));
  const runs = [...runningAgentShells(timelines, host, agentId), ...localRuns.reverse()];
  // The workspace's PTYs, minus the one-shot `!` command terminals.
  const ptys = terminals.filter((x) => !localRuns.some((r) => r.id === x.id));
  const listed = dock.tab === "subagents"
    ? dock.activeOnly ? children.filter(childIsActive) : children
    : dock.tab === "shell" ? runs : [...ptys, { id: "+", name: "+ New terminal" }];
  const rows = listed.length;
  const selected = Math.min(dock.selected, Math.max(0, rows - 1));
  const row = listed[selected];

  useEffect(() => {
    if (dock.tab !== "terminals" || !runtime) return;
    let alive = true;
    runtime.api.workspaces.ref(workspaceId).terminals.list()
      .then((r) => { if (alive) setTerminals(r.entries); })
      .catch(() => { if (alive) setTerminals([]); });
    return () => { alive = false; };
  }, [dock.tab, workspaceId, runtime, shellRuns.length]);

  /** The dock only acts while it is actually open. */
  const open = () => ui.getState().dock !== null;

  /** Closes the dock; after visiting a child via Enter, hands control back to the parent session. */
  const close = () => {
    const origin = dock.originAgentId;
    ui.actions.closeDock();
    if (origin && tabs?.active && tabs.active !== origin && tabs.tabs.includes(origin)) {
      ui.actions.updateTabs(tabsKey(hostId, workspaceId), (s) => openTab(s, origin));
    }
    ui.actions.setFocus("composer");
  };

  const cycle = (dir: 1 | -1) => {
    // Subagents: ←/→ cycle the highlighted sibling, stepping past either end moves to the next tab.
    if (dock.tab === "subagents" && rows > 1 && selected + dir >= 0 && selected + dir < rows) {
      ui.actions.setDock({ selected: selected + dir });
      return;
    }
    const next = DOCK_TABS[(DOCK_TABS.indexOf(dock.tab) + dir + DOCK_TABS.length) % DOCK_TABS.length]!;
    ui.actions.setDock({ tab: next, selected: 0 });
  };

  const openChild = (id: string) => {
    ui.actions.updateTabs(tabsKey(hostId, workspaceId), (s) => openTab(s, id, { after: "active" }));
    ui.actions.setDiffPath(null);
    ui.actions.setFilePath(null);
    ui.actions.setPickerOpen(false);
    ui.actions.setFocus("composer");
  };

  useKeyboard((k) => {
    if (!open() || ui.getState().modal) return;
    if (k.name === "escape" || (k.ctrl && k.name === "c")) {
      k.preventDefault();
      return close();
    }
    if (k.name === "left") {
      k.preventDefault();
      return cycle(-1);
    }
    if (k.name === "right") {
      k.preventDefault();
      return cycle(1);
    }
    if (k.name === "up") {
      k.preventDefault();
      if (selected > 0) ui.actions.setDock({ selected: selected - 1 });
      else close();
      return;
    }
    if (k.name === "down") {
      k.preventDefault();
      if (selected < rows - 1) ui.actions.setDock({ selected: selected + 1 });
      return;
    }
    if (k.ctrl && k.name === "a" && dock.tab === "subagents") {
      k.preventDefault();
      ui.actions.setDock({ activeOnly: !dock.activeOnly, selected: 0 });
      return;
    }
    if (k.ctrl && k.name === "d") {
      k.preventDefault();
      if (!runtime || !row) return;
      if (dock.tab === "subagents" && "status" in row && row.status === "running") {
        void runtime.cancel(row.id).catch(() => {});
      } else if (dock.tab === "shell" && "command" in row && !row.source && row.status === "running") {
        void killShellRun(ui, runtime, row.id).catch(() => {});
      }
      return;
    }
    if (k.name === "return" || k.name === "enter" || k.name === "kpenter") {
      k.preventDefault();
      if (dock.tab === "subagents" && row) return openChild(row.id);
      if (dock.tab === "shell" && row && "command" in row) {
        if (row.status === "running" && !row.source) return ui.actions.toast("Still running — ctrl+d kills it");
        return ui.actions.openModal({ kind: "info", title: row.source ? row.source + " · " + row.command : "! " + row.command, body: row.output || "(no output)" });
      }
      // Terminals tab: a PTY row focuses the right pane; "+ New terminal" attaches a fresh one.
      const term = row as { id: string; name: string };
      if (term?.id === "+") {
        runtime?.dropShell(workspaceId);
        ui.actions.bumpShellEpoch();
      }
      ui.actions.closeDock();
      if (!ui.getState().terminalOpen) ui.actions.toggleTerminal();
      else ui.actions.setFocus("terminal");
    }
  });

  const labels: Record<DockTab, string> = { subagents: "Subagents", shell: "Shell", terminals: "Terminals" };
  const hints = dock.tab === "subagents"
    ? `${dock.activeOnly ? "filtered" : "all"} · ctrl+a filter · ctrl+d interrupt`
    : dock.tab === "shell" ? "⏎ output · ctrl+d kill" : "⏎ open";
  const maxRows = Math.max(4, Math.min(MAX_ROWS, Math.min(dims.height - 6, Math.floor(dims.height * 0.4))));
  const minRows = Math.min(MIN_ROWS, maxRows);
  const bodyHeight = Math.max(minRows, Math.min(maxRows, rows));
  const start = Math.max(0, Math.min(selected - bodyHeight + 1, Math.max(0, rows - bodyHeight)));
  const height = bodyHeight + 5; // tab row, spacer, body, footer, borders
  useEffect(() => { onHeight?.(height); }, [height, onHeight]);

  if (!open()) return null;

  return (
    <box border borderStyle="rounded" borderColor={t.accent} flexDirection="column" height={height} flexShrink={0}
      paddingLeft={1} paddingRight={1}>
      <box height={1} flexDirection="row" flexShrink={0}>
        {DOCK_TABS.map((tab, i) => (
          <text key={tab} wrapMode="none" attributes={dock.tab === tab ? TextAttributes.BOLD : undefined}>
            {i > 0 ? <span fg={t.border}>{" │ "}</span> : null}
            <span fg={dock.tab === tab ? t.accent : t.subtle}>{labels[tab]}</span>
          </text>
        ))}
        <box flexGrow={1} />
        <text fg={t.subtle} wrapMode="none">{truncate("←→ tab · ↑↓ pick · Esc close", Math.max(0, width - 34))}</text>
      </box>
      <box height={1} flexShrink={0} />
      {rows === 0 ? (
        <box flexGrow={1}>
          <text fg={t.subtle} wrapMode="none">
            {dock.tab === "subagents" ? "No subagents." : dock.tab === "shell" ? "No shell runs — type ! in the prompt." : "No terminals."}
          </text>
        </box>
      ) : (
        <box flexDirection="column" flexGrow={1} overflow="hidden">
          {listed.slice(start, start + bodyHeight).map((row, i) => {
            const sel = start + i === selected;
            if (dock.tab === "subagents") {
              const a = row as (typeof children)[number];
              const waiting = !!a.pendingPermissions?.length;
              const glyph = agentStatusGlyph(a.status, waiting || !!a.requiresAttention, t);
              return (
                <box key={a.id} height={1} backgroundColor={sel ? t.element : undefined}>
                  <text wrapMode="none">
                    <span fg={sel ? t.accent : t.subtle}>{sel ? "▌" : " "}</span>
                    <span fg={glyph.color}>{glyph.glyph}</span>
                    <span fg={sel ? t.text : t.muted}>{` ${truncate(a.title || "Untitled subagent", Math.max(8, width - 20))}`}</span>
                    <span fg={t.subtle}>{`  ${a.status}${waiting ? " · waiting" : ""} · ${relativeTime(a.updatedAt)}`}</span>
                  </text>
                </box>
              );
            }
            if (dock.tab === "shell") {
              const r = row as (typeof runs)[number];
              return (
                <box key={r.id} height={1} backgroundColor={sel ? t.element : undefined}>
                  <text wrapMode="none">
                    <span fg={sel ? t.accent : t.subtle}>{sel ? "▌" : " "}</span>
                    <span fg={r.status === "running" ? t.info : r.status === "error" ? t.error : t.subtle}>
                      {r.status === "running" ? "●" : r.status === "error" ? "✗" : "○"}
                    </span>
                    <span fg={sel ? t.text : t.muted}>{` ${truncate(r.source ? r.source + " · " + r.command : "! " + r.command, Math.max(8, width - 12))}`}</span>
                    <span fg={t.subtle}>{`  ${r.status === "running" ? "running" : relativeTime(new Date(r.startedAt).toISOString())}`}</span>
                  </text>
                </box>
              );
            }
            const isNew = (row as { id: string }).id === "+";
            return (
              <box key={(row as { id: string }).id} height={1} backgroundColor={sel ? t.element : undefined}>
                <text wrapMode="none">
                  <span fg={sel ? t.accent : t.subtle}>{sel ? "▌" : " "}</span>
                  <span fg={isNew ? t.accent : t.muted}>{isNew ? "+" : "›"}</span>
                  <span fg={sel ? t.text : t.muted}>{` ${truncate((row as { name: string }).name || "terminal", Math.max(8, width - 6))}`}</span>
                </text>
              </box>
            );
          })}
        </box>
      )}
      <box height={1} flexShrink={0}>
        <text fg={t.subtle} wrapMode="none">{hints}</text>
      </box>
    </box>
  );
}
