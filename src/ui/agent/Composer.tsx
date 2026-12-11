import { isCompacting } from "../../paseo/compaction";
import { TextAttributes, type TextareaRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useEffect, useRef, useState } from "react";
import { useApp, useSession, useUi } from "../../stores/context";
import { useTheme } from "../../theme/theme";
import { useFrame } from "../motion/clock";
import { truncate } from "../text";
import { composerHandle } from "./composer-handle";
import { parseSlash, SLASH_COMMANDS, slashCompletion, slashMatches, slashQuery, visibleSlash, type SlashCommand, type SlashCtx } from "./slash";
import { CdMenu, useCdAutocomplete } from "./cd-complete";
import { composerHeight, composerLineCount } from "./composer-size";
import { browseHistory, shouldBrowse, type Browse } from "./history";
import { dockOpenable } from "../../keyboard/commands";
import { runCommand } from "../../keyboard/dispatch";
import { currentAgent } from "../../paseo/agents";
import { currentPermissions } from "../../paseo/permissions";
import { handleEscapeInterrupt, isSessionRunning, usePromptQueueDrainer } from "../../paseo/prompt-queue";
import { runShellCommand } from "../../paseo/shell";

const EMPTY_QUEUE: readonly string[] = [];

const compactTokens = new Intl.NumberFormat("en-US", { notation: "compact" });

/** What the app (and the global key handler) can ask the open composer to do. */
export { composerHandle } from "./composer-handle";

/** Used until the pane passes its own cap (half the body height). */
export const COMPOSER_MAX_LINES = 8;

