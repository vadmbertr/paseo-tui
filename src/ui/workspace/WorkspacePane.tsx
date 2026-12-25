import { timelineKey } from "../../stores/session";
import { shellAgents } from "../../paseo/agent-shell-runs";
import { useKeyboard } from "@opentui/react";
import type { TextareaRenderable } from "@opentui/core";
import { viewShouldIgnore } from "../../keyboard/dispatch";
import { createQuickAgent, defaultStartDirectory } from "../../keyboard/commands";
import { handleEscapeInterrupt, isSessionRunning } from "../../paseo/prompt-queue";
import { useEffect, useRef, useState } from "react";
import { useApp, useSession, useSettings, useUi } from "../../stores/context";
import { useTheme } from "../../theme/theme";
import { truncate } from "../text";
import { AgentPicker } from "./AgentPicker";
import { AgentView } from "../agent/AgentView";
import { DiffView } from "../changes/DiffView";
import { FileView } from "../explorer/FileView";
import { Composer, SlashMenu } from "../agent/Composer";
import { composerHandle } from "../agent/composer-handle";
import { CdMenu, useCdAutocomplete } from "../agent/cd-complete";
import { parseSlash, slashCompletion, slashMatches, slashQuery, visibleSlash } from "../agent/slash";
import { InlinePrompt, isInteractiveQuestionRequest, pendingRequests } from "../agent/InlinePrompt";
import { SessionDock } from "../agent/SessionDock";
import { TabBar } from "./TabBar";
import { composerHeight, composerLineCount, maxComposerLines, PROMPT_KEY_BINDINGS } from "../agent/composer-size";
import { ErrorBoundary } from "../ErrorBoundary";
import * as T from "./tabs-model";
import { useSelectedWorkspace } from "./use-workspace";
import { tabsKey } from "../../stores/ui";

export const WORDMARK = [
  "█▀▀█                    ",
  "█  █ ▄▄▄▄ ▄▄▄▄ ▄▄▄▄ ▄▄▄▄",
  "█▀▀▀ ▄▄▄█ █▄▄▄ █▄▄█ █  █",
  "█    █▄▄█ ▄▄▄█ █▄▄▄ █▄▄█",
];

