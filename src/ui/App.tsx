// Modified by Paseo Box: render the emissions overlay in the modal layer.
import { useRenderer, useTerminalDimensions } from "@opentui/react";
import { RGBA } from "@opentui/core";
import { useEffect, useRef, useState } from "react";
import { deleteAgentTree } from "../paseo/delete-agent-tree";
import { usePromptQueueDrainer } from "../paseo/prompt-queue";
import { useApp, useSession, useSettings, useUi } from "../stores/context";
import { tabsKey, type Modal } from "../stores/ui";
import { useTheme } from "../theme/theme";
import { ErrorBoundary } from "./ErrorBoundary";
import { ExplorerPanel, PANEL_MIN_TERM_WIDTH, panelWidth } from "./explorer/ExplorerPanel";
import { AddFolderModal } from "./modals/AddFolderModal";
import { ArchiveWorkspaceModal } from "./modals/ArchiveWorkspaceModal";
import { EmissionsModal } from "./modals/EmissionsModal";
import { AddHostModal, EditHostModal, HostsModal } from "./modals/HostsModals";
import { NewAgentModal } from "./modals/NewAgentModal";
import { PermissionsModal } from "./modals/PermissionsModal";
import { SettingsModal } from "./modals/SettingsModal";
import { ThemePickerModal } from "./modals/simple";
import { ConfirmModal, HelpModal, InfoModal, ModeModal, ModelModal, PaletteModal, RenameModal, AgentsModal, ThinkingModal } from "./modals/simple";
import { SidebarMenu } from "./sidebar/ContextMenu";
import { Sidebar, sidebarWidth } from "./sidebar/Sidebar";
import { pendingRequests } from "./agent/InlinePrompt";
import { StatusBar } from "./StatusBar";
import { Toaster } from "./Toaster";
import { useSelectedWorkspace } from "./workspace/use-workspace";
import { closeTab } from "./workspace/tabs-model";
import { WorkspacePane } from "./workspace/WorkspacePane";
import { TerminalPane } from "./workspace/TerminalPane";

const SIDEBAR_SIZES = { narrow: 28, normal: 38, wide: 48 } as const;
const MAIN_MIN = 20;
const TERMINAL_MIN = 20;
/** Dock the workspace tree only when the left pane is at least this wide; below it, Ctrl+B opens the overlay drawer. */
export const SIDEBAR_DOCK_MIN = 100;
const clampWidth = (width: number, min: number, max: number) => Math.min(Math.max(width, min), max);

const DIVIDER_BAR = {
  topLeft: "", bottomLeft: "", topRight: "", bottomRight: "", horizontal: " ",
  vertical: "┃", topT: "", bottomT: "", leftT: "", rightT: "", cross: "",
};

function Divider({ name, width, min, max, grow, onResize }: {
  name: string; width: number; min: number; max: number; grow: 1 | -1; onResize: (width: number) => void;
}) {
  const t = useTheme();
  const { ui } = useApp();
  const renderer = useRenderer();
  const start = useRef<{ x: number; width: number; min: number; max: number } | null>(null);
  const hoveredRef = useRef(false);
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const finish = () => {
    start.current = null;
    setDragging(false);
    if (!hoveredRef.current) renderer.setMousePointer("default");
  };
  useEffect(() => {
    return () => {
      if (hoveredRef.current || start.current) renderer.setMousePointer("default");
    };
  }, [renderer]);
  return <box id={`resize-${name}`} width={1} height="100%" flexShrink={0}
    border={["left"]} customBorderChars={DIVIDER_BAR} borderColor={dragging || hovered ? t.accent : t.border}
    onMouseOver={() => {
      if (ui.getState().modal) return;
      hoveredRef.current = true;
      setHovered(true);
      renderer.setMousePointer("ew-resize");
    }}
    onMouseOut={() => {
      hoveredRef.current = false;
      setHovered(false);
      if (!start.current) renderer.setMousePointer("default");
    }}
    onMouseDown={(event) => {
      if (event.button !== 0 || ui.getState().modal) return;
      event.stopPropagation();
      start.current = { x: event.x, width, min, max };
      renderer.setMousePointer("ew-resize");
    }}
    onMouseDrag={(event) => {
      const drag = start.current;
      if (!drag || ui.getState().modal) return;
      setDragging(true);
      renderer.setMousePointer("ew-resize");
      onResize(clampWidth(drag.width + grow * (event.x - drag.x), drag.min, drag.max));
    }}
    onMouseUp={finish}
    onMouseDragEnd={finish} />;
}

