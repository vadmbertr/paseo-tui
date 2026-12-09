/**
 * Slash commands typed into the composer ("/fork"). Kept pure apart from the action
 * bodies, so the matching rules (partial names, ambiguity, arguments) are unit-tested.
 * Every command has a single canonical OpenCode-aligned name (no duplicate aliases).
 * A "/..." line that matches no built-in command is passed through to the active
 * session, which may know harness-native commands and skills of its own.
 */
import { existsSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import type { RuntimeManager } from "../../paseo/runtime-manager";
import { timelineKey, type SessionStore } from "../../stores/session";
import { tabsKey, type UiStore } from "../../stores/ui";
import type { SettingsStore } from "../../stores/settings";
import { confirmDeleteAgent, createQuickAgent, defaultStartDirectory, selection } from "../../keyboard/commands";
import { currentAgent } from "../../paseo/agents";
import { currentPermissions, permissionLabel, setPermissions } from "../../paseo/permissions";
import { normalizeFolderPath } from "../modals/AddFolderModal";
import { sessionKey } from "../sidebar/model";
import { runCommand } from "../../keyboard/dispatch";
import { copyForUser } from "../../util/clipboard";
import { longestCommonPrefix } from "../../util/text";
import { truncate } from "../text";
import * as T from "../workspace/tabs-model";
import { composerHandle } from "./composer-handle";
import type { TimelineEntry } from "../../paseo/timeline";

export interface SlashCtx {
  ui: UiStore;
  store: SessionStore;
  runtimes: RuntimeManager;
  settings?: SettingsStore;
  quit?: () => void;
  /** The trimmed composer line the command was typed into (e.g. "/rename new name"). */
  line?: string;
}

export interface SlashCommand {
  /** Single canonical command name without the leading slash. */
  name: string;
  title: string;
  hint?: string;
  /** Set when the command takes free-form arguments after the name. */
  acceptsArgs?: boolean;
  argHint?: string;
  when?: (ctx: SlashCtx) => boolean;
  run: (ctx: SlashCtx, args?: string) => void | Promise<void>;
}

const active = (ctx: SlashCtx) => selection({ ui: ctx.ui, store: ctx.store });

/** The active session's live timeline, or null when nothing is open. */
function activeTimeline(ctx: SlashCtx) {
  const { hostId, agentId } = active(ctx);
  if (!hostId || !agentId) return null;
  return ctx.store.getState().timelines[timelineKey(hostId, agentId)] ?? null;
}

/** Runs `paseo-router <sub>` (or `pc-xerj`/`xerj` for the index command) and returns its output. */
function capture(argv: string[]): string {
  const proc = Bun.spawnSync(argv, { stdout: "pipe", stderr: "pipe" });
  return [proc.stdout.toString(), proc.stderr.toString()].filter(Boolean).join("\n").trim();
}

/** The active conversation as Markdown, for /export. */
export function exportTimelineMarkdown(entries: TimelineEntry[], meta?: { title?: string; provider?: string; model?: string }): string {
  const out: string[] = [];
  if (meta?.title) out.push(`# ${meta.title}`, "");
  const metaLine = [meta?.provider, meta?.model].filter(Boolean).join(" · ");
  if (metaLine) out.push(`_${metaLine}_`, "");
  for (const e of entries) {
    const it = e.item;
    switch (it.type) {
      case "user_message":
        out.push(`## You`, "", it.text.trim(), "");
        break;
      case "assistant_message":
        if (it.text.trim()) out.push(`## Assistant`, "", it.text.trim(), "");
        break;
      case "reasoning":
        if (it.text.trim()) out.push(`> ${it.text.trim().replace(/\n/g, "\n> ")}`, "");
        break;
      case "tool_call":
        out.push(`- tool **${it.name}** (${it.status ?? "done"})`);
        break;
      case "todo":
        for (const t of it.items) out.push(`- [${t.completed || t.status === "completed" ? "x" : " "}] ${t.text}`);
        break;
      case "error":
        out.push(`> **Error:** ${it.message}`, "");
        break;
    }
  }
  return `${out.join("\n").trimEnd()}\n`;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  // ── Session & OpenCode flow ──────────────────────────────────────────────
  {
    name: "new",
    title: "Start a new session",
    hint: "opens router orchestrator with default model & reasoning",
    run: async (c) => {
      await createQuickAgent(c);
    },
  },
  {
    name: "sessions",
    title: "List this workspace's sessions",
    hint: "pick one to open as a tab",
    when: (c) => !!active(c).workspaceId,
    run: (c) => {
      if (c.ui.getState().narrowLayout) {
        c.ui.actions.setFocus("sidebar");
        return c.ui.actions.openModal({ kind: "workspaceTree" });
      }
      c.ui.actions.openModal({ kind: "agents" });
    },
  },
  {
    name: "agents",
    title: "Switch agent",
    hint: "Orchestrator · Build · Plan",
    when: (c) => !!active(c).agent,
    run: (c) => c.ui.actions.openModal({ kind: "mode" }),
  },
  {
    name: "models",
    title: "Switch model",
    when: (c) => !!active(c).agent,
    run: (c) => c.ui.actions.openModal({ kind: "model" }),
  },
  {
    name: "variants",
    title: "Switch reasoning level",
    when: (c) => !!active(c).agent,
    run: (c) => c.ui.actions.openModal({ kind: "thinking" }),
  },
  {
    name: "btw",
    title: "Ask a quick side question without touching this session",
    hint: "runs read-only in the background",
    acceptsArgs: true,
    argHint: "<question>",
    when: (c) => !!active(c).agent,
    run: async (c, args) => {
      const question = args?.trim();
      if (!question) {
        c.ui.actions.toast("Usage: /btw <question>", "info", 5000);
        return;
      }
      const { hostId, agentId } = active(c);
      if (!hostId || !agentId) return;
      c.ui.actions.toast("Asking /btw…", "info", 6000);
      const answer = await c.runtimes.get(hostId)!.askBtw(agentId, question);
      c.ui.actions.openModal({ kind: "info", title: `/btw · ${truncate(question, 48)}`, body: answer });
    },
  },
  { name: "subagents", title: "Open this session's subagents", when: (c) => !!active(c).agent,
    run: (c) => c.ui.actions.openDock("subagents", active(c).agentId) },
  {
    name: "fork",
    title: "Fork this conversation into a new tab",
    hint: "carries the whole history up to now",
    when: (c) => !!active(c).agent,
    run: async (c) => {
      const { hostId, workspaceId, agentId } = active(c);
      if (!hostId || !workspaceId || !agentId) return;
      if (!c.ui.getState().tabs[tabsKey(hostId, workspaceId)]) return;
      const id = await c.runtimes.get(hostId)!.fork(agentId);
      c.ui.actions.updateTabs(tabsKey(hostId, workspaceId), (s) => T.openTab(s, id, { after: "active" }));
      c.ui.actions.toast("Forked into a new tab", "success");
    },
  },
  {
    name: "compact",
    title: "Compact this session via a free Alan model",
    hint: "compacts and hands over in place",
    when: (c) => !!active(c).agent && active(c).agent?.status !== "running",
    run: async (c) => {
      const { hostId, workspaceId, agentId } = active(c);
      if (!hostId || !workspaceId || !agentId) return;
      const followCursor = c.ui.getState().cursor === sessionKey(hostId, workspaceId, agentId);
      c.ui.actions.toast("Compacting session via free Alan model…", "info", 8000);
      const res = await c.runtimes.get(hostId)!.compact(agentId);
      if (res.mode === "replaced" && res.agentId !== agentId) {
        c.ui.actions.updateTabs(tabsKey(hostId, workspaceId), (s) => T.replaceTab(s, agentId, res.agentId));
        if (followCursor || c.ui.getState().cursor === sessionKey(hostId, workspaceId, agentId)) {
          c.ui.actions.setCursor(sessionKey(hostId, workspaceId, res.agentId));
        }
      }
      c.ui.actions.toast(`Compacted via ${res.compactedBy}`, "success", 6000);
    },
  },
  {
    name: "rename",
    title: "Rename this session",
    hint: "a name after the command renames right away",
    acceptsArgs: true,
    argHint: "[title]",
    when: (c) => !!active(c).agent,
    run: async (c, args) => {
      const { hostId, agentId, agent } = active(c);
      if (!agentId || !agent) return;
      const name = args?.trim();
      if (name) {
        await c.runtimes.get(hostId!)!.renameAgent(agentId, name);
        c.ui.actions.toast("Renamed session", "success");
        return;
      }
      c.ui.actions.openModal({ kind: "rename", agentId, current: agent.title || "Untitled session" });
    },
  },
  {
    name: "archive",
    title: "Archive this session…",
    hint: "undoable; the tab closes",
    when: (c) => !!active(c).agent,
    run: (c) => {
      const { agent, agentId } = active(c);
      if (!agent || !agentId) return;
      c.ui.actions.openModal({
        kind: "confirm",
        title: "Archive session?",
        body: `"${agent.title || "Untitled session"}" will be archived and its tab closed. You can still find it in Paseo Desktop.`,
        confirmLabel: "Archive",
        action: "agent.archive",
        payload: agentId,
      });
    },
  },
  { name: "delete", title: "Delete this session for good", hint: "confirms before deleting", when: (c) => !!active(c).agent, run: (c) => confirmDeleteAgent(c) },
  {
    name: "undo",
    title: "Rewind to your last message",
    hint: "removes the exchange; files too when supported",
    when: (c) => {
      const caps = active(c).agent?.capabilities;
      return !!(caps?.supportsRewindBoth || caps?.supportsRewindConversation || caps?.supportsRewindFiles);
    },
    run: async (c) => {
      const { hostId, agentId, agent } = active(c);
      if (!hostId || !agentId || !agent) return;
      const caps = agent.capabilities;
      const mode = caps?.supportsRewindBoth ? "both" : caps?.supportsRewindConversation ? "conversation" : "files";
      const entries = activeTimeline(c)?.entries ?? [];
      const target = [...entries].reverse().find((e) => e.item.type === "user_message" && (e.item.messageId ?? e.item.clientMessageId));
      if (!target || target.item.type !== "user_message") {
        return c.ui.actions.toast("No rewindable message of yours in this conversation yet", "info");
      }
      const messageId = (target.item.messageId ?? target.item.clientMessageId)!;
      await c.runtimes.get(hostId)!.rewindAgent(agentId, messageId, mode);
      c.ui.actions.toast(`Rewound to your last message (${mode})`, "success");
    },
  },

  // ── Permissions, router & host ───────────────────────────────────────────
  {
    name: "permissions",
    title: "Switch session permissions or review pending approvals",
    hint: "ask · full-access",
    acceptsArgs: true,
    argHint: "[ask|full-access]",
    when: (c) => !!active(c).agent || Object.values(active(c).host?.agents ?? {}).some((a) => (a.pendingPermissions?.length ?? 0) > 0),
    run: async (c, args) => {
      const arg = args?.trim().toLowerCase();
      if (arg) {
        if (arg !== "ask" && arg !== "full-access") {
          return c.ui.actions.toast('Use "/permissions ask" or "/permissions full-access"', "error", 5000);
        }
        const { hostId, agent } = active(c);
        if (!hostId || !agent) return c.ui.actions.toast("No active session", "error");
        await setPermissions(c.runtimes.get(hostId)!, agent, arg);
        c.ui.actions.toast(`Permissions: ${permissionLabel(arg)}`, "success");
        return;
      }
      c.ui.actions.openModal({ kind: "permissions" });
    },
  },
  {
    name: "status",
    title: "Show host, session and context status",
    run: (c) => c.ui.actions.openModal({ kind: "info", title: "Status", body: statusBody(c) }),
  },
  {
    name: "router",
    title: "paseo-box-router diagnostics",
    hint: "status · doctor · reset",
    acceptsArgs: true,
    argHint: "[status|doctor|reset]",
    run: (c, args) => {
      const sub = args?.trim().toLowerCase() || "status";
      if (sub !== "status" && sub !== "doctor" && sub !== "reset") {
        return c.ui.actions.toast(`Unknown /router command "${sub}" (use status, doctor or reset)`, "error", 6000);
      }
      if (!Bun.which("paseo-router")) return c.ui.actions.toast("paseo-router is not installed on this host", "info", 6000);
      c.ui.actions.openModal({ kind: "info", title: `paseo-router ${sub}`, body: capture(["paseo-router", sub]) || "(no output)" });
    },
  },
  {
    name: "connect",
    title: "Switch or add a host",
    hint: "harness logins: ./pc login <harness>",
    run: (c) => c.ui.actions.openModal({ kind: "hosts" }),
  },
  {
    name: "mcps",
    title: "MCP servers seen in this session's tools",
    when: (c) => !!active(c).agent,
    run: (c) => {
      const seen = new Set<string>();
      for (const e of activeTimeline(c)?.entries ?? []) {
        if (e.item.type !== "tool_call") continue;
        const m = /^mcp__([^_]+(?:_[^_]+)*?)__/.exec(e.item.name);
        if (m) seen.add(m[1]!);
      }
      const body = seen.size ? [...seen].sort().join("\n") : "No MCP tools have run in this session yet.";
      c.ui.actions.openModal({ kind: "info", title: "MCP servers", body });
    },
  },

  // ── Workspace, panels & container tools ──────────────────────────────────
  {
    name: "cd",
    title: "Change working directory",
    hint: "switches workspace folder (or opens folder picker)",
    acceptsArgs: true,
    argHint: "[path]",
    run: async (c, args) => {
      const sel = active(c);
      const baseDir = sel.agent?.cwd
        ?? sel.workspace?.workspaceDirectory
        ?? sel.workspace?.projectRootPath
        ?? (!sel.workspaceId ? defaultStartDirectory() : undefined);
      const raw = args?.trim();
      if (!raw) {
        const dir = baseDir || homedir();
        const seed = dir === "/" ? "/" : `${dir.replace(/\/+$/, "")}/`;
        return c.ui.actions.openModal({ kind: "addFolder", initialPath: seed });
      }
      if (!sel.hostId) return c.ui.actions.toast("No active host", "error");
      const runtime = c.runtimes.get(sel.hostId);
      if (!runtime) return c.ui.actions.toast("Host not connected", "error");
      const parsed = normalizeFolderPath(raw, undefined, baseDir ?? undefined);
      if ("error" in parsed) return c.ui.actions.toast(parsed.error, "error", 5000);
      const handle = await runtime.openFolder(parsed.path, false);
      c.ui.actions.selectWorkspace(sel.hostId, handle.id);
      c.ui.actions.setDiffPath(null);
      c.ui.actions.setFilePath(null);
      c.ui.actions.setFocus("composer");
      c.ui.actions.toast(`Changed directory to ${parsed.path}`, "success");
    },
  },
  {
    name: "terminal",
    title: "Toggle the workspace terminal",
    when: (c) => !!active(c).workspace || c.ui.getState().terminalOpen,
    run: (c) => c.ui.actions.toggleTerminal(),
  },
  { name: "files", title: "Show the files panel", when: (c) => !!active(c).workspace, run: (c) => c.ui.actions.openPanel("files") },
  { name: "diff", title: "Show the changes panel", when: (c) => !!active(c).workspace, run: (c) => c.ui.actions.openPanel("changes") },
  {
    name: "pr",
    title: "Show the pull request panel",
    hint: "/pr create proposes one",
    acceptsArgs: true,
    argHint: "[create]",
    when: (c) => !!active(c).workspace,
    run: (c, args) => {
      if ((args ?? "").trim().toLowerCase() === "create") return runCommand("pr.create");
      c.ui.actions.openPanel("pr");
    },
  },
  { name: "emissions", title: "Estimated LLM emissions (EcoLogits)", run: (c) => c.ui.actions.openModal({ kind: "emissions" }) },
  {
    name: "index",
    title: "Code index status (pc-xerj)",
    hint: "a path after the command indexes it",
    acceptsArgs: true,
    argHint: "[path]",
    when: () => !!Bun.which("pc-xerj"),
    run: (c, args) => {
      const path = args?.trim();
      const out = capture(path ? ["pc-xerj", "autoindex", path] : ["pc-xerj", "autoindex", "map"]);
      c.ui.actions.openModal({ kind: "info", title: `xerj ${path ? "autoindex" : "map"}`, body: out || "(no output)" });
    },
  },

  // ── Editor, export, themes & skills ──────────────────────────────────────
  {
    name: "editor",
    title: "Edit the draft in $VISUAL or $EDITOR",
    hint: "the edited text lands back in the composer",
    run: (c) => {
      const editor = process.env.VISUAL || process.env.EDITOR;
      if (!editor) return c.ui.actions.toast("Set $VISUAL or $EDITOR to edit drafts externally", "info", 6000);
      const draft = (c.line ?? "").replace(/^\/\S+\s?/, "");
      const file = join(tmpdir(), `paseo-tui-draft-${process.ppid ?? Date.now()}.md`);
      try {
        writeFileSync(file, draft);
        const proc = Bun.spawnSync([editor, file], { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
        if (!proc.success) throw new Error(`${editor} exited with code ${proc.exitCode}`);
        composerHandle.clear();
        composerHandle.insert(readFileSync(file, "utf8"));
      } catch (err) {
        c.ui.actions.toast(`Editor: ${err instanceof Error ? err.message : String(err)}`, "error", 6000);
      } finally {
        try {
          unlinkSync(file);
        } catch {
          // the temp file may never have been written
        }
      }
    },
  },
  {
    name: "copy",
    title: "Copy the last assistant reply",
    when: (c) => !!active(c).agent,
    run: async (c) => {
      const entries = activeTimeline(c)?.entries ?? [];
      const last = [...entries].reverse().find((e) => e.item.type === "assistant_message" && e.item.text.trim());
      if (!last || last.item.type !== "assistant_message") return c.ui.actions.toast("No assistant reply to copy yet", "info");
      const ok = await copyForUser(last.item.text.trim());
      c.ui.actions.toast(ok ? "Copied last assistant reply" : "No clipboard tool available here", ok ? "success" : "info");
    },
  },
  {
    name: "export",
    title: "Export this conversation as Markdown",
    hint: "a path after the command chooses the file",
    acceptsArgs: true,
    argHint: "[path]",
    when: (c) => !!active(c).agent,
    run: (c, args) => {
      const { agent, workspace } = active(c);
      const timeline = activeTimeline(c);
      if (!timeline || timeline.entries.length === 0) return c.ui.actions.toast("Nothing to export yet", "info");
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const fallback = join(agent?.cwd ?? workspace?.workspaceDirectory ?? tmpdir(), `paseo-transcript-${stamp}.md`);
      const target = args?.trim() || fallback;
      writeFileSync(target, exportTimelineMarkdown(timeline.entries, {
        title: agent?.title || undefined,
        provider: agent?.provider,
        model: agent?.model || undefined,
      }));
      c.ui.actions.toast(`Exported to ${target}`, "success", 8000);
    },
  },
  { name: "themes", title: "Switch theme…", hint: "searchable picker with live preview", run: (c) => c.ui.actions.openModal({ kind: "theme" }) },
  {
    name: "skills",
    title: "List skills & instructions in play",
    hint: "workspace AGENTS.md and skill dirs",
    run: (c) => {
      const sel = active(c);
      const cwd = sel.agent?.cwd ?? sel.workspace?.workspaceDirectory ?? defaultStartDirectory();
      const found: string[] = [];
      const scan = (dir: string, label: string) => {
        if (!existsSync(dir)) return;
        try {
          for (const f of readdirSync(dir, { withFileTypes: true })) {
            if (f.isDirectory() || f.name.endsWith(".md")) found.push(`${label}/${f.name}`);
          }
        } catch {
          // An unreadable directory is skipped, not fatal.
        }
      };
      const home = process.env.HOME ?? "";
      if (cwd) {
        if (existsSync(join(cwd, "AGENTS.md"))) found.push("AGENTS.md (workspace)");
        scan(join(cwd, ".gemini/skills"), ".gemini/skills");
        scan(join(cwd, ".opencode/skills"), ".opencode/skills");
        scan(join(cwd, ".claude/skills"), ".claude/skills");
      }
      scan(join(home, ".gemini/config/skills"), "~/.gemini/config/skills");
      scan(join(home, ".config/opencode/skills"), "~/.config/opencode/skills");
      c.ui.actions.openModal({
        kind: "info",
        title: "Skills & instructions",
        body: found.length ? found.join("\n") : "No skills or AGENTS.md found in this workspace or your user config.",
      });
    },
  },
  { name: "settings", title: "Open settings", run: (c) => c.ui.actions.openModal({ kind: "settings" }) },
  { name: "help", title: "Shortcuts and slash commands", run: (c) => c.ui.actions.openModal({ kind: "help" }) },
  { name: "exit", title: "Exit paseo-tui", run: (c) => c.quit?.() },
];

/** Live status lines for /status: connection, session, context usage, pending work. */
function statusBody(ctx: SlashCtx): string {
  const { hostId, host, workspaceId, workspace, agent, agentId } = active(ctx);
  const lines: string[] = [];
  lines.push(`Host: ${hostId ? `${host!.config.label} (${host!.connection.status})` : "none"}`);
  if (host?.serverVersion) lines.push(`Server version: ${host.serverVersion}`);
  if (workspace) lines.push(`Workspace: ${workspace.title || workspaceId}`);
  if (agent && agentId) {
    lines.push(`Provider: ${agent.provider}`);
    if (agent.model) lines.push(`Model: ${agent.model}`);
    const logicalAgent = currentAgent(agent)?.label ?? agent.currentModeId;
    if (logicalAgent) lines.push(`Agent: ${logicalAgent}`);
    lines.push(`Permissions: ${currentPermissions(agent)}`);
    if (agent.thinkingOptionId && agent.thinkingOptionId !== "default") lines.push(`Thinking: ${agent.thinkingOptionId}`);
    const routed = agent.provider === "router";
    const routerUsage = routed
      ? (agent.persistence?.metadata?.pluginProviderPersistence as { data?: { contextUsage?: typeof agent.lastUsage } } | undefined)?.data?.contextUsage
      : undefined;
    const usage = agent.lastUsage ?? routerUsage;
    if (usage?.contextWindowUsedTokens != null) {
      lines.push(`Context: ${usage.contextWindowUsedTokens}${usage.contextWindowMaxTokens ? ` / ${usage.contextWindowMaxTokens} tokens` : " tokens"}`);
    }
    lines.push(`Pending permissions: ${agent.pendingPermissions?.length ?? 0}`);
    lines.push(`Subagents: ${host ? Object.values(host.agents).filter((a) => a.labels?.[PARENT_AGENT_ID_LABEL] === agentId).length : 0}`);
    if (routed) lines.push(`Backing model: ${agent.sessionMetrics?.find((m) => m.label === "Orchestrator")?.value ?? "standby"}`);
  }
  return lines.join("\n");
}

/** The commands that apply right now. */
export function visibleSlash(ctx: SlashCtx): SlashCommand[] {
  return SLASH_COMMANDS.filter((c) => c.when?.(ctx) ?? true);
}

/**
 * The filter text of a slash entry, or null when the draft isn't one.
 * `/fo` → "fo". A space means arguments, so there is nothing left to suggest.
 */
export function slashQuery(text: string): string | null {
  const t = text.trimStart();
  if (!t.startsWith("/") || /\s/.test(t)) return null;
  return t.slice(1);
}

/** Matching commands for the current draft, sorted alphabetically by canonical name. */
export function slashMatches(text: string, list: SlashCommand[]): SlashCommand[] {
  const q = slashQuery(text);
  if (q === null) return [];
  const query = q.toLowerCase();
  return list
    .filter((c) => c.name.startsWith(query))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * What an entered line runs: an exact name (with its arguments), or a unique
 * name prefix when there are no arguments. `/fork please` is not `/fork`, an ambiguous
 * prefix runs nothing, and no match at all means the line is for the session.
 */
export function parseSlash(text: string, list: SlashCommand[]): { command: SlashCommand; args: string } | null {
  const t = text.trimStart();
  if (!t.startsWith("/")) return null;
  const words = t.slice(1).split(/\s+/).filter(Boolean);
  const token = (words[0] ?? "").toLowerCase();
  const args = words.slice(1).join(" ");
  const exact = list.find((c) => c.name === token);
  if (exact) {
    if (args && !exact.acceptsArgs) return null;
    return { command: exact, args };
  }
  if (!token || args) return null;
  const prefixed = list.filter((c) => c.name.startsWith(token));
  return prefixed.length === 1 ? { command: prefixed[0]!, args: "" } : null;
}

/**
 * The command an entered line runs: an exact name, or a unique prefix (`/fo`).
 * Ambiguous prefixes run nothing.
 */
export function resolveSlash(text: string, list: SlashCommand[]): SlashCommand | null {
  return parseSlash(text, list)?.command ?? null;
}

/**
 * Tab in the composer: fills the command the draft is heading for.
 *
 * A unique match is filled (`/fo` → `/fork`); several matches extend to what they share,
 * an already-complete name stays as it is, and an argument leaves the line alone.
 * Null means "not a command line" (so Tab can indent instead).
 */
export function slashCompletion(text: string, list: SlashCommand[]): { value: string; candidates: SlashCommand[] } | null {
  const q = slashQuery(text);
  if (q === null || q === "") return null;
  const query = q.toLowerCase();
  const candidates = slashMatches(text, list);
  if (candidates.length === 0) return null;
  if (candidates.some((c) => c.name === query)) return { value: `/${q}`, candidates };
  const shared = longestCommonPrefix(candidates.map((c) => c.name));
  if (shared.length > query.length) return { value: `/${shared}`, candidates };
  return { value: `/${candidates[0]!.name}`, candidates };
}
