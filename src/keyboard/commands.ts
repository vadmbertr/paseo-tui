import { isCompacting } from "../paseo/compaction";
import { runningAgentShells } from "../paseo/agent-shell-runs";
import { visibleChildren } from "../paseo/session-family";
// Modified by Paseo Box: register the emissions overlay and its local keys.
/**
 * Every app action is a named command. The palette, the help screen, key handling and
 * user keymaps (settings.keymap) all read this one registry — the Desktop app's
 * action-id pattern, adapted to a terminal.
 *
 * Focus model (OpenCode-style): the composer is always focused while a session is
 * open, so there are NO bare printable-key shortcuts. Everything else is a modifier
 * key or a `leader+…` chord (`ctrl+x`, then one key — see dispatch.ts).
 */
import { isDelegatedAgent } from "@getpaseo/protocol/agent-labels";
import { homedir } from "node:os";
import type { ScrollBoxRenderable } from "@opentui/core";
import type { RuntimeManager } from "../paseo/runtime-manager";
import type { PaseoAgent } from "@getpaseo/client";
import type { SessionStore } from "../stores/session";
import type { SettingsStore } from "../stores/settings";
import { tabsKey, DOCK_TABS, type UiStore } from "../stores/ui";
import { workspaceLabel } from "../ui/sidebar/model";
import { usableProviders } from "../ui/modals/simple";
import { availableAgents, currentAgent, switchAgent } from "../paseo/agents";
import { currentPermissions, permissionLabel, setPermissions } from "../paseo/permissions";
import { handleEscapeInterrupt, isSessionRunning } from "../paseo/prompt-queue";
import { SLASH_COMMANDS } from "../ui/agent/slash";
import { composerHandle } from "../ui/agent/composer-handle";
import { conversationScroll } from "../ui/agent/conversation-handle";
import * as T from "../ui/workspace/tabs-model";

export interface CommandCtx {
  ui: UiStore;
  store: SessionStore;
  runtimes: RuntimeManager;
  settings: SettingsStore;
  quit: () => void;
}

export interface Command {
  id: string;
  title: string;
  group: "General" | "Navigation" | "Workspace" | "Agent" | "Hosts" | "Appearance";
  keys: string[];
  /** Also fires while typing in the composer (only for modifier/escape keys). */
  inComposer?: boolean;
  /** Hidden from the palette (still in help). */
  hidden?: boolean;
  when?: (ctx: CommandCtx) => boolean;
  /** Current value shown in the palette when the command has no key (e.g. the live mode). */
  detail?: (ctx: CommandCtx) => string | undefined;
  /** `spec` is the key spec that matched (e.g. "leader+3" for tab.goto). */
  run: (ctx: CommandCtx, spec?: string) => void | Promise<void>;
}

/** The selected workspace and active agent tab on the active host, read live. */
export function selection(ctx: Pick<CommandCtx, "ui" | "store">) {
  const s = ctx.store.getState();
  const u = ctx.ui.getState();
  const hostId = s.activeHostId;
  const host = hostId ? s.hosts[hostId] : undefined;
  const workspaceId = hostId ? u.selectedWorkspace[hostId] : undefined;
  const workspace = workspaceId ? host?.workspaces[workspaceId] : undefined;
  const tabs = hostId && workspaceId ? u.tabs[tabsKey(hostId, workspaceId)] : undefined;
  const agentId = !u.pickerOpen ? tabs?.active ?? undefined : undefined;
  const agent = agentId ? host?.agents[agentId] : undefined;
  return { hostId, host, workspaceId, workspace, agentId: agent ? agentId : undefined, agent };
}

const hasAgent = (c: CommandCtx) => !!selection(c).agent;

/** The active agent's direct delegated children (Paseo subagents). */
export function subagentsOf(c: Pick<CommandCtx, "ui" | "store">): PaseoAgent[] {
  const { host, agentId } = selection(c);
  return visibleChildren(host, agentId);
}

/** The dock has something to show (subagents or recent `!` shell runs). */
export function dockOpenable(c: Pick<CommandCtx, "ui" | "store">) {
  const { host, hostId, workspaceId, agentId } = selection(c);
  return subagentsOf(c).length > 0 ||
    c.ui.getState().shellRuns.some((r) => !r.hostId || (r.hostId === hostId && r.workspaceId === workspaceId)) ||
    runningAgentShells(c.store.getState().timelines, host, agentId).length > 0;
}

/**
 * Confirm deletion of the active agent or an explicitly picked agent.
 */