export function App() {
  const { ui, store, runtimes } = useApp();
  const t = useTheme();
  const { width, height } = useTerminalDimensions();
  const sidebarVisible = useUi((s) => s.sidebarVisible);
  const panelOpen = useUi((s) => s.panelOpen);
  const terminalOpen = useUi((s) => s.terminalOpen);
  const statusBarHidden = useUi((s) => s.focus === "composer" && !s.modal && !s.dock);
  const size = useSettings((s) => s.settings.sidebar);
  const panelSide = useSettings((s) => s.settings.panelSide);
  const { hostId, workspaceId, tabs } = useSelectedWorkspace();
  const [sidebarWidthOverride, setSidebarWidth] = useState<number>();
  const [explorerWidthOverride, setExplorerWidth] = useState<number>();
  const [terminalWidthOverride, setTerminalWidth] = useState<number>();

  usePermissionToasts(tabs.active);
  usePromptQueueDrainer(ui, store, runtimes);

  const bodyHeight = Math.max(3, height - (statusBarHidden ? 0 : 1));
  const explorerMin = panelWidth(PANEL_MIN_TERM_WIDTH);
  useEffect(() => {
    ui.actions.setNarrowLayout(width < SIDEBAR_DOCK_MIN);
  }, [width]);
  const layoutChat = (available: number) => {
    const sbWidth = Math.min(SIDEBAR_SIZES[size], sidebarWidth(available) + (SIDEBAR_SIZES[size] - 38));
    const showSidebar = sidebarVisible && available >= SIDEBAR_DOCK_MIN;
    const showPanel = panelOpen && !!hostId && !!workspaceId && available >= PANEL_MIN_TERM_WIDTH;
    const leftBudget = available - MAIN_MIN - Number(showSidebar) - Number(showPanel);
    const sidebarCols = showSidebar ? clampWidth(sidebarWidthOverride ?? sbWidth, SIDEBAR_SIZES.narrow, Math.max(SIDEBAR_SIZES.narrow, leftBudget - (showPanel ? explorerMin : 0))) : 0;
    const panelCols = showPanel ? clampWidth(explorerWidthOverride ?? panelWidth(available), explorerMin, leftBudget - sidebarCols) : 0;
    const mainCols = available - sidebarCols - panelCols - Number(showSidebar) - Number(showPanel);
    return { showSidebar, showPanel, leftBudget, sidebarCols, panelCols, mainCols };
  };
  const terminalCols = terminalOpen
    ? clampWidth(terminalWidthOverride ?? Math.floor(layoutChat(width).mainCols / 2), TERMINAL_MIN, Math.max(0, width - MAIN_MIN - 1))
    : 0;
  const leftWidth = width - terminalCols - Number(terminalCols > 0);
  const { showSidebar, showPanel, leftBudget, sidebarCols, panelCols, mainCols } = layoutChat(leftWidth);
  const mainPaneRegion = {
    left: panelSide === "left" && showPanel ? panelCols + 1 : 0,
    width: Math.max(1, mainCols),
    height: bodyHeight,
  };
  const panelDivider = showPanel ? (
    <Divider name="explorer" width={panelCols} min={explorerMin} max={leftBudget - sidebarCols}
      grow={panelSide === "left" ? 1 : -1} onResize={setExplorerWidth} />
  ) : null;
  const panel = showPanel && hostId && workspaceId ? (
    <ErrorBoundary label="Panel" resetKey={`${hostId}:${workspaceId}`}>
      <ExplorerPanel hostId={hostId} workspaceId={workspaceId} width={panelCols} height={bodyHeight} />
    </ErrorBoundary>
  ) : null;
  return (
    <box flexDirection="column" width={width} height={height} backgroundColor={t.bg}>
      <box flexDirection="row" height={bodyHeight}>
        <box flexDirection="row" width={leftWidth} flexShrink={0} overflow="hidden" onMouseDown={() => {
          if (ui.getState().focus === "terminal") ui.actions.setFocus("main");
        }}>
          {panelSide === "left" ? panel : null}
          {panelSide === "left" ? panelDivider : null}
          <ErrorBoundary label="Main pane" resetKey={`${hostId}:${workspaceId}:${tabs.active}`}>
            <WorkspacePane width={Math.max(1, mainCols)} height={bodyHeight} />
          </ErrorBoundary>
          {/* The workspace tree docks on the right: dragging left widens it. */}
          {showSidebar ? <Divider name="sidebar" width={sidebarCols} min={SIDEBAR_SIZES.narrow} max={leftBudget - panelCols} grow={-1} onResize={setSidebarWidth} /> : null}
          {sidebarCols ? <Sidebar height={bodyHeight} width={sidebarCols} /> : null}
          {panelSide === "right" ? panelDivider : null}
          {panelSide === "right" ? panel : null}
        </box>
        {terminalCols > 0 ? (
          <>
            <Divider name="terminal" width={terminalCols} min={Math.min(TERMINAL_MIN, terminalCols)}
              max={width - 1 - (showPanel ? PANEL_MIN_TERM_WIDTH : MAIN_MIN + (showSidebar ? sidebarCols + 1 : 0))}
              grow={-1} onResize={setTerminalWidth} />
            <ErrorBoundary label="Terminal" resetKey={`${hostId}:${workspaceId}`}>
              <TerminalPane key={`${hostId}:${workspaceId}`} hostId={hostId} workspaceId={workspaceId} width={terminalCols} height={bodyHeight} />
            </ErrorBoundary>
          </>
        ) : null}
      </box>
      <StatusBar />
      <ErrorBoundary label="Dialog">
        <ModalLayer mainRegion={mainPaneRegion} />
      </ErrorBoundary>
      <Toaster />
    </box>
  );
}

