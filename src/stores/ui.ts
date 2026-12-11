// Modified by Paseo Box: add the emissions modal kind.
import { createStore } from "zustand/vanilla";
import * as T from "../ui/workspace/tabs-model";
import { pushHistory } from "../ui/agent/history";

/** Where a new agent should run: a workspace that may not be selected (or even loaded) yet. */
export interface AgentTarget {
  hostId: string;
  workspaceId: string;
  cwd: string;
  /** Shown in the dialog's title; the folder's name. */
  label: string;
}

export type FocusArea = "sidebar" | "panel" | "main" | "composer" | "terminal";

/** Tabs of the bottom session dock (OpenCode v2's composer dock). */
export type DockTab = "subagents" | "shell" | "terminals";
export const DOCK_TABS: DockTab[] = ["subagents", "shell", "terminals"];

export interface DockState {
  tab: DockTab;
  selected: number;
  /** Subagents tab: show only active (running / waiting) children. */
  activeOnly: boolean;
  /** The session the dock was opened from; closing returns to it after visiting a child. */
  originAgentId?: string;
}

/** One `!` shell command run in the workspace, for the dock's Shell tab. */
export interface ShellRun {
  hostId?: string;
  workspaceId?: string;
  source?: string;
  id: string;
  command: string;
  status: "running" | "done" | "error";
  output: string;
  startedAt: number;
}

/** Tabs of the right-hand panel: the file tree, the changes (as per the PR), the PR itself. */
export type PanelTab = "files" | "changes" | "pr";
export const PANEL_TABS: PanelTab[] = ["files", "changes", "pr"];

/** What a sidebar row's context menu is about. */
export type SidebarMenuTarget =
  | { kind: "workspace"; workspaceId: string }
  | { kind: "project"; projectId: string }
  | { kind: "session"; workspaceId: string; agentId: string };

/** At most one modal is open; it owns all keyboard input while open. */
export type Modal =
  | { kind: "palette" }
  | { kind: "help" }
  | { kind: "workspaceTree" }
  | { kind: "emissions" }
  | { kind: "newAgent"; target?: AgentTarget }
  | { kind: "permissions"; agentId?: string; requestId?: string }
  | { kind: "hosts" }
  | { kind: "addHost" }
  | { kind: "editHost"; id: string; label: string }
  | { kind: "addFolder"; thenAgent?: boolean; initialPath?: string }
  | { kind: "archiveWorkspace" }
  | { kind: "removeProject" }
  | { kind: "settings"; section?: string }
  | { kind: "theme" }
  | { kind: "sidebarMenu"; hostId: string; target: SidebarMenuTarget; /** Screen cell the menu opens at. */ x: number; y: number }
  | { kind: "model" }
  | { kind: "mode" }
  | { kind: "thinking" }
  | { kind: "agents" }
  | { kind: "subagents" }
  | { kind: "info"; title: string; body: string }
  | { kind: "rename"; agentId: string; current: string }
  | { kind: "confirm"; title: string; body: string; confirmLabel: string; action: string; payload?: unknown };

export interface Toast {
  id: number;
  text: string;
  kind: "info" | "success" | "error";
}

export interface UiState {
  focus: FocusArea;
  sidebarVisible: boolean;
  /** Terminal is below the sidebar's docking width, so the tree only shows as the overlay drawer. */
  narrowLayout: boolean;
  /** Collapsed project keys, `${hostId}:${projectId}`. */
  collapsed: Record<string, true>;
  /** Sidebar cursor row key (see sidebar model). */
  cursor: string | null;
  /** Workspace shown in the main pane, per host. */
  selectedWorkspace: Record<string, string | undefined>;
  /** Agent tabs per workspace, keyed by tabsKey(hostId, workspaceId). */
  tabs: Record<string, T.WorkspaceTabs>;
  /** Main pane shows the agent picker instead of the active tab. */
  pickerOpen: boolean;
  modal: Modal | null;
  toasts: Toast[];
  /** Unsent composer text per agent, so switching tabs keeps drafts. */
  drafts: Record<string, string>;
  /** FIFO prompts queued while a session turn is running, keyed by `${hostId}:${agentId}`. */
  queuedPrompts: Record<string, string[]>;
  /** Armed double-Esc interrupt window for a running session. */
  interruptArmed: { key: string; until: number } | null;
  /** Prompts sent from the composer, newest first; Up in an empty box walks them. */
  history: readonly string[];
  /** The Files / Changes / PR panel is showing. */
  panelOpen: boolean;
  terminalOpen: boolean;
  panelTab: PanelTab;
  /** File whose diff replaces the conversation in the main pane. */
  diffPath: string | null;
  /** File whose contents replace the conversation in the main pane. */
  filePath: string | null;
  /** Files tab: show dotfiles (Desktop's eye toggle). */
  showHidden: boolean;
  /** Expanded directories in the Files tab, `${hostId}:${workspaceId}:${path}`. */
  expanded: Record<string, true>;
  /** The bottom dock (Subagents / Shell / Terminals); null when the plain prompt shows. */
  dock: DockState | null;
  /** Recent `!` shell commands, oldest first (the Shell tab lists them newest first). */
  shellRuns: ShellRun[];
  /** Bumped by "+ New terminal" so the right TerminalPane attaches a fresh PTY. */
  shellEpoch: number;
}