export function confirmDeleteAgent(
  c: Pick<CommandCtx, "ui" | "store">,
  agent: Pick<PaseoAgent, "id" | "title"> | undefined = selection(c).agent,
) {
  if (!agent) return;
  c.ui.actions.openModal({
    kind: "confirm",
    title: "Delete session?",
    body: `"${agent.title || "Untitled session"}" will be stopped and permanently deleted along with its subagents at every depth. There is no getting it back — pick "Archive session…" if you might.`,
    confirmLabel: "Delete",
    action: "agent.delete",
    payload: agent.id,
  });
}
export function confirmArchiveAgent(c: Pick<CommandCtx, "ui">, agentId: string, title: string | null | undefined) {
  c.ui.actions.openModal({
    kind: "confirm",
    title: "Archive session?",
    body: `"${title || "Untitled session"}" will be archived and its tab closed. You can still find it in Paseo Desktop.`,
    confirmLabel: "Archive",
    action: "agent.archive",
    payload: agentId,
  });
}

export function confirmArchiveWorkspace(c: Pick<CommandCtx, "ui" | "store">, hostId: string, workspaceId: string) {
  const workspace = c.store.getState().hosts[hostId]?.workspaces[workspaceId];
  if (!workspace || workspace.archivingAt) return;
  c.ui.actions.openModal({
    kind: "confirm",
    title: "Archive workspace?",
    body: `Archive “${workspaceLabel(workspace)}” and its sessions and terminals? ${
      workspace.workspaceKind === "worktree" ? "Paseo may remove its managed worktree." : "Its folder stays on disk."
    }`,
    confirmLabel: "Archive",
    action: "workspace.archive",
    payload: { hostId, workspaceId },
  });
}

export function confirmRemoveProject(c: Pick<CommandCtx, "ui" | "store">, hostId: string, projectId: string) {
  const host = c.store.getState().hosts[hostId];
  const project = host?.projects[projectId];
  if (!project) return;
  c.ui.actions.openModal({
    kind: "confirm",
    title: "Remove project?",
    body: `Remove “${project.projectCustomName || project.projectDisplayName || projectId}” from Paseo? All its workspaces and sessions will be archived and terminals stopped. The project folder stays on disk; Paseo may remove managed worktrees.`,
    confirmLabel: "Remove",
    action: "project.remove",
    payload: { hostId, projectId },
  });
}

const runtimeOf = (c: CommandCtx) => {
  const { hostId } = selection(c);
  return hostId ? c.runtimes.get(hostId) : undefined;
};

async function attempt(ctx: CommandCtx, work: () => Promise<unknown>, ok?: string) {
  try {
    await work();
    if (ok) ctx.ui.actions.toast(ok, "success");
  } catch (err) {
    ctx.ui.actions.toast(err instanceof Error ? err.message : String(err), "error", 6000);
  }
}

/** Runs a composer slash command's body from a chord (compact, undo, export, …). */
const viaSlash = (name: string) => (c: CommandCtx) => {
  const cmd = SLASH_COMMANDS.find((s) => s.name === name);
  if (cmd) return cmd.run(c, "");
};

export function routerEffectiveThinking(agent: PaseoAgent | undefined): string | undefined {
  if (!agent) return undefined;
  if (agent.thinkingOptionId && agent.thinkingOptionId !== "default") return agent.thinkingOptionId;
  if (agent.provider === "router") {
    const metric = agent.sessionMetrics?.find((m) => m.label === "Orchestrator")?.value ?? "";
    const match = /\(([^)]+)\)\s*$/.exec(metric);
    if (match?.[1] && match[1] !== "default") return match[1];
  }
  return undefined;
}

/** Default directory for the start chat before any workspace exists on the host. */
export function defaultStartDirectory(): string {
  try {
    const cwd = process.cwd();
    if (cwd && cwd.startsWith("/")) return cwd;
  } catch {
    // Current directory may be unavailable; fall back to home.
  }
  return homedir();
}

export function hasLiveWorkspaces(
  host: { workspaces: Record<string, { archivingAt?: string | null }> } | null | undefined,
): boolean {
  return !!host && Object.values(host.workspaces).some((w) => !w.archivingAt);
}

