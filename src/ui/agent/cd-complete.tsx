import { useEffect, useRef, useState } from "react";
import type { RuntimeManager } from "../../paseo/runtime-manager";
import { useTheme } from "../../theme/theme";
import { longestCommonPrefix } from "../../util/text";
import { truncate } from "../text";
import { filterFolderEntries, parseCdDraft, resolveCdInput } from "../modals/folder-complete";

/**
 * Live `/cd` directory proposals above the composer: empty argument lists `.` (`baseDir`),
 * ↑/↓ highlights a directory, Tab descends into it, and Enter switches to it.
 */
export function useCdAutocomplete(opts: {
  hostId: string | null | undefined;
  baseDir: string | null | undefined;
  draftText: string;
  getLiveDraft?: () => string;
  active: boolean;
  runtimes: RuntimeManager;
}) {
  const { hostId, baseDir, draftText, getLiveDraft, active, runtimes } = opts;
  const cdArg = active ? parseCdDraft(draftText) : null;
  const target = cdArg !== null ? resolveCdInput(cdArg, baseDir) : null;
  const listings = useRef(new Map<string, string[]>());
  const [, bump] = useState(0);
  const pickRef = useRef<string | null>(null);
  const [pickedName, setPickedName] = useState<string | null>(null);

  const setPick = (name: string | null) => {
    pickRef.current = name;
    setPickedName(name);
  };

  useEffect(() => {
    if (cdArg === null) {
      listings.current.clear();
      if (pickRef.current !== null) setPick(null);
    }
  }, [cdArg === null]);

  useEffect(() => {
    if (!hostId || !target) return;
    const listDir = target.listDir;
    if (listings.current.has(listDir)) return;
    const runtime = runtimes.get(hostId) as { listDirs?: (p: string) => Promise<string[]> } | undefined;
    if (!runtime?.listDirs) return;
    let alive = true;
    runtime.listDirs(listDir)
      .then((items) => {
        if (!alive) return;
        listings.current.set(listDir, items);
        bump((n) => n + 1);
      })
      .catch(() => {
        if (!alive) return;
        listings.current.set(listDir, []);
        bump((n) => n + 1);
      });
    return () => {
      alive = false;
    };
  }, [hostId, target?.listDir, runtimes]);

  const liveState = () => {
    const text = getLiveDraft ? getLiveDraft() : draftText;
    const arg = active ? parseCdDraft(text) : null;
    if (arg === null) return null;
    const tgt = resolveCdInput(arg, baseDir);
    const known = listings.current.get(tgt.listDir);
    const items = known ? filterFolderEntries(known, tgt.prefix) : [];
    return { text, tgt, items };
  };

  const known = target ? listings.current.get(target.listDir) : undefined;
  const candidates = target && known ? filterFolderEntries(known, target.prefix) : [];

  const move = (dir: 1 | -1): boolean => {
    const state = liveState();
    if (!state || state.items.length === 0) return false;
    const i = state.items.findIndex((c) => c === pickRef.current);
    const next = i < 0 ? (dir > 0 ? 0 : state.items.length - 1) : (i + dir + state.items.length) % state.items.length;
    setPick(state.items[next]!);
    return true;
  };

  const completeTab = (): string | null => {
    const state = liveState();
    if (!state) return null;
    const { text, tgt, items } = state;
    if (pickRef.current && items.includes(pickRef.current)) {
      return `/cd ${tgt.dir}${pickRef.current}/`;
    }
    if (items.length === 1) {
      return `/cd ${tgt.dir}${items[0]!}/`;
    }
    if (items.length > 1) {
      const common = longestCommonPrefix(items);
      if (common.length > tgt.prefix.length) return `/cd ${tgt.dir}${common}`;
      if (text.trimStart() === "/cd") return "/cd ";
      return `/cd ${tgt.dir}${items[0]!}/`;
    }
    if (text.trimStart() === "/cd") return "/cd ";
    return text;
  };

  const pickedPath = (): string | null => {
    const state = liveState();
    if (!state || !pickRef.current || !state.items.includes(pickRef.current)) return null;
    return `${state.tgt.dir}${pickRef.current}`;
  };

  return {
    isCdDraft: cdArg !== null,
    isLiveCd: () => (active ? parseCdDraft(getLiveDraft ? getLiveDraft() : draftText) !== null : false),
    dir: target?.dir ?? "",
    candidates,
    selected: pickedName && candidates.includes(pickedName) ? pickedName : null,
    hasPick: () => {
      const state = liveState();
      return !!state && pickRef.current !== null && state.items.includes(pickRef.current);
    },
    resetPick: () => setPick(null),
    move,
    completeTab,
    pickedPath,
  };
}

export function CdMenu({ dir, candidates, selected, width, onSelect }: {
  dir: string;
  candidates: string[];
  selected: string | null;
  width: number;
  onSelect?: (fullDir: string) => void;
}) {
  const t = useTheme();
  if (candidates.length === 0) return null;
  const max = 6;
  const index = candidates.findIndex((c) => c === selected);
  const start = Math.max(0, Math.min(index - max + 1, candidates.length - max));
  const shown = candidates.slice(start, start + max);
  const inner = Math.max(10, width - 4);
  return (
    <box flexDirection="column" flexShrink={0}>
      {shown.map((name, i) => {
        const sel = start + i === index;
        const body = ` ${truncate(`${dir}${name}/`, inner)}`;
        return (
          <box
            key={name}
            height={1}
            backgroundColor={sel ? t.element : undefined}
            flexDirection="row"
            onMouseDown={(e) => {
              if (e.button !== 0) return;
              onSelect?.(`${dir}${name}`);
            }}
          >
            <text fg={t.accent} flexShrink={0}>{sel ? "▌" : "┃"}</text>
            <text wrapMode="none" flexGrow={1}>
              <span fg={sel ? t.text : t.accent}>{body}</span>
            </text>
            <text fg={t.accent} flexShrink={0}>{"┃"}</text>
          </box>
        );
      })}
    </box>
  );
}
