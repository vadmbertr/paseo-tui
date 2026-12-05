import { TextAttributes, type TextareaRenderable } from "@opentui/core";
import { isDelegatedAgent, PARENT_AGENT_ID_LABEL, PARENT_SERVER_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { activeCommands, commandContext, runCommand } from "../../keyboard/dispatch";
import { confirmDeleteAgent, LOCAL_KEYS, routerEffectiveThinking, selection } from "../../keyboard/commands";
import { availableAgents, currentAgent, switchAgent } from "../../paseo/agents";
import { keyLabel, matchKey } from "../../keyboard/keys";
import { useApp, useSession, useSettings } from "../../stores/context";
import { tabsKey } from "../../stores/ui";
import { useTheme } from "../../theme/theme";
import { Skeleton } from "../motion/Motion";
import { SLASH_COMMANDS } from "../agent/slash";
import { THEMES } from "../../theme/themes";
import { agentStatusGlyph } from "../status";
import { padEnd } from "../text";
import { relativeTime } from "../time";
import { openTab, replaceTab } from "../workspace/tabs-model";
import { sessionKey } from "../sidebar/model";
import { useSelectedWorkspace } from "../workspace/use-workspace";
import { Overlay, overlayInner } from "./Overlay";
import { SelectList, type ListItem } from "./SelectList";

/**
 * Searchable theme picker (OpenCode v2 style): the highlighted theme previews live,
 * Esc throws the preview away, Enter keeps it. The current theme is marked ▪.
 */
export function ThemePickerModal() {
  const { ui, settings } = useApp();
  const t = useTheme();
  const { width } = useTerminalDimensions();
  const current = useSettings((x) => x.settings.theme);
  const original = useRef(current).current; // what Esc reverts to, whatever the preview did
  const custom = useSettings((x) => x.customThemes);
  const items: ListItem[] = [...THEMES, ...custom].map((th) => ({
    id: th.name,
    label: "label" in th && typeof th.label === "string" ? th.label : th.name,
    hint: th.name === current ? "current" : "",
    marker: { glyph: th.name === current ? "▪" : " ", color: th.name === current ? t.accent : t.subtle },
  }));
  return (
    <Overlay title="Theme" width={48} height={16} footer="⏎ keep · esc cancel">
      <SelectList
        items={items}
        initialId={current}
        width={overlayInner(48, width)}
        height={12}
        placeholder="Search themes"
        onHighlight={(it) => settings.actions.update({ theme: it.id })}
        onCancel={() => {
          settings.actions.update({ theme: original });
          ui.actions.closeModal();
        }}
        onSelect={(it) => {
          settings.actions.update({ theme: it.id });
          ui.actions.closeModal();
        }}
      />
    </Overlay>
  );
}

export function PaletteModal() {
  const { ui, store, runtimes, settings, quit } = useApp();
  const t = useTheme();
  const { width } = useTerminalDimensions();
  const ctx = commandContext() ?? { ui, store, runtimes, settings, quit: quit ?? (() => {}) };
  const cmds = activeCommands();
  const items: ListItem[] = cmds
    .filter((c) => !c.hidden && (c.when?.(ctx) ?? true))
    .map((c) => ({ id: c.id, label: c.title, hint: c.keys[0] ? keyLabel(c.keys[0]) : (c.detail?.(ctx) ?? ""), marker: { glyph: "›", color: t.subtle } }));
  return (
    <Overlay title="Commands" width={64} height={18} footer="⏎ run · esc close">
      <SelectList
        items={items}
        width={overlayInner(64, width)}
        height={14}
        placeholder="Search commands"
        onCancel={() => ui.actions.closeModal()}
        onSelect={(it) => {
          ui.actions.closeModal();
          if (commandContext()) runCommand(it.id);
          else {
            const hit = cmds.find((c) => c.id === it.id);
            if (hit && (hit.when?.(ctx) ?? true)) void Promise.resolve(hit.run(ctx)).catch(() => {});
          }
        }}
      />
    </Overlay>
  );
}

export function HelpModal() {
  const { ui } = useApp();
  const t = useTheme();
  const dims = useTerminalDimensions();
  const [scroll, setScroll] = useState(0);
  const lines = useMemo(() => {
    const out: { kind: "head" | "row"; keys?: string; title: string }[] = [];
    const groups = new Map<string, { keys: string; title: string }[]>();
    for (const c of activeCommands()) {
      if (!c.keys.length) continue;
      const g = groups.get(c.group) ?? [];
      g.push({ keys: c.keys.map(keyLabel).join("  "), title: c.title });
      groups.set(c.group, g);
    }
    for (const l of LOCAL_KEYS) {
      const g = groups.get(l.group) ?? [];
      g.push({ keys: l.keys, title: l.title });
      groups.set(l.group, g);
    }
    for (const [group, rows] of groups) {
      out.push({ kind: "head", title: group });
      for (const r of rows) out.push({ kind: "row", ...r });
    }
    out.push({ kind: "head", title: "Slash commands" });
    for (const c of [...SLASH_COMMANDS].sort((a, b) => a.name.localeCompare(b.name))) {
      out.push({ kind: "row", keys: `/${c.name}`, title: c.title });
    }
    return out;
  }, []);
  const height = Math.min(32, dims.height - 2);
  const view = height - 3;
  useKeyboard((k) => {
    if (k.name === "escape" || k.name === "q" || k.sequence === "?") return ui.actions.closeModal();
    if (k.name === "j" || k.name === "down") setScroll((s) => Math.min(Math.max(0, lines.length - view), s + 1));
    if (k.name === "k" || k.name === "up") setScroll((s) => Math.max(0, s - 1));
  });
  return (
    <Overlay title="Keyboard shortcuts" width={74} height={height} footer="esc close · keys can be remapped in config.json">
      {lines.slice(scroll, scroll + view).map((l, i) =>
        l.kind === "head" ? (
          <text key={i} fg={t.accent} attributes={TextAttributes.BOLD}>{l.title}</text>
        ) : (
          <text key={i} wrapMode="none">
            <span fg={t.text}>{`  ${padEnd(l.keys!, 28)}`}</span>
            <span fg={t.muted}>{l.title}</span>
          </text>
        ),
      )}
    </Overlay>
  );
}

/** Scrollable plain-text report (e.g. /status, /router, /skills); j/k or arrows scroll. */
export function InfoModal({ title, body }: { title: string; body: string }) {
  const { ui } = useApp();
  const t = useTheme();
  const dims = useTerminalDimensions();
  const lines = useMemo(() => body.split("\n"), [body]);
  const [scroll, setScroll] = useState(0);
  const height = Math.min(24, Math.max(6, lines.length + 2), dims.height - 2);
  const view = Math.max(1, height - 2);
  useKeyboard((k) => {
    if (k.name === "escape" || k.name === "q") return ui.actions.closeModal();
    if (k.name === "j" || k.name === "down") setScroll((s) => Math.min(Math.max(0, lines.length - view), s + 1));
    if (k.name === "k" || k.name === "up") setScroll((s) => Math.max(0, s - 1));
  });
  return (
    <Overlay title={title} width={78} height={height} footer="↑↓ scroll · esc close">
      {lines.slice(scroll, scroll + view).map((l, i) => (
        <text key={scroll + i} fg={t.text} wrapMode="none">{l || " "}</text>
      ))}
    </Overlay>
  );
}

/** Renames a session; Enter saves through the runtime, Esc throws the edit away. */
export function RenameModal({ agentId, current }: { agentId: string; current: string }) {
  const { ui, store, runtimes } = useApp();
  const t = useTheme();
  const ref = useRef<TextareaRenderable>(null);
  const save = async () => {
    const name = ref.current?.plainText.trim() ?? "";
    ui.actions.closeModal();
    if (!name) return;
    const hostId = store.getState().activeHostId;
    if (!hostId) return;
    try {
      await runtimes.get(hostId)!.renameAgent(agentId, name);
      ui.actions.toast("Renamed session", "success");
    } catch (err) {
      ui.actions.toast(err instanceof Error ? err.message : String(err), "error", 6000);
    }
  };
  useKeyboard((k) => {
    if (k.name === "escape") ui.actions.closeModal();
  });
  return (
    <Overlay title="Rename session" width={60} height={6} footer="⏎ save · esc cancel">
      <box border borderStyle="rounded" borderColor={t.accent} paddingLeft={1} paddingRight={1}>
        <textarea
          ref={ref}
          focused
          initialValue={current}
          textColor={t.text}
          focusedTextColor={t.text}
          cursorColor={t.accent}
          keyBindings={[
            { name: "return", shift: true, action: "newline" },
            { name: "return", action: "submit" },
            { name: "linefeed", action: "newline" },
          ]}
          onSubmit={() => void save()}
        />
      </box>
    </Overlay>
  );
}

export function ConfirmModal({ title, body, confirmLabel, onConfirm }: { title: string; body: string; confirmLabel: string; onConfirm: () => void }) {  const { ui } = useApp();
  const t = useTheme();
  useKeyboard((k) => {
    if (k.name === "escape" || k.name === "n") return ui.actions.closeModal();
    if (k.name === "return" || k.name === "y") {
      ui.actions.closeModal();
      onConfirm();
    }
  });
  return (
    <Overlay title={title} width={56} height={8}>
      <text fg={t.text} wrapMode="word">{body}</text>
      <box flexGrow={1} />
      <text wrapMode="none">
        <span fg={t.error} attributes={TextAttributes.BOLD}>{` ${confirmLabel} `}</span>
        <span fg={t.subtle}>{" y / ⏎     "}</span>
        <span fg={t.muted}>{"Cancel"}</span>
        <span fg={t.subtle}>{" n / esc"}</span>
      </text>
    </Overlay>
  );
}

export function ModeModal() {
  const { ui, store, runtimes } = useApp();
  const t = useTheme();
  const { width } = useTerminalDimensions();
  const sel = selection({ ui, store });
  const agents = availableAgents(sel.agent);
  const cur = currentAgent(sel.agent);
  const items: ListItem[] = agents.map((a) => ({
    id: a.id,
    label: a.label,
    detail: a.description,
    hint: a.id === cur?.id ? "current" : "",
    marker: { glyph: a.id === cur?.id ? "●" : "○", color: a.id === cur?.id ? t.accent : t.subtle },
  }));
  return (
    <Overlay title="Agent" width={64} height={Math.min(22, 6 + items.length * 2)} footer="⏎ switch · esc close">
      <SelectList
        items={items}
        filterable={false}
        initialId={cur?.id ?? undefined}
        width={overlayInner(64, width)}
        height={Math.max(2, items.length * 2)}
        onCancel={() => ui.actions.closeModal()}
        onSelect={async (it) => {
          ui.actions.closeModal();
          try {
            if (sel.agent) await switchAgent(runtimes.get(sel.hostId!)!, sel.agent, it.id);
            ui.actions.toast(`Agent: ${it.label}`, "success");
          } catch (err) {
            ui.actions.toast(String(err instanceof Error ? err.message : err), "error");
          }
        }}
      />
    </Overlay>
  );
}

export type ModelList = {
  id: string;
  label: string;
  description?: string;
  /** The upstream that serves the model inside its provider (opencode fronts many: "mistral/GLM-5.3"). */
  provider?: string;
  /** The provider the model runs on (codex, opencode…): set when lists from several are merged. */
  agentProvider?: string;
  thinkingOptions?: { id: string; label: string }[];
}[];

/** Picks the row label: the upstream provider in front when the daemon lists one
 *  (e.g. "mistral/GLM-5.3" — the same pretty name can come from several providers), and
 *  the agent provider too when a list spans several ("codex/GPT-6.2-Sol", "opencode/openai/GPT-6.2 Sol"). */
export function modelLabel(m: { label: string; provider?: string; agentProvider?: string }, across = false): string {
  const own = m.provider ? `${m.provider}/${m.label}` : m.label;
  return across && m.agentProvider ? `${m.agentProvider}/${own}` : own;
}

/** What tells models apart once several providers are listed: the provider and its own id. */
export function modelKey(m: { id: string; agentProvider?: string }): string {
  return m.agentProvider ? `${m.agentProvider}/${m.id}` : m.id;
}

/** Provider snapshot → the providers an agent can run on (enabled + ready only). */
export interface ProviderInfo {
  provider: string;
  label: string;
  defaultModeId?: string;
  modes: { id: string; label: string }[];
}

export function usableProviders(snapshot: unknown): ProviderInfo[] {
  const entries = ((snapshot as { entries?: unknown[] })?.entries ?? []) as Record<string, unknown>[];
  return entries
    .filter((e) => e.enabled !== false && (e.status === undefined || e.status === "ready"))
    .map((e) => ({
      provider: String(e.provider),
      label: String(e.label ?? e.provider),
      defaultModeId: typeof e.defaultModeId === "string" ? e.defaultModeId : undefined,
      modes: Array.isArray(e.modes) ? (e.modes as { id: string; label: string }[]).map((m) => ({ id: m.id, label: m.label ?? m.id })) : [],
    }));
}

/** One provider's models, as the change-model picker lists them. */
export interface ProviderModels {
  provider: string;
  modes: { id: string }[];
  models: ModelList;
}

/**
 * The models of every provider the agent could run on, its own first: those switch in
 * place, the others continue the conversation in a new agent (see HostRuntime.fork).
 * The rest are the providers a new agent could use, in the daemon's order; one that
 * can't list its models right now is left out, as is a snapshot that can't be read.
 */
export async function listAllModels(
  runtime: { listModels(provider: string): Promise<unknown>; providers(): Promise<unknown> },
  current: string,
): Promise<ProviderModels[]> {
  const models = normalizeModels(await runtime.listModels(current), current);
  let snapshot: unknown = null;
  try {
    snapshot = await runtime.providers();
  } catch {
    // Nothing to merge: the agent's own provider still lists.
  }
  const usable = usableProviders(snapshot);
  const modes = (p: ProviderInfo) => p.modes.map((m) => ({ id: m.id }));
  const own: ProviderModels = { provider: current, modes: modes(usable.find((p) => p.provider === current) ?? { provider: current, label: current, modes: [] }), models };
  const others = usable.filter((p) => p.provider !== current);
  const rest = await Promise.all(
    others.map(async (p): Promise<ProviderModels> => ({ provider: p.provider, modes: modes(p), models: normalizeModels(await runtime.listModels(p.provider).catch(() => null), p.provider) })),
  );
  return [own, ...rest].filter((p) => p.models.length > 0);
}

export function ModelModal() {
  const { ui, store, runtimes, settings } = useApp();
  const t = useTheme();
  const { width } = useTerminalDimensions();
  const sel = selection({ ui, store });
  const host = useSession((s) => (s.activeHostId ? s.hosts[s.activeHostId] : undefined));
  const favorites = useSettings((x) => x.settings.favoriteModels);
  const [lists, setLists] = useState<ProviderModels[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!sel.agent || !sel.hostId) return;
    listAllModels(runtimes.get(sel.hostId)!, sel.agent.provider)
      .then(setLists)
      .catch((e) => setError(String(e?.message ?? e)));
  }, []);
  useKeyboard((k) => {
    if (!lists && k.name === "escape") ui.actions.closeModal();
  });
  // A list that spans several providers says which one runs each model; the
  // descriptions go too, so it stays one line per model.
  const rows = (lists ?? []).flatMap((l) => l.models.map((m) => ({ m, other: l.provider !== sel.agent?.provider, modes: l.modes })));
  const across = new Set(rows.map((r) => r.m.agentProvider)).size > 1;
  const currentKey = sel.agent?.model ? modelKey({ id: sel.agent.model, agentProvider: sel.agent.provider }) : undefined;
  const isCurrent = (m: ModelList[number]) => modelKey(m) === currentKey;
  // ctrl+a says which host you are on (and how to log a harness in); ctrl+f pins a model.
  const onModelKey = (k: { ctrl?: boolean; name: string }, it: ListItem | undefined): boolean => {
    if (k.ctrl && k.name === "a") {
      const c = host?.connection;
      ui.actions.toast(`Host ${host?.config.label ?? "—"} (${c?.status ?? "none"}) · harness logins: ./pc login <harness>`, "info", 8000);
      return true;
    }
    if (k.ctrl && k.name === "f" && it) {
      const prev = settings.getState().settings.favoriteModels ?? [];
      const on = prev.includes(it.id);
      settings.actions.update({ favoriteModels: on ? prev.filter((f) => f !== it.id) : [...prev, it.id] });
      ui.actions.toast(on ? `Unfavorited ${it.label}` : `Favorited ${it.label}`);
      return true;
    }
    return false;
  };
  // The list groups by provider (its own first, as the daemon orders them) with the
  // favorites pinned to the top; headers are unselectable rows.
  const modelItems: ListItem[] = (lists ?? []).length > 1
    ? (lists ?? []).flatMap((l) => [
        { id: `hdr:${l.provider}`, label: l.provider, disabled: true, marker: { glyph: "─", color: t.subtle } } as ListItem,
        ...l.models.map((m) => ({ m, other: l.provider !== sel.agent?.provider })),
      ].map((entry) => ("m" in entry
        ? { id: modelKey(entry.m), label: modelLabel(entry.m, across), detail: across ? undefined : entry.m.description, hint: isCurrent(entry.m) ? "current" : entry.other ? (sel.agent?.provider === "router" ? "in-place" : "switch") : "", marker: { glyph: isCurrent(entry.m) ? "●" : "○", color: isCurrent(entry.m) ? t.accent : t.subtle } }
        : entry)))
    : rows.map(({ m, other }) => ({ id: modelKey(m), label: modelLabel(m, across), detail: across ? undefined : m.description, hint: isCurrent(m) ? "current" : other ? (sel.agent?.provider === "router" ? "in-place" : "switch") : "", marker: { glyph: isCurrent(m) ? "●" : "○", color: isCurrent(m) ? t.accent : t.subtle } }));
  const items: ListItem[] = favorites?.length
    ? [...modelItems].sort((a, b) => Number(favorites!.includes(b.id)) - Number(favorites!.includes(a.id)))
    : modelItems;
  const pick = async (key: string) => {
    ui.actions.closeModal();
    const hit = rows.find((r) => modelKey(r.m) === key);
    if (!hit) return;
    try {
      if (!hit.other) {
        await runtimes.get(sel.hostId!)!.setModel(sel.agentId!, hit.m.id);
        ui.actions.toast(`Model: ${modelLabel(hit.m, across)}`, "success");
        return;
      }
      // Switch across providers in-place (via router.switch / Alan compaction + tab replacement)
      // so the TUI stays in one single session slot instead of spawning a second tab.
      const rt = runtimes.get(sel.hostId!)!;
      const followCursor = sel.hostId && sel.workspaceId ? ui.getState().cursor === sessionKey(sel.hostId, sel.workspaceId, sel.agentId!) : false;
      const target = { provider: hit.m.agentProvider!, model: hit.m.id, modes: hit.modes };
      const res = typeof rt.compact === "function"
        ? await rt.compact(sel.agentId!, target)
        : { mode: "replaced" as const, agentId: await rt.fork(sel.agentId!, target), compactedBy: "fork" };
      if (res.mode === "replaced" && res.agentId !== sel.agentId && sel.hostId && sel.workspaceId) {
        ui.actions.updateTabs(tabsKey(sel.hostId, sel.workspaceId), (s) => replaceTab(s, sel.agentId!, res.agentId));
        // The sidebar's selection follows the session across its replaced agent id.
        if (followCursor || ui.getState().cursor === sessionKey(sel.hostId, sel.workspaceId, sel.agentId!)) {
          ui.actions.setCursor(sessionKey(sel.hostId, sel.workspaceId, res.agentId));
        }
      }
      ui.actions.setPickerOpen(false);
      ui.actions.toast(`Switched to ${modelLabel(hit.m, across)} (${res.compactedBy})`, "success", 6000);
    } catch (err) {
      ui.actions.toast(String(err instanceof Error ? err.message : err), "error", 6000);
    }
  };
  return (
    <Overlay title={`Model · ${sel.agent?.provider ?? ""}`} width={64} height={20} footer="⏎ switch · ctrl+a host · ctrl+f favorite · esc close">
      {error ? (
        <text fg={t.error}>{error}</text>
      ) : !lists ? (
        <Skeleton rows={6} width={overlayInner(64, width)} gap={0} />
      ) : (
        <SelectList
          items={items}
          initialId={currentKey}
          width={overlayInner(64, width)}
          height={16}
          placeholder="Search models"
          onKey={onModelKey}
          onCancel={() => ui.actions.closeModal()}
          onSelect={(it) => void pick(it.id)}
        />
      )}
    </Overlay>
  );
}