/** Creates a session tab right away from `agentDefaults` (defaulting to `router` Orchestrator when available). */
export async function createQuickAgent(
  c: Pick<CommandCtx, "ui" | "store" | "runtimes"> & { settings?: SettingsStore },
  prompt?: string,
  fallbackCwd?: string,
) {
  const { hostId, host, workspaceId: selectedWorkspaceId } = selection(c);
  if (!hostId) {
    c.ui.actions.toast("Select a workspace first", "error");
    return;
  }
  const runtime = c.runtimes.get(hostId);
  if (!runtime) return;
  try {
    let workspaceId = selectedWorkspaceId;
    if (!workspaceId) {
      const cwd = fallbackCwd ?? defaultStartDirectory();
      const existing = Object.values(host?.workspaces ?? {}).find(
        (w) => !w.archivingAt && (w.workspaceDirectory === cwd || w.projectRootPath === cwd),
      );
      if (existing) {
        workspaceId = existing.id;
      } else {
        const opened = await runtime.openFolder(cwd, false);
        workspaceId = opened.id;
      }
      c.ui.actions.selectWorkspace(hostId, workspaceId);
    }
    const d = c.settings?.getState().settings.agentDefaults ?? {};
    const list = usableProviders(await runtime.providers());
    const preferred = d.provider ?? (list.some((p) => p.provider === "router") ? "router" : undefined);
    const provider = list.find((p) => p.provider === preferred) ?? list[0];
    if (!provider) throw new Error("No ready provider on this host");
    const orch = d.orchestratorPrompt ? d.orchestratorModes?.[provider.provider] : undefined;
    const defaultModel = d.model ?? (provider.provider === "router" ? "orchestrator" : undefined);
    const modeId = orch
      ? orch.modeId
      : d.modeId ?? provider.defaultModeId ?? (provider.provider === "router" ? "orchestrator" : provider.modes[0]?.id);
    const handle = await runtime.createAgent({
      workspaceId,
      config: {
        provider: defaultModel ? `${provider.provider}/${defaultModel}` : provider.provider,
        ...(modeId ? { modeId } : {}),
        ...(d.thinkingOptionId ? { thinkingOptionId: d.thinkingOptionId } : {}),
        ...(orch ? { systemPrompt: d.orchestratorPrompt, ...(orch.options ? { options: orch.options } : {}) } : {}),
      },
      ...(prompt ? { prompt } : {}),
    });
    c.ui.actions.updateTabs(tabsKey(hostId, workspaceId), (s) => T.openTab(s, handle.id, { after: "active" }));
    c.ui.actions.setPickerOpen(false);
    c.ui.actions.setFocus("composer");
    c.ui.actions.toast(`Started ${provider.label} session`, "success");
    return handle.id;
  } catch (err) {
    c.ui.actions.toast(err instanceof Error ? err.message : String(err), "error", 6000);
  }
}

// ── Tab commands ────────────────────────────────────────────────────────────────

const withTabs = (c: CommandCtx, fn: (s: T.WorkspaceTabs) => T.WorkspaceTabs) => {
  const { hostId, workspaceId } = selection(c);
  if (!hostId || !workspaceId) return;
  c.ui.actions.updateTabs(tabsKey(hostId, workspaceId), fn);
};

const openTabCount = (c: CommandCtx) => {
  const { hostId, workspaceId } = selection(c);
  return hostId && workspaceId ? (c.ui.getState().tabs[tabsKey(hostId, workspaceId)]?.tabs.length ?? 0) : 0;
};

/** Last tab closed via tab.close, so ctrl+shift+t can bring it back. */
let lastClosedTab: { key: string; agentId: string } | null = null;

// ── Recent models (model.cycle) ─────────────────────────────────────────────────

/** Models set on each agent this app session, MRU first; f2 cycles through them. */
const recentModels = new Map<string, string[]>();
/** Test/UX hook: seed or inspect an agent's recent models. */
export const rememberModel = (agentId: string, model: string) => {
  const list = [model, ...(recentModels.get(agentId) ?? []).filter((m) => m !== model)];
  recentModels.set(agentId, list);
};

// ── Conversation scrolling (the composer keeps focus) ───────────────────────────

const scrollConversation = (what: "pageUp" | "pageDown" | "halfUp" | "halfDown" | "top" | "bottom") => () => {
  const sb = conversationScroll.current as (ScrollBoxRenderable & { height?: number }) | null;
  if (!sb) return;
  if (what === "top") return sb.scrollTo(0);
  if (what === "bottom") return sb.scrollTo(sb.scrollHeight);
  const page = Math.max(1, (sb.height ?? 24) - 2);
  const dy = what === "pageUp" ? -page : what === "pageDown" ? page : what === "halfUp" ? -Math.floor(page / 2) : Math.floor(page / 2);
  sb.scrollBy(dy);
};