export function WorkspacePane({ width, height }: { width: number; height: number }) {
  const t = useTheme();
  const { ui, store, runtimes, settings } = useApp();
  const focused = useUi((s) => s.focus === "main");
  const pickerOpenRaw = useUi((s) => s.pickerOpen);
  const { host, workspace, key, tabs, agents } = useSelectedWorkspace();
  useEffect(() => {
    if (!host || !tabs.active) return;
    return runtimes.get(host.config.id)?.watchCompaction?.(tabs.active);
  }, [runtimes, host?.config.id, tabs.active]);
  const agentsLoaded = !!host?.loaded.agents;
  const showPicker = pickerOpenRaw || tabs.tabs.length === 0;
  const diffPath = useUi((s) => s.diffPath);
  const filePath = useUi((s) => s.filePath);
  const dockOpen = useUi((s) => !!s.dock);
  const compactionLocal = useSession((s) => host && tabs.active ? s.compactions[timelineKey(host.config.id, tabs.active)]?.local : undefined);
  const [pickerCursor, setPickerCursor] = useState(0);
  const composerMaxLines = maxComposerLines(Math.max(6, height - 4));
  const [composerRows, setComposerRows] = useState(composerHeight(1, composerMaxLines));
  const [inlineRows, setInlineRows] = useState(0);

  // Drop tabs whose agents were archived, removed or moved to another workspace.
  useEffect(() => {
    if (!key || !host || !agentsLoaded) return;
    ui.actions.updateTabs(key, (s) =>
      T.pruneTabs(s, (id) => {
        const a = host.agents[id];
        const replacing = store.getState().compactions[timelineKey(host.config.id, id)]?.local;
        return replacing === true || (!!a && !a.archivedAt && a.workspaceId === workspace?.id);
      }),
    );
  }, [key, host?.agents, agentsLoaded, compactionLocal]);

  // First visit to a workspace this session: open its most recent agent, like Desktop.
  const autoOpened = useRef(new Set<string>());
  useEffect(() => {
    if (!key || !agentsLoaded || autoOpened.current.has(key)) return;
    autoOpened.current.add(key);
    if (tabs.tabs.length === 0 && agents[0]) ui.actions.updateTabs(key, (s) => T.openTab(s, agents[0]!.id));
  }, [key, agentsLoaded, agents.length]);

  useEffect(() => setPickerCursor(0), [key, showPicker]);

  // The prompt keeps focus whenever a session is open (OpenCode-style focus model).
  useEffect(() => {
    if (key && tabs.active && !diffPath && !filePath && ui.getState().focus === "sidebar") ui.actions.setFocus("composer");
  }, [key, tabs.active, diffPath, filePath]);

  const pickerRef = useRef({ agents, cursor: pickerCursor });
  pickerRef.current = { agents, cursor: pickerCursor };

  const openAgent = (agentId: string, k: string | null = key) => {
    if (!k) return;
    ui.actions.updateTabs(k, (s) => T.openTab(s, agentId, { after: "active" }));
    ui.actions.setPickerOpen(false);
  };
  const liveAgents = (hostId: string, wsId: string) =>
    Object.values(store.getState().hosts[hostId]?.agents ?? {})
      .filter((a) => a.workspaceId === wsId && !a.archivedAt)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

  useKeyboard((k) => {
    if (viewShouldIgnore(k)) return;
    // Read live state: keys can arrive faster than React re-renders (e.g. Enter then o).
    const u = ui.getState();
    const hostId = store.getState().activeHostId;
    const wsId = hostId ? u.selectedWorkspace[hostId] : undefined;
    if (u.focus !== "main" || !hostId || !wsId) return;
    const key = tabsKey(hostId, wsId);
    const tab = (fn: (s: T.WorkspaceTabs) => T.WorkspaceTabs) => {
      ui.actions.updateTabs(key, fn);
      ui.actions.setPickerOpen(false);
    };
    const pickerVisible = ui.getState().pickerOpen || (ui.getState().tabs[key]?.tabs.length ?? 0) === 0;

    // Tab switching works in both modes.
    const digit = /^[1-9]$/.test(k.name) ? Number(k.name) - 1 : -1;
    if (digit >= 0 && (k.meta || k.option || !pickerVisible)) return tab((s) => T.selectTabIndex(s, digit));
    if (k.name === "]" || (k.ctrl && k.name === "pagedown")) return tab((s) => T.cycleTab(s, 1));
    if (k.name === "[" || (k.ctrl && k.name === "pageup")) return tab((s) => T.cycleTab(s, -1));
    if (k.name === "}") return ui.actions.updateTabs(key, (s) => T.moveTab(s, 1));
    if (k.name === "{") return ui.actions.updateTabs(key, (s) => T.moveTab(s, -1));
    if (k.name === "`") return tab(T.previousTab);
    if (k.ctrl && k.name === "w") return ui.actions.updateTabs(key, (s) => T.closeTab(s));

    if (pickerVisible) {
      const { cursor } = pickerRef.current;
      const list = liveAgents(hostId, wsId);
      if (k.name === "j" || k.name === "down") return setPickerCursor(Math.min(list.length - 1, cursor + 1));
      if (k.name === "k" || k.name === "up") return setPickerCursor(Math.max(0, cursor - 1));
      if ((k.name === "return" || k.name === "enter") && list[cursor]) {
        // `focused` is the render-time focus: the same Enter can reach this pane after the
        // sidebar just opened the workspace under it, and that one is not a picker pick.
        if (!focused) return;
        openAgent(list[cursor]!.id, key);
        ui.actions.setFocus("composer");
        return;
      }
      if (k.name === "escape") {
        if ((ui.getState().tabs[key]?.tabs.length ?? 0) > 0) return ui.actions.setPickerOpen(false);
        return ui.actions.setFocus("sidebar");
      }
      return;
    }
    if (k.name === "o" || k.name === "+") return ui.actions.setPickerOpen(true);
    if (k.name === "x") return ui.actions.updateTabs(key, (s) => T.closeTab(s));
    // Double-Esc interrupts a running turn; 1st Esc arms interrupt and focuses the prompt.
    if (k.name === "escape") {
      const agentId = ui.getState().tabs[key]?.active;
      const agent = agentId ? store.getState().hosts[hostId]?.agents[agentId] : undefined;
      if (agentId && isSessionRunning(agent)) {
        void handleEscapeInterrupt({ ui, store, runtimes, hostId, agentId });
        return;
      }
      return ui.actions.setFocus("composer");
    }
  });

  // Horizontal padding (2) + 1-row top breathing room — no outer border frame, matching OpenCode's main pane.
  const inner = Math.max(10, width - 2);
  const frame = (children: React.ReactNode) => (
    <box flexGrow={1} flexDirection="column" backgroundColor={t.bg} paddingTop={1} paddingLeft={1} paddingRight={1}>
      {children}
    </box>
  );

  if (!host) {
    return frame(
      <box flexGrow={1} alignItems="center" justifyContent="center" flexDirection="column">
        <text fg={t.muted}>{"Select a workspace"}</text>
      </box>,
    );
  }

  const activeAgent = workspace && tabs.active ? host?.agents[tabs.active] : undefined;
  const contentHeight = Math.max(3, height - 3);
  // A pending permission or question takes the bottom prompt slot itself (OpenCode v2).
  const showInline = !!workspace && !dockOpen && pendingRequests(host ?? undefined, tabs.active ?? undefined).some((r) => !isInteractiveQuestionRequest(r.request));
  // A diff takes over the pane; Esc in the DiffView clears it.
  if (workspace && diffPath && host) {
    return frame(<DiffView hostId={host.config.id} workspaceId={workspace.id} width={inner} height={Math.max(3, height - 1)} />);
  }
  if (workspace && filePath && host) {
    return frame(<FileView hostId={host.config.id} workspaceId={workspace.id} width={inner} height={Math.max(3, height - 1)} />);
  }

  // Home view when no workspace exists yet or no session tab is open: centered wordmark + ┃ prompt block.
  if (!workspace || tabs.tabs.length === 0) {
    const homeWidth = Math.min(76, inner);
    return frame(
      <box flexGrow={1} alignItems="center" justifyContent="center" flexDirection="column">
        {height >= 14 ? (
          <box flexDirection="column" alignItems="flex-start" marginBottom={2}>
            {WORDMARK.map((row, i) => (
              <text key={i} fg={t.text} wrapMode="none">{row}</text>
            ))}
          </box>
        ) : null}
        {dockOpen && host && workspace
          ? <SessionDock hostId={host.config.id} workspaceId={workspace.id} agentId="" width={homeWidth} />
          : <HomeComposer workspace={workspace} defaultCwd={defaultStartDirectory()} width={homeWidth} maxLines={Math.max(1, Math.min(composerMaxLines, height - (height >= 14 ? 12 : 6)))} />}
      </box>,
    );
  }

  return frame(
    <>
      {host && shellAgents(host, tabs.active ?? undefined).map((agent) =>
        agent.id === tabs.active ? null : <WatchShellTimeline key={agent.id} hostId={host.config.id} agentId={agent.id} />,
      )}
      <TabBar
        tabs={tabs.tabs}
        active={tabs.active}
        agents={host?.agents ?? {}}
        width={inner}
        focused={focused}
        pickerOpen={pickerOpenRaw}
        onSelect={(id) => {
          ui.actions.setFocus("composer");
          ui.actions.updateTabs(key!, (s) => T.activateTab(s, id));
          ui.actions.setPickerOpen(false);
        }}
        onClose={(id) => ui.actions.updateTabs(key!, (s) => T.closeTab(s, id))}
        onNew={() => {
          void createQuickAgent({ ui, store, runtimes, settings });
        }}
      />
      <box height={1} flexShrink={0} />
      <box flexGrow={1} flexDirection="column" overflow="hidden">
        {pickerOpenRaw ? (
          <AgentPicker
            agents={agents}
            openTabs={tabs.tabs}
            cursor={pickerCursor}
            width={inner}
            height={contentHeight}
            onOpen={(id) => {
              ui.actions.setFocus("composer");
              openAgent(id);
            }}
          />
        ) : activeAgent && host && tabs.active ? (
          <ErrorBoundary label="Agent view" resetKey={tabs.active}>
            <AgentView
              hostId={host.config.id}
              workspaceId={workspace.id}
              agentId={tabs.active}
              width={inner + 1}
              height={Math.max(3, contentHeight - (showInline ? inlineRows : composerRows))}
            />
            {showInline ? (
              <InlinePrompt agentId={tabs.active} width={inner} onHeight={setInlineRows} />
            ) : (
              <DockOrComposer hostId={host.config.id} workspaceId={workspace.id} agentId={tabs.active} width={inner} maxLines={composerMaxLines} onHeight={setComposerRows} />
            )}
          </ErrorBoundary>
        ) : null}
      </box>
    </>,
  );
}