/** Set to make the agent fall back to the model's own default thinking level. */
const THINKING_DEFAULT = "__default__";

export function ThinkingModal() {
  const { ui, store, runtimes } = useApp();
  const t = useTheme();
  const { width } = useTerminalDimensions();
  const sel = selection({ ui, store });
  const [models, setModels] = useState<ModelList | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!sel.agent || !sel.hostId) return;
    runtimes
      .get(sel.hostId)!
      .listModels(sel.agent.provider)
      .then((r) => setModels(normalizeModels(r)))
      .catch((e) => setError(String(e?.message ?? e)));
  }, []);
  useKeyboard((k) => {
    if (!models && k.name === "escape") ui.actions.closeModal();
  });
  // Snapshots carry "default" (or nothing at all) when the agent runs the model's own level.
  const current = routerEffectiveThinking(sel.agent);
  const model = models?.find((m) => m.id === sel.agent?.model);
  const empty = model && !(model.thinkingOptions?.length ?? 0) ? (
    <text fg={t.subtle} wrapMode="word">{`"${modelLabel(model)}" has no thinking levels to pick from.`}</text>
  ) : null;
  const items = [
    { id: THINKING_DEFAULT, label: "Model default", hint: current ? "" : "current", marker: { glyph: current ? "○" : "●", color: current ? t.subtle : t.accent } },
    ...(model?.thinkingOptions ?? []).map((o) => ({ id: o.id, label: o.label, hint: o.id === current ? "current" : "", marker: { glyph: o.id === current ? "●" : "○", color: o.id === current ? t.accent : t.subtle } })),
  ];
  return (
    <Overlay title={`Thinking · ${model ? modelLabel(model) : sel.agent?.model ?? ""}`} width={64} height={Math.min(20, 6 + items.length * 2)} footer="⏎ switch · esc close">
      {error ? (
        <text fg={t.error}>{error}</text>
      ) : !models ? (
        <Skeleton rows={4} width={overlayInner(64, width)} gap={0} />
      ) : !model ? (
        <text fg={t.subtle} wrapMode="word">{"This agent's model isn't in the provider's list (it may have changed since)."}</text>
      ) : (
        empty ?? (
          <SelectList
            items={items}
            filterable={false}
            initialId={current ?? THINKING_DEFAULT}
            width={overlayInner(64, width)}
            height={items.length}
            onCancel={() => ui.actions.closeModal()}
            onSelect={async (it) => {
              ui.actions.closeModal();
              try {
                // The provider can answer with a notice (e.g. it cannot apply the change): show that as-is.
                const notice = (await runtimes.get(sel.hostId!)!.setThinking(sel.agentId!, it.id === THINKING_DEFAULT ? null : it.id)) as { type?: string; message?: string } | null;
                if (notice?.message) ui.actions.toast(notice.message, notice.type === "error" ? "error" : "info", 6000);
                else ui.actions.toast(`Thinking: ${it.label}`, "success");
              } catch (err) {
                ui.actions.toast(String(err instanceof Error ? err.message : err), "error");
              }
            }}
          />
        )
      )}
    </Overlay>
  );
}