export const COMMANDS: Command[] = [
  { id: "palette.open", title: "Command palette", group: "General", keys: ["ctrl+p", "ctrl+k"], inComposer: true, hidden: true, run: (c) => c.ui.actions.openModal({ kind: "palette" }) },
  { id: "help.open", title: "Keyboard shortcuts", group: "General", keys: [], run: (c) => c.ui.actions.openModal({ kind: "help" }) },
  { id: "emissions.open", title: "LLM emissions…", group: "General", keys: [], run: (c) => c.ui.actions.openModal({ kind: "emissions" }) },
  { id: "settings.open", title: "Settings", group: "General", keys: ["ctrl+,"], run: (c) => c.ui.actions.openModal({ kind: "settings" }) },
  { id: "app.quit", title: "Quit", group: "General", keys: ["leader+q"], run: (c) => c.quit() },

  // Not while composing: there Tab completes a / command or indents (see Composer).
  { id: "focus.cycle", title: "Switch pane", group: "Navigation", keys: ["tab"], inComposer: false, hidden: true, run: (c) => {
    c.ui.actions.cycleFocus(c.settings.getState().settings.panelSide);
  } },
  // `leader+b`: dock/undock the workspace tree; on narrow terminals it opens the overlay drawer.
  { id: "sidebar.toggle", title: "Toggle workspace tree", group: "Navigation", keys: ["leader+b"], inComposer: true,
    run: (c) => c.ui.actions.toggleSidebar(c.ui.getState().narrowLayout) },
  { id: "workspace.menu", title: "Open workspace / session menu", group: "Navigation", keys: ["ctrl+o"], inComposer: true,
    run: (c) => {
      c.ui.actions.setFocus("sidebar");
      c.ui.actions.openModal({ kind: "workspaceTree" });
    } },
  { id: "focus.composer", title: "Focus the prompt", group: "Navigation", keys: ["leader+left"], inComposer: true, hidden: true,
    run: (c) => c.ui.actions.setFocus("composer") },
  { id: "focus.tree", title: "Focus the workspace tree / terminal", group: "Navigation", keys: ["leader+right"], inComposer: true, hidden: true,
    run: (c) => {
      const u = c.ui.getState();
      if (u.sidebarVisible) c.ui.actions.setFocus("sidebar");
      else if (u.terminalOpen) c.ui.actions.setFocus("terminal");
    } },

  // Session tabs.
  { id: "tab.next", title: "Next session tab", group: "Navigation", keys: ["ctrl+tab", "alt+down"], inComposer: true,
    when: (c) => openTabCount(c) > 1, run: (c) => withTabs(c, (s) => T.cycleTab(s, 1)) },
  { id: "tab.prev", title: "Previous session tab", group: "Navigation", keys: ["ctrl+shift+tab", "alt+up"], inComposer: true,
    when: (c) => openTabCount(c) > 1, run: (c) => withTabs(c, (s) => T.cycleTab(s, -1)) },
  { id: "tab.close", title: "Close session tab", group: "Navigation", keys: ["leader+w"], inComposer: true,
    when: (c) => openTabCount(c) > 0,
    run: (c) => {
      const { hostId, workspaceId } = selection(c);
      const agentId = selection(c).agentId;
      if (hostId && workspaceId && agentId) lastClosedTab = { key: tabsKey(hostId, workspaceId), agentId };
      return withTabs(c, (s) => T.closeTab(s));
    } },
  { id: "tab.reopen", title: "Reopen last closed tab", group: "Navigation", keys: ["ctrl+shift+t"], inComposer: true, hidden: true,
    when: () => !!lastClosedTab,
    run: (c) => {
      const closed = lastClosedTab;
      if (!closed) return;
      const agent = c.store.getState().hosts[closed.key.split(":")[0]!]?.agents[closed.agentId];
      if (!agent || agent.archivedAt) return c.ui.actions.toast("That session is gone", "info");
      c.ui.actions.updateTabs(closed.key, (s) => T.openTab(s, closed.agentId, { after: "active" }));
    } },
  { id: "tab.goto", title: "Go to session tab 1–10", group: "Navigation", keys: [
      "leader+1", "leader+2", "leader+3", "leader+4", "leader+5", "leader+6", "leader+7", "leader+8", "leader+9", "leader+0",
      "ctrl+1", "ctrl+2", "ctrl+3", "ctrl+4", "ctrl+5", "ctrl+6", "ctrl+7", "ctrl+8", "ctrl+9", "ctrl+0",
    ], inComposer: true, hidden: true,
    when: (c) => !!selection(c).workspaceId,
    run: (c, spec) => {
      const digit = Number(spec?.split("+").pop());
      const index = digit === 0 ? 9 : digit - 1;
      return withTabs(c, (s) => T.selectTabIndex(s, index));
    } },

  // Conversation scrolling while the prompt keeps focus.
  { id: "scroll.pageUp", title: "Scroll conversation up", group: "Navigation", keys: ["pageup", "ctrl+alt+b"], inComposer: true, hidden: true, run: scrollConversation("pageUp") },
  { id: "scroll.pageDown", title: "Scroll conversation down", group: "Navigation", keys: ["pagedown", "ctrl+alt+f"], inComposer: true, hidden: true, run: scrollConversation("pageDown") },
  { id: "scroll.halfUp", title: "Scroll half a page up", group: "Navigation", keys: ["ctrl+alt+u"], inComposer: true, hidden: true, run: scrollConversation("halfUp") },
  { id: "scroll.halfDown", title: "Scroll half a page down", group: "Navigation", keys: ["ctrl+alt+d"], inComposer: true, hidden: true, run: scrollConversation("halfDown") },
  { id: "scroll.top", title: "Top of the conversation", group: "Navigation", keys: ["ctrl+g", "ctrl+alt+y"], inComposer: true, hidden: true, run: scrollConversation("top") },
  { id: "scroll.bottom", title: "Bottom of the conversation", group: "Navigation", keys: ["ctrl+alt+g", "ctrl+alt+e", "alt+end"], inComposer: true, hidden: true, run: scrollConversation("bottom") },

  { id: "workspace.cd", title: "Change working directory…", group: "Workspace", keys: [], run: viaSlash("cd") },
  { id: "workspace.open", title: "Add folder…", group: "Workspace", keys: [], run: (c) => c.ui.actions.openModal({ kind: "addFolder" }) },
  { id: "workspace.archive", title: "Archive a workspace…", group: "Workspace", keys: [],
    when: (c) => Object.values(selection(c).host?.workspaces ?? {}).some((w) => !w.archivingAt),
    run: (c) => c.ui.actions.openModal({ kind: "archiveWorkspace" }) },
  { id: "project.remove", title: "Remove a project…", group: "Workspace", keys: [],
    when: (c) => Object.keys(selection(c).host?.projects ?? {}).length > 0,
    run: (c) => c.ui.actions.openModal({ kind: "removeProject" }) },
  { id: "terminal.toggle", title: "Toggle terminal", group: "Workspace", keys: ["leader+t"], inComposer: true,
    when: (c) => !!selection(c).workspace || c.ui.getState().terminalOpen, run: (c) => c.ui.actions.toggleTerminal() },
  { id: "terminal.close", title: "Close terminal", group: "Workspace", keys: ["leader+up"], inComposer: true, hidden: true,
    when: (c) => c.ui.getState().terminalOpen, run: (c) => c.ui.actions.toggleTerminal() },
  { id: "panel.toggle", title: "Toggle files & changes panel", group: "Workspace", keys: [], when: (c) => !!selection(c).workspace,
    run: (c) => c.ui.actions.togglePanel() },
  { id: "panel.files", title: "Show files", group: "Workspace", keys: [], when: (c) => !!selection(c).workspace, run: (c) => c.ui.actions.openPanel("files") },
  { id: "panel.changes", title: "Show changes", group: "Workspace", keys: [], when: (c) => !!selection(c).workspace, run: (c) => c.ui.actions.openPanel("changes") },
  { id: "panel.pr", title: "Show pull request", group: "Workspace", keys: [], when: (c) => !!selection(c).workspace, run: (c) => c.ui.actions.openPanel("pr") },
  { id: "pr.create", title: "Create pull request…", group: "Workspace", keys: [],
    when: (c) => !!selection(c).workspace,
    run: (c) => {
      const { hostId, workspaceId, workspace } = selection(c);
      if (!hostId || !workspaceId) return;
      const info = c.store.getState().changes[`${hostId}:${workspaceId}`];
      if (info?.pr) return c.ui.actions.toast(`Already open: ${info.pr.url}`, "info", 12000);
      const branch = info?.checkout?.branch ?? workspace?.title ?? "this branch";
      const ahead = info?.checkout?.ahead ? ` ${info.checkout.ahead} commit${info.checkout.ahead === 1 ? "" : "s"} ahead of ${info.checkout.baseRef ?? "base"}.` : "";
      const dirty = info?.checkout?.isDirty ? " Uncommitted changes are not part of it." : "";
      c.ui.actions.openModal({
        kind: "confirm",
        title: "Create pull request?",
        body: `Branch ${branch}.${ahead}${dirty} The daemon pushes it and opens the pull request on the forge.`,
        confirmLabel: "Create PR",
        action: "workspace.pr",
        payload: `${hostId}:${workspaceId}`,
      });
    } },

  // Enter opens the composer from the main pane (conversation or start chat); in the sidebar it opens a workspace.
  { id: "composer.focusEnter", title: "Write a message", group: "Agent", keys: ["return"], hidden: true, when: (c) => !!selection(c).hostId && !c.ui.getState().pickerOpen && c.ui.getState().focus === "main", run: (c) => {
    setTimeout(() => c.ui.actions.setFocus("composer"), 0);
  } },

  { id: "agent.newQuick", title: "New session", group: "Agent", keys: ["leader+n"], inComposer: true,
    when: (c) => !!selection(c).hostId,
    run: (c) => void createQuickAgent(c) },
  { id: "agent.new", title: "New session with options…", group: "Agent", keys: [],
    run: (c) => c.ui.actions.openModal(selection(c).workspace ? { kind: "newAgent" } : { kind: "addFolder", thenAgent: true }) },
  { id: "agent.list", title: "Switch session…", group: "Agent", keys: ["leader+l"],
    detail: (c) => {
      const { host, workspaceId } = selection(c);
      if (!host || !workspaceId) return undefined;
      const n = Object.values(host.agents).filter((a) => a.workspaceId === workspaceId && !a.archivedAt && !isDelegatedAgent(a)).length;
      return `${n} session${n === 1 ? "" : "s"}`;
    },
    when: (c) => !!selection(c).workspaceId,
    run: (c) => c.ui.actions.openModal({ kind: "agents" }) },
  { id: "agent.cancel", title: "Interrupt the running turn (Esc twice)", group: "Agent", keys: ["escape"], inComposer: true,
    when: (c) => {
      const { hostId, agentId, agent } = selection(c);
      return isCompacting(c.store.getState(), hostId + ":" + agentId) || (isSessionRunning(agent) && !composerHandle.consumesEscape());
    },
    run: (c) => {
      const { hostId, agentId } = selection(c);
      if (!hostId || !agentId) return;
      if (isCompacting(c.store.getState(), hostId + ":" + agentId)) {
        return c.runtimes.get(hostId)?.cancelCompaction(agentId).then((result) => {
          if (!result.canceled) c.ui.actions.toast("Compaction can no longer be canceled");
        }).catch((error) => c.ui.actions.toast(String(error), "error"));
      }
      return handleEscapeInterrupt({ ui: c.ui, store: c.store, runtimes: c.runtimes, hostId, agentId }).then(() => {});
    } },
  { id: "agent.subagents", title: "Subagents…", group: "Agent", keys: [], when: hasAgent,
    run: (c) => c.ui.actions.openDock("subagents", selection(c).agentId) },
  { id: "terminal.select", title: "Terminals…", group: "Workspace", keys: [], inComposer: true,
    when: (c) => !!selection(c).workspaceId,
    run: (c) => c.ui.actions.openDock("terminals", selection(c).agentId) },

  // The bottom dock (Subagents | Shell | Terminals). It owns the keys while open;
  // its own ←/→/↑/↓/Esc handling lives in SessionDock.
  { id: "dock.open", title: "Open the dock (subagents · shell · terminals)", group: "Navigation",
    keys: ["leader+down", "leader+d", "ctrl+down"], inComposer: true, when: (c) => !!selection(c).workspaceId,
    run: (c) => {
      const { host, hostId, workspaceId, agentId } = selection(c);
      const live = runningAgentShells(c.store.getState().timelines, host, agentId).length > 0;
      const local = c.ui.getState().shellRuns.some((r) => !r.hostId || (r.hostId === hostId && r.workspaceId === workspaceId));
      const tab = live ? "shell" : subagentsOf(c).length > 0 ? "subagents" : local ? "shell" : "terminals";
      c.ui.actions.openDock(tab, selection(c).agentId);
    } },
  { id: "dock.close", title: "Close the dock", group: "Navigation", keys: [], inComposer: true, hidden: true,
    when: (c) => !!c.ui.getState().dock, run: (c) => c.ui.actions.closeDock() },
  { id: "dock.tabs", title: "Next dock tab", group: "Navigation", keys: [], inComposer: true, hidden: true,
    when: (c) => !!c.ui.getState().dock,
    run: (c) => {
      const d = c.ui.getState().dock;
      if (!d) return;
      const next = DOCK_TABS[(DOCK_TABS.indexOf(d.tab) + 1) % DOCK_TABS.length]!;
      c.ui.actions.setDock({ tab: next, selected: 0 });
    } },
  { id: "agent.cycleMode", title: "Next agent", group: "Agent", keys: ["shift+tab"], inComposer: true, when: (c) => availableAgents(selection(c).agent).length > 1,
    run: (c) => {
      const { agent } = selection(c);
      const agents = availableAgents(agent);
      const cur = currentAgent(agent);
      const i = agents.findIndex((a) => a.id === cur?.id);
      const next = agents[(i + 1) % agents.length]!;
      return attempt(c, () => switchAgent(runtimeOf(c)!, agent!, next.id), `Agent: ${next.label}`);
    } },
  { id: "agent.mode", title: "Switch agent…", group: "Agent", keys: ["leader+a"], when: hasAgent,
    detail: (c) => currentAgent(selection(c).agent)?.label ?? undefined,
    run: (c) => c.ui.actions.openModal({ kind: "mode" }) },
  { id: "agent.model", title: "Change model…", group: "Agent", keys: ["leader+m"], when: hasAgent,
    detail: (c) => selection(c).agent?.model ?? undefined,
    run: (c) => c.ui.actions.openModal({ kind: "model" }) },
  { id: "agent.cycleModel", title: "Next recent model", group: "Agent", keys: ["f2", "shift+f2"], inComposer: true, when: hasAgent,
    detail: (c) => selection(c).agent?.model ?? undefined,
    run: (c) => {
      const { agent, agentId } = selection(c);
      if (!agent || !agentId || !agent.model) return;
      rememberModel(agentId, agent.model);
      const list = recentModels.get(agentId)!;
      if (list.length < 2) return c.ui.actions.toast("No other recent model yet — pick one with leader+m first", "info");
      const i = list.indexOf(agent.model);
      const next = list[(i + 1) % list.length]!;
      return attempt(c, async () => {
        await runtimeOf(c)!.setModel(agentId, next);
        rememberModel(agentId, next);
      }, `Model: ${next}`);
    } },
  { id: "agent.cycleThinking", title: "Next thinking level", group: "Agent", keys: ["ctrl+t"], inComposer: true, when: hasAgent,
    detail: (c) => routerEffectiveThinking(selection(c).agent),
    run: (c) => {
      const { agent, agentId } = selection(c);
      const runtime = runtimeOf(c);
      if (!agent || !agentId || !runtime || !agent.model) return;
      return attempt(c, async () => {
        const provider = agent.provider;
        const catalog = await runtime.listModels(provider);
        const modelId = agent.model!.includes("/") ? agent.model!.split("/").pop()! : agent.model!;
        const model = (catalog as { models?: { id: string; thinkingOptions?: { id: string }[] }[] }).models?.find((m) => m.id === modelId);
        const options = model?.thinkingOptions ?? [];
        if (options.length === 0) throw new Error("This model has no thinking levels");
        const activeThinking = routerEffectiveThinking(agent);
        const current = activeThinking ?? options[0]!.id;
        const i = options.findIndex((o) => o.id === current);
        const next = options[(i + 1) % options.length]!.id;
        await runtime.setThinking(agentId, next === options[0]!.id && agent.thinkingOptionId == null && agent.provider !== "router" ? null : next);
        return next;
      }, undefined);
    } },
  { id: "agent.thinking", title: "Change thinking…", group: "Agent", keys: [], when: hasAgent,
    detail: (c) => routerEffectiveThinking(selection(c).agent),
    run: (c) => c.ui.actions.openModal({ kind: "thinking" }) },
  { id: "agent.compact", title: "Compact this session", group: "Agent", keys: ["leader+c"], inComposer: true, when: (c) => hasAgent(c) && selection(c).agent?.status !== "running",
    run: viaSlash("compact") },
  { id: "agent.rename", title: "Rename session…", group: "Agent", keys: ["ctrl+r"], inComposer: true, when: hasAgent,
    run: (c) => {
      const { agent, agentId } = selection(c);
      if (agent && agentId) c.ui.actions.openModal({ kind: "rename", agentId, current: agent.title || "Untitled session" });
    } },
  { id: "agent.copyLast", title: "Copy the last reply", group: "Agent", keys: ["leader+y"], inComposer: true, when: hasAgent, run: viaSlash("copy") },
  { id: "agent.export", title: "Export the conversation as Markdown", group: "Agent", keys: ["leader+x"], inComposer: true, when: hasAgent, run: viaSlash("export") },
  { id: "agent.undo", title: "Rewind to your last message", group: "Agent", keys: ["leader+u"], inComposer: true, when: hasAgent, run: viaSlash("undo") },
  { id: "agent.redo", title: "Redo the last rewind", group: "Agent", keys: ["leader+r"], inComposer: true, when: hasAgent,
    run: (c) => c.ui.actions.toast("Redo is not supported by this Paseo harness", "info", 6000) },
  { id: "agent.status", title: "Host, session & context status", group: "Agent", keys: ["leader+s"], inComposer: true, run: viaSlash("status") },
  { id: "agent.jumpTimeline", title: "Jump to the conversation", group: "Agent", keys: ["leader+g"], inComposer: true, when: hasAgent,
    run: (c) => {
      c.ui.actions.setDiffPath(null);
      c.ui.actions.setFilePath(null);
      c.ui.actions.setFocus("main");
      scrollConversation("bottom")();
      setTimeout(() => c.ui.actions.setFocus("composer"), 0);
    } },
  { id: "agent.permissions", title: "Permissions…", group: "Agent", keys: ["leader+p"], inComposer: true,
    detail: (c) => selection(c).agent ? currentPermissions(selection(c).agent) : undefined,
    when: (c) => hasAgent(c) || Object.values(selection(c).host?.agents ?? {}).some((a) => (a.pendingPermissions?.length ?? 0) > 0),
    run: (c) => c.ui.actions.openModal({ kind: "permissions" }) },
  { id: "agent.togglePermissions", title: "Toggle permissions (Ask / Full access)", group: "Agent", keys: [], when: hasAgent,
    detail: (c) => selection(c).agent ? currentPermissions(selection(c).agent) : undefined,
    run: (c) => {
      const { agent } = selection(c);
      if (!agent) return;
      const next = currentPermissions(agent) === "full-access" ? "ask" : "full-access";
      return attempt(c, () => setPermissions(runtimeOf(c)!, agent, next), `Permissions: ${permissionLabel(next)}`);
    } },
  { id: "agent.archive", title: "Archive session…", group: "Agent", keys: [], when: hasAgent, run: (c) => {
    const { agent, agentId } = selection(c);
    confirmArchiveAgent(c, agentId!, agent?.title);
  } },
  { id: "agent.delete", title: "Delete session…", group: "Agent", keys: [], when: hasAgent, run: (c) => confirmDeleteAgent(c) },

  { id: "hosts.open", title: "Switch host…", group: "Hosts", keys: [], run: (c) => c.ui.actions.openModal({ kind: "hosts" }) },
  { id: "hosts.add", title: "Add host…", group: "Hosts", keys: [], run: (c) => c.ui.actions.openModal({ kind: "addHost" }) },

  { id: "theme.open", title: "Change theme…", group: "Appearance", keys: [], run: (c) => c.ui.actions.openModal({ kind: "settings", section: "appearance" }) },
  { id: "transparency.toggle", title: "Toggle transparent background", group: "Appearance", keys: [], run: (c) => {
    const on = !c.settings.getState().settings.transparent;
    c.settings.actions.update({ transparent: on });
    c.ui.actions.toast(on ? "Transparent background" : "Solid background");
  } },
  { id: "motion.toggle", title: "Toggle animations", group: "Appearance", keys: [], run: (c) => {
    const reduce = !c.settings.getState().settings.reduceMotion;
    c.settings.actions.update({ reduceMotion: reduce });
    c.ui.actions.toast(reduce ? "Animations off" : "Animations on");
  } },
];