function WatchShellTimeline({ hostId, agentId }: { hostId: string; agentId: string }) {
  const { runtimes } = useApp();
  useEffect(() => runtimes.get(hostId)?.openTimeline?.(agentId), [runtimes, hostId, agentId]);
  return null;
}

/** The bottom prompt slot: the dock replaces the composer while it is open. */
function DockOrComposer(props: { hostId: string; workspaceId: string; agentId: string; width: number; maxLines: number; onHeight: (h: number) => void }) {
  const dockOpen = useUi((s) => !!s.dock);
  return dockOpen
    ? <SessionDock hostId={props.hostId} workspaceId={props.workspaceId} agentId={props.agentId} width={props.width} onHeight={props.onHeight} />
    : <Composer key={props.agentId} {...props} />;
}

/** Centered home prompt: ┃ block; Enter starts a session with your defaults and sends. */
function HomeComposer({
  workspace,
  defaultCwd,
  width,
  maxLines,
}: {
  workspace: { workspaceDirectory?: string | null; projectRootPath?: string | null; title?: string | null; id: string } | null;
  defaultCwd: string;
  width: number;
  maxLines: number;
}) {
  const t = useTheme();
  const { ui, store, runtimes, settings, quit } = useApp();
  const hostId = useSession((s) => s.activeHostId);
  const defaults = useSettings((s) => s.settings.agentDefaults);
  const focused = useUi((s) => s.focus === "composer" && !s.modal && !s.dock);
  const ref = useRef<TextareaRenderable>(null);
  const busy = useRef(false);
  const textWidth = Math.max(8, width - 4);
  const [draft, setDraft] = useState("");
  const [lines, setLines] = useState(1);
  const slashPick = useRef<string | null>(null);
  const [slashName, setSlashName] = useState<string | null>(null);
  const pickSlash = (name: string | null) => {
    slashPick.current = name;
    setSlashName(name);
  };
  const slashCtx = { ui, store, runtimes, settings, quit };
  const slashList = visibleSlash(slashCtx);
  const baseDir = workspace ? (workspace.workspaceDirectory ?? workspace.projectRootPath ?? defaultCwd) : defaultCwd;
  const cd = useCdAutocomplete({
    hostId,
    baseDir,
    draftText: draft,
    getLiveDraft: () => ref.current?.plainText ?? "",
    active: focused,
    runtimes,
  });
  const sync = () => {
    const text = ref.current?.plainText ?? "";
    setDraft(text);
    setLines(composerLineCount(text, textWidth));
    pickSlash(null);
    cd.resetPick();
  };
  const clear = () => {
    ref.current?.setText("");
    sync();
  };
  composerHandle.hasText = () => focused && !!ref.current?.plainText.length;
  composerHandle.clear = clear;
  composerHandle.insert = (text: string) => {
    ref.current?.insertText(text);
    sync();
  };
  composerHandle.setText = (text: string) => {
    if (!ref.current) return;
    ref.current.setText(text);
    ref.current.cursorOffset = text.length;
    sync();
  };
  composerHandle.consumesEscape = () => focused && (slashPick.current !== null || cd.hasPick());
  useEffect(() => {
    return () => {
      composerHandle.hasText = () => false;
      composerHandle.clear = () => {};
      composerHandle.insert = () => {};
      composerHandle.setText = () => {};
      composerHandle.consumesEscape = () => false;
    };
  }, []);
  const submit = async () => {
    if (busy.current) return;
    const raw = ref.current?.plainText ?? "";
    const text = raw.trim();
    if (text.startsWith("/")) {
      const ctx = { ...slashCtx, line: text };
      const list = visibleSlash(ctx);
      const cdPicked = cd.pickedPath();
      const cdCmd = cdPicked !== null ? list.find((c) => c.name === "cd") : null;
      if (cdCmd && cdPicked !== null) {
        busy.current = true;
        clear();
        try {
          await cdCmd.run({ ...ctx, line: `/cd ${cdPicked}` }, cdPicked);
        } catch (err) {
          ui.actions.toast(`cd: ${err instanceof Error ? err.message : String(err)}`, "error", 6000);
        } finally {
          busy.current = false;
        }
        return;
      }
      const picked = slashPick.current ? slashMatches(raw, list).find((c) => c.name === slashPick.current) : null;
      const hit = picked ? { command: picked, args: "" } : parseSlash(text, list);
      if (hit) {
        busy.current = true;
        clear();
        try {
          await hit.command.run(ctx, hit.args);
        } catch (err) {
          ui.actions.toast(`${hit.command.name}: ${err instanceof Error ? err.message : String(err)}`, "error", 6000);
        } finally {
          busy.current = false;
        }
        return;
      }
    }
    busy.current = true;
    clear();
    try {
      await createQuickAgent({ ui, store, runtimes, settings }, text || undefined, workspace ? undefined : defaultCwd);
    } finally {
      busy.current = false;
    }
  };
  useKeyboard((k) => {
    if (!focused) return;
    if (k.name === "escape") {
      if (cd.hasPick()) {
        k.preventDefault();
        cd.resetPick();
        return;
      }
      if (slashPick.current !== null) {
        k.preventDefault();
        pickSlash(null);
      }
      return;
    }
    if (!k.defaultPrevented && !k.shift && !k.ctrl && !k.meta && !k.super && (k.name === "up" || k.name === "down")) {
      if (cd.isLiveCd()) {
        k.preventDefault();
        cd.move(k.name === "up" ? -1 : 1);
        return;
      }
      const text = ref.current?.plainText ?? "";
      const matches = slashMatches(text, slashList);
      if (matches.length > 0) {
        k.preventDefault();
        const dir = k.name === "up" ? -1 : 1;
        const i = matches.findIndex((c) => c.name === slashPick.current);
        const next = i < 0 ? (dir > 0 ? 0 : matches.length - 1) : (i + dir + matches.length) % matches.length;
        pickSlash(matches[next]!.name);
      }
      return;
    }
    if (k.name !== "tab" || k.shift || k.defaultPrevented) return;
    k.preventDefault();
    const text = ref.current?.plainText ?? "";
    const field = ref.current;
    if (!field) return;
    if (cd.isLiveCd()) {
      const next = cd.completeTab();
      if (next !== null && next !== text) {
        if (next.startsWith(text) && field.cursorOffset === text.length) {
          field.insertText(next.slice(text.length));
        } else {
          field.setText(next);
          field.cursorOffset = next.length;
        }
        sync();
      }
      return;
    }
    const completion = slashCompletion(text, slashList);
    if (completion) {
      if (completion.value.startsWith(text) && field.cursorOffset === text.length) {
        field.insertText(completion.value.slice(text.length));
      } else {
        field.setText(completion.value);
        field.cursorOffset = completion.value.length;
      }
      sync();
      return;
    }
    if (slashQuery(text) !== null) return;
    field.insertText("  ");
    sync();
  });
  const shown = Math.max(1, Math.min(maxLines, lines));
  const bar = Array.from({ length: shown }, () => "┃  ").join("\n");
  const matches = focused && !cd.isCdDraft ? slashMatches(draft, slashList) : [];
  const barColor = focused ? t.accent : t.subtle;
  const provider = defaults.provider ?? "router";
  const model = defaults.model ?? "orchestrator";
  const roleLabel = !defaults.modeId || defaults.modeId === "router" || defaults.modeId === "orchestrator"
    ? "Orchestrator"
    : defaults.modeId.charAt(0).toUpperCase() + defaults.modeId.slice(1);
  const defaultThinking = defaults.thinkingOptionId ?? "high";
  const defaultPerm = roleLabel.toLowerCase() === "plan" ? "ask" : "full-access";
  const meta = truncate([roleLabel, `${provider}/${model}`, defaultThinking, defaultPerm].filter(Boolean).join(" · "), Math.max(8, width - 4));
  const cwd = workspace ? (workspace.workspaceDirectory ?? workspace.projectRootPath ?? workspace.title ?? workspace.id) : defaultCwd;
  const right = "shift+tab agents  ctrl+p commands";
  const left = truncate(cwd, Math.max(8, width - 2 - right.length));
  return (
    <box width={width} flexDirection="column" flexShrink={0} onMouseDown={() => ui.actions.setFocus("composer")}>
      <CdMenu
        dir={cd.dir}
        candidates={cd.candidates}
        selected={cd.selected}
        width={width}
        onSelect={(fullDir) => {
          const cmd = slashList.find((c) => c.name === "cd");
          if (!cmd) return;
          clear();
          void Promise.resolve(cmd.run({ ...slashCtx, line: `/cd ${fullDir}` }, fullDir)).catch((err) => {
            ui.actions.toast(`cd: ${err instanceof Error ? err.message : String(err)}`, "error", 6000);
          });
        }}
      />
      <SlashMenu matches={matches} selected={slashName} width={width} />
      <box flexDirection="column" backgroundColor={t.raised}>
        <box height={1} flexShrink={0}><text fg={barColor}>{"┃"}</text></box>
        <box flexDirection="row">
          <text fg={barColor} flexShrink={0}>{bar}</text>
          <textarea
            ref={ref}
            flexGrow={1}
            focused={focused}
            placeholder='Ask anything… "What is the tech stack of this project?"'
            placeholderColor={t.subtle}
            textColor={t.text}
            focusedTextColor={t.text}
            backgroundColor={t.raised}
            focusedBackgroundColor={t.raised}
            cursorColor={t.accent}
            keyBindings={PROMPT_KEY_BINDINGS}
            onSubmit={() => void submit()}
            onContentChange={sync}
          />
        </box>
        <box height={1} flexShrink={0}><text fg={barColor}>{"┃"}</text></box>
        <box height={1} flexDirection="row" flexShrink={0}>
          <text fg={barColor} flexShrink={0}>{"┃"}</text>
          <text fg={t.subtle} wrapMode="none">{`  ${meta}`}</text>
        </box>
      </box>
      <box height={1} flexShrink={0}>
        <text wrapMode="none">
          <span fg={barColor}>{"╹"}</span>
          <span fg={t.raised}>{"▀".repeat(Math.max(0, width - 1))}</span>
        </text>
      </box>
      <box height={1} flexDirection="row" justifyContent="space-between" flexShrink={0}>
        <text fg={t.subtle} wrapMode="none">{left}</text>
        <text fg={t.subtle} wrapMode="none">{right}</text>
      </box>
    </box>
  );
}