/** Narrow-terminal drawer: the same <Sidebar> as a right-edge overlay; a click outside closes it. */
function WorkspaceTreeOverlay() {
  const { ui, store } = useApp();
  const { width, height } = useTerminalDimensions();
  const drawerWidth = Math.min(42, Math.max(28, width - 8));
  const close = () => {
    ui.actions.closeModal();
    ui.actions.setFocus(ui.getState().pickerOpen ? "main" : "composer");
  };
  return (
    <>
      <box position="absolute" left={0} top={0} width={width} height={height} zIndex={99} backgroundColor={RGBA.fromInts(0, 0, 0, 70)} onMouseDown={close} />
      <box position="absolute" left={Math.max(0, width - drawerWidth)} top={0} width={drawerWidth} height={Math.max(3, height - 1)} zIndex={100}>
        <Sidebar height={Math.max(3, height - 1)} width={drawerWidth} overlay onClose={close} />
      </box>
    </>
  );
}

function ModalLayer({ mainRegion }: { mainRegion: { left: number; width: number; height: number } }) {
  const modal = useUi((s) => s.modal);
  const confirm = useConfirmAction();
  if (!modal) return null;
  switch (modal.kind) {
    case "workspaceTree":
      return <WorkspaceTreeOverlay />;
    case "palette":
      return <PaletteModal />;
    case "help":
      return <HelpModal />;
    case "emissions":
      return <EmissionsModal region={mainRegion} />;
    case "newAgent":
      return <NewAgentModal target={modal.target} />;
    case "permissions":
      return <PermissionsModal />;
    case "hosts":
      return <HostsModal />;
    case "addHost":
      return <AddHostModal />;
    case "editHost":
      return <EditHostModal hostId={modal.id} label={modal.label} />;
    case "addFolder":
      return <AddFolderModal thenAgent={modal.thenAgent} initialPath={modal.initialPath} />;
    case "archiveWorkspace":
      return <ArchiveWorkspaceModal />;
    case "removeProject":
      return <ArchiveWorkspaceModal projects />;
    case "settings":
      return <SettingsModal initialSection={modal.section} />;
    case "theme":
      return <ThemePickerModal />;
    case "sidebarMenu":
      return <SidebarMenu hostId={modal.hostId} target={modal.target} x={modal.x} y={modal.y} />;
    case "mode":
      return <ModeModal />;
    case "model":
      return <ModelModal />;
    case "thinking":
      return <ThinkingModal />;
    case "agents":
      return <AgentsModal />;
    case "subagents":
      return <AgentsModal subagents />;
    case "info":
      return <InfoModal title={modal.title} body={modal.body} />;
    case "rename":
      return <RenameModal agentId={modal.agentId} current={modal.current} />;
    case "confirm":
      return <ConfirmModal title={modal.title} body={modal.body} confirmLabel={modal.confirmLabel} onConfirm={() => confirm(modal)} />;
  }
}