export const tabsKey = (hostId: string, workspaceId: string) => `${hostId}:${workspaceId}`;

/** The subset of UI state saved to state.json. */
export type PersistedUi = Pick<UiState, "collapsed" | "selectedWorkspace" | "tabs" | "sidebarVisible" | "history">;

let toastSeq = 0;

export function createUiStore(initial: Partial<PersistedUi> = {}) {
  const store = createStore<UiState>()(() => ({
    focus: "composer",
    sidebarVisible: true,
    narrowLayout: false,
    collapsed: {},
    cursor: null,
    selectedWorkspace: {},
    tabs: {},
    pickerOpen: false,
    modal: null,
    toasts: [],
    drafts: {},
    queuedPrompts: {},
    interruptArmed: null,
    history: [],
    panelOpen: false,
    terminalOpen: false,
    panelTab: "files",
    diffPath: null,
    filePath: null,
    showHidden: true,
    expanded: {},
    dock: null,
    shellRuns: [],
    shellEpoch: 0,
    ...initial,
  }));
  const set = store.setState;
  const actions = {
    setFocus: (focus: FocusArea) => set({ focus }),
    setNarrowLayout: (narrowLayout: boolean) => set((s) => (s.narrowLayout === narrowLayout ? s : { narrowLayout })),
    toggleTerminal: () => set((s) => ({
      terminalOpen: !s.terminalOpen,
      focus: s.terminalOpen ? (s.focus === "terminal" ? "main" : s.focus) : "terminal",
    })),
    closeTerminal: () => set((s) => {
      if (!s.terminalOpen) return s;
      const hasTab = Object.values(s.tabs).some((t) => !!t.active);
      return {
        terminalOpen: false,
        focus: s.focus === "terminal" ? (hasTab ? "composer" : "main") : s.focus,
      };
    }),
    /** Tab order follows the screen: sidebar, then the panel and the main pane in layout order. */
    cycleFocus: (panelSide: "left" | "right" = "right") =>
      set((s) => {
        if (s.focus === "composer") return { focus: "main" };
        const rest: FocusArea[] = !s.panelOpen ? ["main"] : panelSide === "left" ? ["panel", "main"] : ["main", "panel"];
        const order: FocusArea[] = [...(s.sidebarVisible ? (["sidebar"] as const) : []), ...rest, ...(s.terminalOpen ? (["terminal"] as const) : [])];
        const i = Math.max(0, order.indexOf(s.focus));
        return { focus: order[(i + 1) % order.length] ?? "main" };
      }),
    /** Opens or closes the panel; opening focuses it, closing drops any diff/file view. */
    togglePanel: () =>
      set((s) =>
        s.panelOpen
          ? { panelOpen: false, diffPath: null, filePath: null, focus: s.focus === "panel" ? "main" : s.focus }
          : { panelOpen: true, focus: "panel" },
      ),
    /** Shows one tab (opening the panel if needed) and focuses it. */
    openPanel: (panelTab: PanelTab) => set({ panelOpen: true, panelTab, focus: "panel" }),
    setPanelTab: (panelTab: PanelTab) => set({ panelTab }),
    /** The main pane shows one thing at a time: a diff, a file, or the conversation. */
    setDiffPath: (diffPath: string | null) => set((s) => ({ diffPath, filePath: diffPath ? null : s.filePath })),
    setFilePath: (filePath: string | null) => set((s) => ({ filePath, diffPath: filePath ? null : s.diffPath })),
    toggleHidden: () => set((s) => ({ showHidden: !s.showHidden })),
    toggleExpanded: (key: string, expanded?: boolean) =>
      set((s) => {
        const open = !!s.expanded[key];
        const next = expanded ?? !open;
        if (next === open) return s;
        const { [key]: _, ...rest } = s.expanded;
        return { expanded: next ? { ...rest, [key]: true } : rest };
      }),
    openModal: (modal: Modal) => set({ modal }),
    closeModal: () => set({ modal: null }),
    toast: (text: string, kind: Toast["kind"] = "info", ttlMs = 3500) => {
      const id = ++toastSeq;
      set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, kind }] }));
      setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), ttlMs);
    },
    setDraft: (agentKey: string, text: string) =>
      set((s) => {
        if ((s.drafts[agentKey] ?? "") === text) return s;
        const { [agentKey]: _, ...rest } = s.drafts;
        return { drafts: text ? { ...rest, [agentKey]: text } : rest };
      }),
    movePromptState: (from: string, to: string) =>
      set((s) => {
        const { [from]: draft, ...drafts } = s.drafts;
        const { [from]: queue, ...queuedPrompts } = s.queuedPrompts;
        if (draft) drafts[to] = [drafts[to], draft].filter(Boolean).join("\n\n");
        if (queue?.length) queuedPrompts[to] = [...queue, ...(queuedPrompts[to] ?? [])];
        return { drafts, queuedPrompts };
      }),
    enqueuePrompt: (agentKey: string, text: string) =>
      set((s) => ({
        queuedPrompts: { ...s.queuedPrompts, [agentKey]: [...(s.queuedPrompts[agentKey] ?? []), text] },
      })),
    shiftPrompt: (agentKey: string): string | undefined => {
      const cur = store.getState().queuedPrompts[agentKey];
      if (!cur?.length) return undefined;
      const [first, ...rest] = cur;
      set((s) => {
        const { [agentKey]: _, ...others } = s.queuedPrompts;
        return { queuedPrompts: rest.length ? { ...others, [agentKey]: rest } : others };
      });
      return first;
    },
    popAllPrompts: (agentKey: string): string[] => {
      const cur = store.getState().queuedPrompts[agentKey];
      if (!cur?.length) return [];
      set((s) => {
        const { [agentKey]: _, ...others } = s.queuedPrompts;
        return { queuedPrompts: others };
      });
      return cur;
    },
    armInterrupt: (agentKey: string, ttlMs = 4000) => {
      const until = Date.now() + ttlMs;
      set({ interruptArmed: { key: agentKey, until } });
      setTimeout(() => {
        const cur = store.getState().interruptArmed;
        if (cur && cur.key === agentKey && cur.until === until) {
          set({ interruptArmed: null });
        }
      }, ttlMs);
    },
    clearInterruptArm: () => set((s) => (s.interruptArmed ? { interruptArmed: null } : s)),
    recordPrompt: (text: string) =>
      set((s) => {
        const history = pushHistory(s.history, text);
        return history === s.history ? s : { history };
      }),
    /** Wide: dock/undock the right sidebar. Narrow: open/close the workspace-tree overlay drawer. */
    toggleSidebar: (narrow?: boolean) =>
      set((s) => {
        if (narrow) {
          if (s.modal?.kind === "workspaceTree") return { modal: null, focus: "main" };
          return { modal: { kind: "workspaceTree" }, focus: "sidebar" };
        }
        return { sidebarVisible: !s.sidebarVisible, focus: s.sidebarVisible ? "main" : "sidebar" };
      }),
    setCursor: (cursor: string | null) => set({ cursor }),
    toggleCollapsed: (key: string, collapsed?: boolean) =>
      set((s) => {
        const isCollapsed = !!s.collapsed[key];
        const next = collapsed ?? !isCollapsed;
        if (next === isCollapsed) return s;
        const { [key]: _, ...rest } = s.collapsed;
        return { collapsed: next ? { ...rest, [key]: true } : rest };
      }),
    selectWorkspace: (hostId: string, workspaceId: string) =>
      set((s) => ({ selectedWorkspace: { ...s.selectedWorkspace, [hostId]: workspaceId }, pickerOpen: false })),
    forgetWorkspace: (hostId: string, workspaceId: string) =>
      set((s) => {
        const { [tabsKey(hostId, workspaceId)]: _, ...tabs } = s.tabs;
        if (s.selectedWorkspace[hostId] !== workspaceId) return { tabs };
        const { [hostId]: _selected, ...selectedWorkspace } = s.selectedWorkspace;
        return { tabs, selectedWorkspace };
      }),
    /** Applies a pure tab transition to one workspace; no-op transitions don't notify. */
    updateTabs: (key: string, fn: (t: T.WorkspaceTabs) => T.WorkspaceTabs) =>
      set((s) => {
        const prev = s.tabs[key] ?? T.emptyTabs();
        const next = fn(prev);
        if (next === prev) return s;
        return { tabs: { ...s.tabs, [key]: next } };
      }),
    setPickerOpen: (pickerOpen: boolean) => set({ pickerOpen }),
    /** Opens the bottom dock on one tab; the prompt keeps its text and the dock takes keys. */
    openDock: (tab: DockTab = "subagents", originAgentId?: string) =>
      set({ dock: { tab, selected: 0, activeOnly: false, originAgentId } }),
    closeDock: () => set({ dock: null }),
    setDock: (patch: Partial<DockState>) => set((s) => (s.dock ? { dock: { ...s.dock, ...patch } } : s)),
    pushShellRun: (run: ShellRun) => set((s) => ({ shellRuns: [...s.shellRuns, run].slice(-20) })),
    appendShellOutput: (id: string, text: string) =>
      set((s) => ({ shellRuns: s.shellRuns.map((r) => (r.id === id ? { ...r, output: r.output + text } : r)) })),
    patchShellRun: (id: string, patch: Partial<ShellRun>) =>
      set((s) => ({ shellRuns: s.shellRuns.map((r) => (r.id === id ? { ...r, ...patch } : r)) })),
    bumpShellEpoch: () => set((s) => ({ shellEpoch: s.shellEpoch + 1 })),
  };
  return Object.assign(store, { actions });
}

export type UiStore = ReturnType<typeof createUiStore>;