/** View-local keys, documented in help but handled by the views themselves. */
export const LOCAL_KEYS: { group: string; keys: string; title: string }[] = [
  { group: "Sidebar", keys: "↑↓ j k", title: "Move" },
  { group: "Sidebar", keys: "⏎ / Space", title: "Open workspace · fold project" },
  { group: "Sidebar", keys: "a", title: "Archive workspace / remove project…" },
  { group: "Sidebar", keys: "h l", title: "Fold / unfold" },
  { group: "Tabs", keys: "ctrl+tab · ctrl+shift+tab", title: "Next / previous tab (also ⌥↓ / ⌥↑)" },
  { group: "Tabs", keys: "ctrl+x 1–0 · ctrl+1–0", title: "Go to tab" },
  { group: "Tabs", keys: "ctrl+x w · ctrl+shift+t", title: "Close tab · reopen" },
  { group: "Conversation", keys: "ctrl+alt+b/f · u/d", title: "Scroll (prompt stays focused)" },
  { group: "Conversation", keys: "ctrl+g · ctrl+alt+g", title: "Top · bottom" },
  { group: "Conversation", keys: "e  r", title: "Expand activity · show thoughts" },
  { group: "Panel", keys: "[ ]  1 2 3", title: "Files · Changes · PR tab" },
  { group: "Panel", keys: "⏎  h l  .  r", title: "Files: open · fold · dotfiles · refresh" },
  { group: "Panel", keys: "⏎  m", title: "Changes: open diff · what to compare" },
  { group: "Panel", keys: "o  ⏎", title: "PR: open in browser · create" },
  { group: "Sidebar", keys: "m  right-click", title: "Menu: new session · archive · copy path" },
  { group: "Composer", keys: "⏎  ⌥⏎ / ctrl+j", title: "Send · new line" },
  { group: "Composer", keys: "↑ ↓", title: "Earlier / later prompt (↑ in an empty box)" },
  { group: "Composer", keys: "Esc Esc", title: "Interrupt the running turn" },
  { group: "Composer", keys: "ctrl+c", title: "Clear the prompt (quit when empty)" },
  { group: "Composer", keys: "!  Esc", title: "Shell mode: run a command · exit" },
  { group: "Dock", keys: "ctrl+x ↓ / ctrl+x d · ↓", title: "Open the dock (subagents · shell · terminals)" },
  { group: "Dock", keys: "←→ · ↑↓ · ⏎", title: "Switch tab · pick · open" },
  { group: "Dock", keys: "ctrl+a · ctrl+d · Esc", title: "Filter subagents · interrupt/kill · close" },
  { group: "Emissions", keys: "↑↓  r  Esc", title: "Scroll · refresh · close" },
];

/** Defaults overridden by settings.keymap. */
export function resolveCommands(keymap: Record<string, string[]>): Command[] {
  return COMMANDS.map((c) => (keymap[c.id] ? { ...c, keys: keymap[c.id]! } : c));
}