/** Filterable list of top-level agents or the active agent's direct children, newest first. */
export function AgentsModal({ subagents = false }: { subagents?: boolean }) {
  const { ui, store } = useApp();
  const t = useTheme();
  const { width, height } = useTerminalDimensions();
  const { host, workspace, workspaceId, key, tabs, agents } = useSelectedWorkspace();
  const parent = tabs.active ? host?.agents[tabs.active] : undefined;
  const listed = subagents ? agents.filter((a) =>
    parent && a.id !== parent.id && a.labels?.[PARENT_AGENT_ID_LABEL] === parent.id &&
    (!host?.serverId || a.labels[PARENT_SERVER_ID_LABEL] === host.serverId),
  ) : agents.filter((a) => !isDelegatedAgent(a));
  const items: ListItem[] = listed.map((a) => {
    const waiting = !!a.pendingPermissions?.length;
    const status = waiting ? "waiting for input" : a.status;
    return {
      id: a.id,
      label: a.title || (subagents ? "Untitled subagent" : "Untitled session"),
      detail: [a.model ?? a.provider, relativeTime(a.updatedAt)].filter(Boolean).join(" · "),
      hint: subagents ? status : a.id === tabs.active ? "current" : "",
      marker: agentStatusGlyph(a.status, waiting || !!a.requiresAttention, t),
    };
  });
  useKeyboard((k) => {
    if (!items.length && k.name === "escape") ui.actions.closeModal();
  });
  const picker = subagents ? "Subagents" : "Sessions";
  const label = subagents ? parent?.title : workspace?.title ?? workspaceId;
  const modalHeight = Math.min(20, height - 2, 6 + items.length * 2);
  const footer = items.length ? `⏎ open as a tab · ${subagents ? "" : "X delete · "}esc close` : "esc close";
  return (
    <Overlay title={label ? `${picker} · ${label}` : picker} width={64} height={modalHeight} footer={footer}>
      {items.length === 0 ? (
        <text fg={t.subtle} wrapMode="word">{subagents ? "No subagents for this session in this workspace." : "No sessions in this workspace yet. Press ctrl+x n to start one."}</text>
      ) : (
        <SelectList
          items={items}
          initialId={tabs.active ?? undefined}
          width={overlayInner(64, width)}
          height={Math.min(modalHeight - 2, items.length * 2 + 2)}
          placeholder={subagents ? "Search subagents" : "Search sessions"}
          onKey={(k, it) => {
            if (subagents || !matchKey(k, "X")) return false;
            const agent = it && host?.agents[it.id];
            if (agent) confirmDeleteAgent({ ui, store }, agent);
            return true;
          }}
          onCancel={() => ui.actions.closeModal()}
          onSelect={(it) => {
            ui.actions.closeModal();
            if (!key) return;
            ui.actions.updateTabs(key, (s) => openTab(s, it.id, { after: "active" }));
            ui.actions.setPickerOpen(false);
            if (subagents) {
              ui.actions.setDiffPath(null);
              ui.actions.setFilePath(null);
              ui.actions.setFocus("main");
            }
          }}
        />
      )}
    </Overlay>
  );
}