/** What a confirmed action does. */
function useConfirmAction() {
  const { ui, store, runtimes } = useApp();
  const forgetWorkspace = (hostId: string, workspaceId: string) => {
    if (store.getState().activeHostId === hostId && ui.getState().selectedWorkspace[hostId] === workspaceId) {
      ui.actions.setDiffPath(null);
      ui.actions.setFilePath(null);
      ui.actions.setFocus(ui.getState().sidebarVisible ? "sidebar" : "main");
    }
    ui.actions.forgetWorkspace(hostId, workspaceId);
  };
  return async (modal: Extract<Modal, { kind: "confirm" }>) => {
    try {
      if (modal.action === "agent.archive") {
        const agentId = modal.payload as string;
        const hostId = store.getState().activeHostId!;
        await runtimes.get(hostId)!.archive(agentId);
        const ws = ui.getState().selectedWorkspace[hostId];
        if (ws) ui.actions.updateTabs(tabsKey(hostId, ws), (s) => closeTab(s, agentId));
        ui.actions.toast("Session archived", "success");
      } else if (modal.action === "agent.delete") {
        const agentId = modal.payload as string;
        const hostId = store.getState().activeHostId;
        if (!hostId) throw new Error("Host unavailable");
        await deleteAgentTree(store, runtimes, hostId, agentId, (target) => {
          if (target.workspaceId) ui.actions.updateTabs(tabsKey(target.hostId, target.workspaceId), (s) => closeTab(s, target.agentId));
        });
        ui.actions.toast("Session deleted", "success");
      } else if (modal.action === "host.remove") {
        await runtimes.removeHost(modal.payload as string);
        ui.actions.toast("Host removed", "success");
      } else if (modal.action === "workspace.archive") {
        const { hostId, workspaceId } = modal.payload as { hostId: string; workspaceId: string };
        const runtime = runtimes.get(hostId);
        if (!runtime) throw new Error("Host unavailable");
        await runtime.archiveWorkspace(workspaceId);
        forgetWorkspace(hostId, workspaceId);
        ui.actions.toast("Workspace archived", "success");
      } else if (modal.action === "project.remove") {
        const { hostId, projectId } = modal.payload as { hostId: string; projectId: string };
        const runtime = runtimes.get(hostId);
        if (!runtime) throw new Error("Host unavailable");
        for (const id of await runtime.removeProject(projectId)) forgetWorkspace(hostId, id);
        ui.actions.toast("Project removed", "success");
      } else if (modal.action === "workspace.pr") {
        const [hostId, workspaceId] = String(modal.payload).split(":");
        if (!hostId || !workspaceId) throw new Error("No workspace selected");
        const res = await runtimes.get(hostId)!.createPr(workspaceId);
        ui.actions.toast(res.number ? `Pull request #${res.number} created` : "Pull request created", "success", 8000);
        if (res.url) ui.actions.toast(res.url, "info", 15000);
        await runtimes.get(hostId)!.loadChanges(workspaceId, { pr: true });
      }
    } catch (err) {
      ui.actions.toast(err instanceof Error ? err.message : String(err), "error", 6000);
    }
  };
}

/** True for structured questions or ACP multi-option choosers (>= 2 allow actions). */
export function isInteractiveQuestionRequest(request: { kind?: string; actions?: { behavior?: string }[] }): boolean {
  if (request.kind === "question") return true;
  return (request.actions?.filter((a) => a.behavior === "allow").length ?? 0) >= 2;
}

/** Auto-opens the floating modal for fresh active questions/choosers and toasts everything else. */
function usePermissionToasts(activeAgentId: string | null) {
  const { ui } = useApp();
  const hostId = useSession((s) => s.activeHostId);
  const host = useSession((s) => (hostId ? s.hosts[hostId] : undefined));
  const agents = host?.agents;
  const seen = useRef<Set<string> | null>(null);
  const autoOpened = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!agents) return;
    const waiting = Object.values(agents).flatMap((a) =>
      (a.pendingPermissions ?? []).map((p) => {
        const req = p as { id: string; kind?: string; actions?: { behavior?: string }[] };
        return { id: `${a.id}:${req.id}`, req, agent: a.title || "A session" };
      }),
    );
    const liveKeys = new Set(waiting.map((w) => w.id));
    for (const k of autoOpened.current) if (!liveKeys.has(k)) autoOpened.current.delete(k);
    if (seen.current === null) {
      seen.current = new Set(liveKeys); // don't toast or auto-open what was already pending at startup
      for (const k of liveKeys) autoOpened.current.add(k);
      return;
    }
    const fresh = waiting.filter((w) => !seen.current!.has(w.id));
    for (const w of fresh) seen.current.add(w.id);

    let openedKey: string | null = null;
    const toOpen = pendingRequests(host, activeAgentId ?? undefined).find((p) => {
      const key = `${p.agentId}:${p.request.id}`;
      return !autoOpened.current.has(key) && isInteractiveQuestionRequest(p.request);
    });
    if (toOpen && ui.getState().modal === null) {
      openedKey = `${toOpen.agentId}:${toOpen.request.id}`;
      autoOpened.current.add(openedKey);
      ui.actions.openModal({ kind: "permissions", agentId: toOpen.agentId, requestId: toOpen.request.id });
    }

    const toToast = fresh.filter((w) => w.id !== openedKey);
    const asks = toToast.find((w) => isInteractiveQuestionRequest(w.req));
    if (asks) ui.actions.toast(`${asks.agent} asks a question · ctrl+x p to answer`, "info", 8000);
    else if (toToast.length) ui.actions.toast("Permission needed · ctrl+x p to review", "info", 6000);
  }, [host, agents, activeAgentId]);
}