export function Composer({ hostId, agentId, width, maxLines = COMPOSER_MAX_LINES, onHeight }: { hostId: string; agentId: string; width: number; maxLines?: number; onHeight?: (h: number) => void }) {
  const t = useTheme();
  const { ui, store, runtimes, settings, quit } = useApp();
  const focused = useUi((s) => s.focus === "composer" && !s.modal && !s.dock);
  const draftKey = `${hostId}:${agentId}`;
  const draftText = useUi((x) => x.drafts[draftKey] ?? "");
  const queued = useUi((x) => x.queuedPrompts[draftKey] ?? EMPTY_QUEUE);
  usePromptQueueDrainer(ui, store, runtimes);
  const slashCtx: SlashCtx = { ui, store, runtimes, settings, quit };
  const slashList = visibleSlash(slashCtx);
  const initial = useRef(ui.getState().drafts[draftKey] ?? "").current;
  const agent = useSession((s) => s.hosts[hostId]?.agents[agentId]);
  const workspace = useSession((s) => {
    const wsId = agent?.workspaceId ?? ui.getState().selectedWorkspace[hostId];
    return wsId ? s.hosts[hostId]?.workspaces[wsId] : undefined;
  });
  const baseDir = agent?.cwd ?? workspace?.workspaceDirectory ?? workspace?.projectRootPath ?? null;
  const ref = useRef<TextareaRenderable>(null);
  // Keep the name, not the index: a command can disappear when the agent's status changes.
  const slashPick = useRef<string | null>(null);
  const [slashName, setSlashName] = useState<string | null>(null);
  const pickSlash = (name: string | null) => {
    slashPick.current = name;
    setSlashName(name);
  };
  /** Usable text columns: "┃  " prefix (3) + right breathing room (1). */
  const textWidth = Math.max(8, width - 4);
  const [lines, setLines] = useState(composerLineCount(initial, textWidth));
  const [sending, setSending] = useState(false);
  /** Set while Up/Down walk the prompt history; `shown` is the entry on screen. Typing ends the walk. */
  const walk = useRef<{ state: Browse; shown: string } | null>(null);
  /** Shell mode: `!` on an empty prompt runs the line as a shell command instead of a message. */
  const [shellMode, setShellMode] = useState(false);
  const cd = useCdAutocomplete({
    hostId,
    baseDir,
    draftText,
    getLiveDraft: () => ref.current?.plainText ?? "",
    active: focused && !shellMode,
    runtimes,
  });

  const sync = () => {
    const text = ref.current?.plainText ?? "";
    if (walk.current && walk.current.shown !== text) walk.current = null;
    ui.actions.setDraft(draftKey, text);
    pickSlash(null);
    cd.resetPick();
    setLines(composerLineCount(text, textWidth));
  };

  composerHandle.hasText = () => focused && !!ref.current?.plainText.length;
  composerHandle.clear = () => {
    ref.current?.setText("");
    sync();
  };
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
  composerHandle.consumesEscape = () => focused && (shellMode || slashPick.current !== null || cd.hasPick());
  useEffect(() => {
    return () => {
      composerHandle.hasText = () => false;
      composerHandle.clear = () => {};
      composerHandle.insert = () => {};
      composerHandle.setText = () => {};
      composerHandle.consumesEscape = () => false;
    };
  }, []);

  const clear = () => {
    ref.current?.setText("");
    sync();
  };

  const send = async () => {
    const raw = ref.current?.plainText ?? "";
    const text = raw.trim();
    if (!text || sending || isCompacting(store.getState(), draftKey)) return;
    // Shell mode: run the line in the workspace and record it for the dock's Shell tab.
    if (shellMode) {
      const workspaceId = agent?.workspaceId;
      const runtime = runtimes.get(hostId);
      clear();
      setShellMode(false);
      if (!workspaceId || !runtime) {
        ui.actions.toast("No workspace to run the command in", "error");
        return;
      }
      try {
        await runShellCommand(ui, runtime, workspaceId, text);
      } catch (err) {
        ui.actions.toast(`Shell: ${err instanceof Error ? err.message : String(err)}`, "error", 6000);
      }
      return;
    }
    // "/fork" and friends act locally; anything else — including a "/..." we don't
    // know, which may be a harness-native command or skill — is a prompt.
    if (text.startsWith("/")) {
      if (text === "/") {
        ui.actions.toast("Type a command after the / — ↑↓ shows the list.", "error", 5000);
        return;
      }
      const ctx: SlashCtx = { ...slashCtx, line: text };
      const list = visibleSlash(ctx);
      const cdPicked = cd.pickedPath();
      const cdCmd = cdPicked !== null ? list.find((c) => c.name === "cd") : null;
      if (cdCmd && cdPicked !== null) {
        clear();
        try {
          await cdCmd.run({ ...ctx, line: `/cd ${cdPicked}` }, cdPicked);
        } catch (err) {
          ui.actions.toast(`cd: ${err instanceof Error ? err.message : String(err)}`, "error", 6000);
        }
        return;
      }
      // A row the arrows highlighted wins: Enter runs what the menu is showing.
      const picked = slashPick.current ? slashMatches(raw, list).find((c) => c.name === slashPick.current) : null;
      const hit = picked ? { command: picked, args: "" } : parseSlash(text, list);
      if (!hit) {
        const gated = parseSlash(text, SLASH_COMMANDS);
        if (gated && (gated.command.name === "undo" || gated.command.name === "permissions")) {
          clear();
          const msg = gated.command.name === "undo"
            ? "Rewind is not supported by this Paseo harness"
            : "No active session or pending permissions";
          ui.actions.toast(msg, "info", 6000);
          return;
        }
        return passthrough(text);
      }
      clear();
      try {
        await hit.command.run(ctx, hit.args);
      } catch (err) {
        ui.actions.toast(`${hit.command.name}: ${err instanceof Error ? err.message : String(err)}`, "error", 6000);
      }
      return;
    }
    await passthrough(text);
  };

  const passthrough = async (text: string) => {
    if (isCompacting(store.getState(), draftKey)) return;
    const liveAgent = store.getState().hosts[hostId]?.agents[agentId];
    if (isSessionRunning(liveAgent)) {
      ui.actions.recordPrompt(text);
      walk.current = null;
      clear();
      ui.actions.enqueuePrompt(draftKey, text);
      return;
    }
    setSending(true);
    ui.actions.recordPrompt(text);
    walk.current = null;
    clear();
    try {
      await runtimes.get(hostId)!.send(agentId, text);
    } catch (err) {
      ref.current?.setText(text);
      sync();
      ui.actions.toast(`Not sent: ${err instanceof Error ? err.message : String(err)}`, "error", 6000);
    } finally {
      setSending(false);
    }
  };

  /** Up in an empty box (or at the top of a recalled prompt) loads an earlier prompt; Down comes back. */
  const recall = (k: { preventDefault: () => void }, dir: "older" | "newer") => {
    const field = ref.current;
    if (!field) return;
    const text = field.plainText;
    if (!shouldBrowse(dir, text, field.cursorOffset, walk.current !== null)) return;
    const step = browseHistory(ui.getState().history, walk.current?.state ?? null, dir, text);
    if (!step) return;
    k.preventDefault();
    walk.current = step.state ? { state: step.state, shown: step.text } : null;
    field.setText(step.text);
    field.cursorOffset = step.text.length;
    sync();
  };

  useKeyboard((k) => {
    if (!focused) return;
    if (shellMode) {
      // Exit shell mode on Esc, or on Backspace at column 0 of an empty line.
      if (k.name === "escape" || (k.name === "backspace" && !(ref.current?.plainText ?? ""))) {
        k.preventDefault();
        setShellMode(false);
      }
      return;
    }
    if (k.name === "escape") {
      if (cd.hasPick()) {
        k.preventDefault();
        cd.resetPick();
        return;
      }
      if (slashPick.current !== null) {
        k.preventDefault();
        pickSlash(null);
        return;
      }
      // Standalone Composer fallback when not wrapped in AppRoot's global dispatcher:
      if (!k.defaultPrevented && isSessionRunning(agent)) {
        void handleEscapeInterrupt({ ui, store, runtimes, hostId, agentId });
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
        return;
      }
      // Down on an empty prompt (not walking history, something to show) opens the bottom dock.
      if (k.name === "down" && text === "" && !walk.current && dockOpenable({ ui, store })) {
        k.preventDefault();
        runCommand("dock.open");
        return;
      }
    }
    // `!` at column 0 of an empty prompt enters shell mode (independent of the arrow block above).
    const field = ref.current;
    if (!k.defaultPrevented && !k.ctrl && !k.meta && (k.name === "!" || k.sequence === "!") && field
      && (field.plainText ?? "") === "" && field.cursorOffset === 0) {
      k.preventDefault();
      setShellMode(true);
      return;
    }
    if ((k.name === "up" || k.name === "down") && !k.ctrl && !k.meta && !k.shift) return recall(k, k.name === "up" ? "older" : "newer");
    // Tab belongs to the text you are writing: it completes a / command, or indents.
    // ⇧Tab cycles modes instead (a global command), and a key some command already
    // claimed (defaultPrevented) never seeds the draft — so only a bare Tab indents.
    if (k.name !== "tab" || k.shift || k.defaultPrevented) return;
    k.preventDefault();
    const text = ref.current?.plainText ?? "";
    if (cd.isLiveCd()) {
      const next = cd.completeTab();
      const field = ref.current;
      if (field && next !== null && next !== text) {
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
      const field = ref.current;
      if (!field) return;
      if (completion.value.startsWith(text) && field.cursorOffset === text.length) {
        field.insertText(completion.value.slice(text.length)); // keeps the cursor at the end
      } else {
        field.setText(completion.value);
        field.cursorOffset = completion.value.length;
      }
      sync();
      return;
    }
    if (slashQuery(text) !== null) return; // a command with no match: leave the line alone
    ref.current?.insertText("  ");
    sync();
  });

  const running = isSessionRunning(agent);
  const interruptArmed = useUi((x) => !!x.interruptArmed && x.interruptArmed.key === draftKey && x.interruptArmed.until > Date.now());
  useEffect(() => {
    if (!running && ui.getState().interruptArmed?.key === draftKey) {
      ui.actions.clearInterruptArm();
    }
  }, [running, draftKey]);
  const agentRole = currentAgent(agent)?.label ?? "";
  const routed = agent?.provider === "router";
  const routerPersistence = routed ? agent.persistence?.metadata?.pluginProviderPersistence as {
    data?: {
      activeBackingAgentId?: string | null;
      contextUsage?: typeof agent.lastUsage | null;
    };
  } | undefined : undefined;
  const routerState = routerPersistence?.data;
  const routedModel = routed ? agent.sessionMetrics?.find((metric) => metric.label === "Orchestrator")?.value : undefined;
  const model = routed ? routedModel ?? "standby" : agent?.model ?? agent?.provider ?? "";
  const matches = focused && !cd.isCdDraft ? slashMatches(draftText, slashList) : [];
  const requestedThinking = agent?.thinkingOptionId;
  const effectiveThinking = agent?.effectiveThinkingOptionId;
  const thinking = requestedThinking && requestedThinking !== "default"
    ? requestedThinking
    : effectiveThinking && effectiveThinking !== "default" ? `${effectiveThinking} (default)` : "default";
  const shown = Math.max(1, Math.min(maxLines, lines));
  const permStatus = agent ? currentPermissions(agent) : "";
  const modelLabel = model && `model ${model}`;
  const modelStatus = (routed ? [modelLabel, agentRole, permStatus] : [agentRole, modelLabel]).filter(Boolean).join("  ·  ");
  // Paseo keeps lastUsage in memory. Router persistence also covers restored agents.
  const usage = routedModel === "standby" ? null
    : agent?.lastUsage ?? (routerState?.activeBackingAgentId ? routerState.contextUsage : null);
  const used = usage?.contextWindowUsedTokens;
  const limit = usage?.contextWindowMaxTokens;
  const context = used != null && limit != null && limit > 0
    ? `${compactTokens.format(used)} / ${compactTokens.format(limit)} tokens (${Math.round(used / limit * 100)}%)`
    : used == null ? "" : `${compactTokens.format(used)} tokens`;
  const thinkingStatus = agent && !routed ? `thinking ${thinking}` : "";
  // The metadata line clips the model before it can push thinking and usage off the row.
  const tokenCount = used == null ? "" : `${compactTokens.format(used)} tokens`;
  const statusTail = (usageText: string, includePerm = !routed) =>
    [thinkingStatus, includePerm ? permStatus : "", usageText, sending ? "sending…" : ""].filter(Boolean).map((part) => `  ·  ${part}`).join("");
  const modelMin = routed ? modelStatus.length : Math.min(modelStatus.length, 16);
  const avail = Math.max(0, width - 3); // "┃" (1) + "  " (2)
  const contextOnNextRow = routed && !!context && statusTail(context, false).length > avail - modelMin;
  const tailCandidates = contextOnNextRow
    ? [statusTail("", false)]
    : routed
      ? [statusTail(context, false), statusTail(tokenCount, false), statusTail("", false)]
      : [
          statusTail(context, true),
          statusTail(tokenCount, true),
          statusTail(context, false),
          statusTail(tokenCount, false),
          statusTail("", true),
          statusTail("", false),
        ];
  const tail = tailCandidates.find((part) => part.length <= avail - modelMin) ?? statusTail("", false);
  const meta = shellMode ? "! shell · ⏎ run · esc exit" : truncate(`${truncate(modelStatus, Math.max(1, avail - tail.length))}${tail}`, avail);
  // Prompt block: 1-row ┃ padding above & below input and metadata line (no bottom edge bar).
  const barColor = focused ? (shellMode ? t.warning : t.accent) : t.subtle;
  const bar = Array.from({ length: shown }, () => "┃  ").join("\n");
  const connection = useSession((s) => s.hosts[hostId]?.connection);
  const connText = !connection || connection.status === "connected" || connection.status === "idle" ? ""
    : connection.status === "connecting" ? "connecting…"
    : `disconnected${connection.retryAt ? ` · retry ${Math.max(0, Math.ceil((connection.retryAt - Date.now()) / 1000))}s` : ""}`;
  const right = truncate(["shift+tab agents", "ctrl+p commands", connText].filter(Boolean).join("  "), Math.max(8, width - 2));
  const leftBudget = Math.max(8, width - 2 - right.length);
  const left = running ? undefined : truncate(agent?.cwd ?? "", leftBudget);
  const queuedRows = Math.min(3, queued.length);
  const height = composerHeight(lines, maxLines) + Number(contextOnNextRow) + queuedRows;
  useEffect(() => { onHeight?.(height); }, [height, onHeight]);

  return (
    <box flexDirection="column" flexShrink={0}>
      <QueuedPrompts items={queued} width={width} />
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
      <box flexDirection="column" backgroundColor={t.raised} onMouseDown={() => ui.actions.setFocus("composer")}>
        <box height={1} flexShrink={0}>
          <text fg={barColor} attributes={shellMode ? TextAttributes.BOLD : undefined}>{"┃"}</text>
        </box>
        <box flexDirection="row">
          <text fg={barColor} attributes={shellMode ? TextAttributes.BOLD : undefined} flexShrink={0}>{bar}</text>
          <textarea
            ref={ref}
            flexGrow={1}
            initialValue={initial}
            focused={focused}
            placeholder={running ? "Ask anything… (Enter queues message)" : "Ask anything…"}
            placeholderColor={t.subtle}
            textColor={t.text}
            focusedTextColor={t.text}
            backgroundColor={t.raised}
            focusedBackgroundColor={t.raised}
            cursorColor={t.accent}
            // Specific bindings first: a plain `return` binding would also swallow shift+return,
            // which submitted half-typed messages instead of adding a line.
            keyBindings={[
              { name: "return", shift: true, action: "newline" },
              { name: "return", meta: true, action: "newline" },
              { name: "linefeed", action: "newline" },
              { name: "return", action: "submit" },
              { name: "kpenter", action: "submit" },
            ]}
            onSubmit={() => void send()}
            onContentChange={sync}
          />
        </box>
        <box height={1} flexShrink={0}>
          <text fg={barColor} attributes={shellMode ? TextAttributes.BOLD : undefined}>{"┃"}</text>
        </box>
        <box height={1} flexDirection="row" flexShrink={0}>
          <text fg={barColor} flexShrink={0}>{"┃"}</text>
          <text fg={t.subtle} wrapMode="none">{`  ${meta}`}</text>
        </box>
        {contextOnNextRow && (
          <box height={1} flexDirection="row" flexShrink={0}>
            <text fg={barColor} flexShrink={0}>{"┃"}</text>
            <text fg={t.subtle} wrapMode="none">{`  ${truncate(context, Math.max(8, width - 3))}`}</text>
          </box>
        )}
      </box>
      <box height={1} flexShrink={0}>
        <text wrapMode="none">
          <span fg={barColor} attributes={shellMode ? TextAttributes.BOLD : undefined}>{"╹"}</span>
          <span fg={t.raised}>{"▀".repeat(Math.max(0, width - 1))}</span>
        </text>
      </box>
      <box height={1} flexDirection="row" justifyContent="space-between" flexShrink={0}>
        {running ? (
          <InterruptIndicator label={interruptArmed ? "press esc again to interrupt" : "esc interrupt"} armed={interruptArmed} />
        ) : (
          <text fg={t.subtle} wrapMode="none">{left}</text>
        )}
        <text fg={t.subtle} wrapMode="none">{right}</text>
      </box>
    </box>
  );
}

/** Renders FIFO queued prompts waiting for the current turn to complete. */
function QueuedPrompts({ items, width }: { items: readonly string[]; width: number }) {
  const t = useTheme();
  if (items.length === 0) return null;
  const shown = items.slice(0, 3);
  const more = items.length - shown.length;
  return (
    <box flexDirection="column" flexShrink={0}>
      {shown.map((msg, i) => {
        const single = msg.replace(/\s+/g, " ").trim();
        const suffix = i === shown.length - 1 && more > 0 ? `  (+${more} more)` : "";
        return (
          <box key={i} height={1} flexDirection="row" backgroundColor={t.element}>
            <text fg={t.subtle} flexShrink={0}>{"┃ queued  "}</text>
            <text fg={t.muted} wrapMode="none">{truncate(single, Math.max(8, width - 11 - suffix.length))}</text>
            {suffix ? <text fg={t.subtle} wrapMode="none">{suffix}</text> : null}
          </box>
        );
      })}
    </box>
  );
}

/** OpenCode v2's animated block indicator ("■■■■■⬝⬝⬝ esc interrupt") while a turn runs. */
function InterruptIndicator({ label, armed = false }: { label: string; armed?: boolean }) {
  const t = useTheme();
  const frame = useFrame();
  const total = 8;
  const filled = (frame % total) + 1;
  const blocks = Array.from({ length: total }, (_, i) => (i < filled ? "■" : "⬝")).join("");
  return (
    <text wrapMode="none">
      <span fg={armed ? t.warning : t.accent}>{` ${blocks} `}</span>
      <span fg={armed ? t.warning : t.text} attributes={armed ? TextAttributes.BOLD : TextAttributes.NONE}>{label}</span>
    </text>
  );
}

export function SlashMenu({ matches, selected, width }: { matches: SlashCommand[]; selected: string | null; width: number }) {
  const t = useTheme();
  if (matches.length === 0) return null;
  const max = 6;
  const index = matches.findIndex((c) => c.name === selected);
  const start = Math.max(0, Math.min(index - max + 1, matches.length - max));
  const shown = matches.slice(start, start + max);
  const nameW = Math.max(...shown.map((c) => c.name.length)) + 1;
  // OpenCode draws the menu inside the prompt block: bars on both edges of each row.
  const inner = Math.max(10, width - 4);
  return (
    <box flexDirection="column" flexShrink={0}>
      {shown.map((c, i) => {
        const sel = start + i === index;
        const argHint = c.argHint ? `${c.argHint}  ` : "";
        const body = `/${c.name.padEnd(nameW)}${argHint} ${truncate(c.hint ?? c.title, Math.max(8, inner - nameW - 2 - argHint.length))}`;
        return (
          <box key={c.name} height={1} backgroundColor={sel ? t.element : undefined} flexDirection="row">
            <text fg={t.accent} flexShrink={0}>{sel ? "▌" : "┃"}</text>
            <text wrapMode="none" flexGrow={1}>
              <span fg={t.accent}>{body}</span>
            </text>
            <text fg={t.accent} flexShrink={0}>{"┃"}</text>
          </box>
        );
      })}
    </box>
  );
}