/** listModels payload → simple list (tolerates field-name differences across daemon versions).
 *  `agentProvider` tags each model with the provider that was listed, for the pickers that merge several. */
export function normalizeModels(r: unknown, agentProvider?: string): ModelList {
  const raw = (r as { models?: unknown[] })?.models;
  const list = Array.isArray(raw) ? raw : Array.isArray(r) ? r : [];
  return (list as Record<string, unknown>[])
    .map((m) => {
      const id = String(m.id ?? m.modelId ?? m.value ?? "");
      // metadata.providerId names the upstream that serves this model (e.g.
      // "mistral" inside the opencode provider); ids like "openai/gpt-5" carry it in front.
      const meta = (m.metadata ?? {}) as Record<string, unknown>;
      const provider =
        typeof meta.providerId === "string" && meta.providerId
          ? meta.providerId
          : id.includes("/")
            ? id.slice(0, id.indexOf("/"))
            : undefined;
      return {
        id,
        label: String(m.label ?? m.name ?? m.displayName ?? m.id ?? ""),
        description: typeof m.description === "string" ? m.description : undefined,
        provider,
        ...(agentProvider ? { agentProvider } : {}),
        thinkingOptions: Array.isArray(m.thinkingOptions)
          ? (m.thinkingOptions as Record<string, unknown>[]).filter((o) => typeof o?.id === "string").map((o) => ({ id: String(o.id), label: String(o.label ?? o.id) }))
          : undefined,
      };
    })
    .filter((m) => m.id);
}
