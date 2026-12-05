/**
 * "Add folder": opens a directory as a workspace on the active daemon, the same
 * operation Desktop's folder picker performs. Typing a path that doesn't exist can
 * create it (ctrl+g) instead of failing silently.
 */
import { TextAttributes } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { homedir } from "node:os";
import { join, posix } from "node:path";
import { useEffect, useRef, useState } from "react";
import { selection } from "../../keyboard/commands";
import { useApp } from "../../stores/context";
import { useTheme } from "../../theme/theme";
import { Overlay } from "./Overlay";
import { completeFolder, filterFolderEntries, splitFolderInput } from "./folder-complete";

/** Expands `~`, resolves relative paths against `baseDir` when given, and strips quotes/trailing slashes. */
export function normalizeFolderPath(input: string, home = homedir(), baseDir?: string): { path: string } | { error: string } {
  let s = input.trim().replace(/^['"]+|['"]+$/g, "");
  if (!s) return { error: "Enter a folder, e.g. ~/Lab/new-project" };
  if (s === "~") s = home;
  else if (s.startsWith("~/")) s = join(home, s.slice(2));
  else if (!s.startsWith("/") && baseDir?.startsWith("/")) s = posix.resolve(baseDir, s);
  if (!s.startsWith("/")) return { error: "Use an absolute path (the daemon, not your shell, resolves it)" };
  return { path: s.replace(/\/+$/, "") || "/" };
}

function candidateFullPath(currentInput: string, name: string, home = homedir()): string {
  const { dir } = splitFolderInput(currentInput === "~" ? "~/" : currentInput);
  const base = dir || `${home.replace(/\/+$/, "") || ""}/`;
  return `${base}${name}`;
}

export function AddFolderModal({ thenAgent, initialPath = "" }: { thenAgent?: boolean; initialPath?: string } = {}) {
  const t = useTheme();
  const { ui, store, runtimes } = useApp();
  const { width } = useTerminalDimensions();
  const autoList = Boolean(initialPath);
  const [path, setPath] = useState(initialPath);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [candidates, setCandidates] = useState<string[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const pathRef = useRef(path);
  pathRef.current = path;
  const candidatesRef = useRef<string[]>([]);
  candidatesRef.current = candidates;
  const selectedRef = useRef(-1);
  const inFlight = useRef(false);
  /** Directory listings, so Tab and path edits are instant after the first look. */
  const listings = useRef(new Map<string, string[]>());

  const pickIndex = (idx: number) => {
    selectedRef.current = idx;
    setSelectedIndex(idx);
  };

  const fetchEntries = async (listDir: string): Promise<string[] | null> => {
    const cached = listings.current.get(listDir);
    if (cached) return cached;
    const { hostId } = selection({ ui, store });
    const runtime = hostId ? (runtimes.get(hostId) as { listDirs?: (p: string) => Promise<string[]> } | undefined) : undefined;
    if (!runtime?.listDirs) return null;
    const entries = await runtime.listDirs(listDir);
    listings.current.set(listDir, entries);
    return entries;
  };

  const listForPath = async (targetInput: string) => {
    const probe = completeFolder(targetInput, [], homedir());
    try {
      const entries = await fetchEntries(probe.listDir);
      if (!entries) return;
      const { prefix } = splitFolderInput(targetInput === "~" ? "~/" : targetInput);
      const next = filterFolderEntries(entries, prefix);
      candidatesRef.current = next;
      setCandidates(next);
      pickIndex(-1);
    } catch {
      candidatesRef.current = [];
      setCandidates([]);
      pickIndex(-1);
    }
  };

  useEffect(() => {
    if (!autoList) return;
    if (!path.trim()) {
      candidatesRef.current = [];
      setCandidates([]);
      pickIndex(-1);
      return;
    }
    let alive = true;
    const probe = completeFolder(path, [], homedir());
    const { prefix } = splitFolderInput(path === "~" ? "~/" : path);
    fetchEntries(probe.listDir)
      .then((entries) => {
        if (!alive || !entries) return;
        const next = filterFolderEntries(entries, prefix);
        candidatesRef.current = next;
        setCandidates(next);
        pickIndex(-1);
      })
      .catch(() => {
        if (!alive) return;
        candidatesRef.current = [];
        setCandidates([]);
        pickIndex(-1);
      });
    return () => {
      alive = false;
    };
  }, [autoList, path]);

  /** Opens the folder; with `agent`, also starts a new agent in it (the sidebar's "not in the list yet" case). */
  const submit = async (create: boolean, agent = false, overridePath?: string) => {
    if (inFlight.current) return;
    const parsed = normalizeFolderPath(overridePath ?? pathRef.current);
    if ("error" in parsed) return setError(parsed.error);
    const { hostId } = selection({ ui, store });
    if (!hostId) return setError("No active host");
    const runtime = runtimes.get(hostId);
    if (!runtime) return setError("Host not connected");
    inFlight.current = true;
    setBusy(true);
    try {
      const handle = await runtime.openFolder(parsed.path, create);
      ui.actions.selectWorkspace(hostId, handle.id);
      ui.actions.setPickerOpen(false);
      if (agent) {
        const label = parsed.path.split("/").filter(Boolean).pop() ?? parsed.path;
        ui.actions.openModal({ kind: "newAgent", target: { hostId, workspaceId: handle.id, cwd: parsed.path, label } });
        return;
      }
      ui.actions.closeModal();
      ui.actions.setFocus("composer");
      ui.actions.toast(`Opened ${parsed.path}`, "success");
    } catch (err) {
      setError(`${err instanceof Error ? err.message : String(err)}${create ? "" : " · ctrl+g creates it"}`);
      inFlight.current = false;
      setBusy(false);
    }
  };

  const complete = async () => {
    const current = pathRef.current;
    const probe = completeFolder(current, [], homedir());
    let entries: string[] | null;
    try {
      entries = await fetchEntries(probe.listDir);
    } catch {
      candidatesRef.current = [];
      setCandidates([]);
      pickIndex(-1);
      setError(`Can't read ${probe.listDir}`);
      return;
    }
    if (!entries) return;
    const done = completeFolder(current, entries, homedir());
    pathRef.current = done.value;
    setPath(done.value);
    // A single match is already in the field; when autoList is active its own effect lists inside it.
    const next = done.candidates.length > 1 ? done.candidates : [];
    candidatesRef.current = next;
    setCandidates(next);
    pickIndex(-1);
    setError(null);
  };

  useKeyboard((k) => {
    if (busy) return;
    if (k.name === "escape") return ui.actions.closeModal();
    if (k.name === "down" && !k.ctrl && !k.meta && !k.shift) {
      const list = candidatesRef.current;
      if (list.length === 0) return;
      k.preventDefault?.();
      const cur = selectedRef.current;
      pickIndex(cur < 0 ? 0 : (cur + 1) % list.length);
      return;
    }
    if (k.name === "up" && !k.ctrl && !k.meta && !k.shift) {
      const list = candidatesRef.current;
      if (list.length === 0) return;
      k.preventDefault?.();
      const cur = selectedRef.current;
      pickIndex(cur <= 0 ? list.length - 1 : cur - 1);
      return;
    }
    if (k.name === "tab" && !k.shift) {
      k.preventDefault?.();
      const list = candidatesRef.current;
      const picked = selectedRef.current >= 0 ? list[selectedRef.current] : undefined;
      if (picked) {
        const nextPath = `${candidateFullPath(pathRef.current, picked)}/`;
        pathRef.current = nextPath;
        setPath(nextPath);
        pickIndex(-1);
        setError(null);
        if (!autoList) void listForPath(nextPath);
        return;
      }
      return void complete();
    }
    const chosenPath = () => {
      const list = candidatesRef.current;
      const picked = selectedRef.current >= 0 ? list[selectedRef.current] : undefined;
      return picked ? candidateFullPath(pathRef.current, picked) : pathRef.current;
    };
    // "New agent" from the sidebar with nothing selected lands here: the folder is the point.
    if (k.name === "return" || k.name === "enter" || k.name === "kpenter" || (k.name === "linefeed" && !k.shift && !k.meta)) {
      k.preventDefault?.();
      return void submit(false, !!thenAgent, chosenPath());
    }
    if (k.ctrl && k.name === "n") return void submit(true, true, chosenPath()); // a folder that isn't set up yet, then an agent in it
    if (k.ctrl && k.name === "g") return void submit(true, false, chosenPath());
  });

  const max = 6;
  const start = Math.max(0, Math.min(selectedIndex - max + 1, candidates.length - max));
  const shown = candidates.slice(start, start + max);

  return (
    <Overlay
      title="Add folder"
      width={Math.min(84, Math.max(52, width - 8))}
      // As tall as its content, plus room for the completion candidates when they are showing.
      // Border (2) + label + input (3) + hint (1 with candidates, 2 without) + candidates + error.
      height={(candidates.length ? 7 : 8)
        + (candidates.length ? Math.min(max, candidates.length) + (candidates.length > max ? 1 : 0) : 0)
        + (error ? 1 : 0)}
      footer={busy ? "opening…" : "↑↓ select · tab complete · ⏎ open · ctrl+n open + new session · ctrl+g create · esc"}
    >
      <text fg={t.muted} attributes={TextAttributes.BOLD}>{"Folder"}</text>
      <box border borderStyle="rounded" borderColor={t.accent} height={3} paddingLeft={1}>
        <input
          focused={!busy}
          value={path}
          placeholder="~/Lab/my-project"
          onInput={(v: string) => {
            pathRef.current = v;
            setPath(v);
            pickIndex(-1);
            setError(null);
          }}
          textColor={t.text}
          placeholderColor={t.subtle}
          backgroundColor={t.overlay}
          focusedBackgroundColor={t.overlay}
          cursorColor={t.accent}
        />
      </box>
      {candidates.length > 0 ? (
        <box flexDirection="column" flexShrink={0}>
          {shown.map((name, i) => {
            const idx = start + i;
            const sel = idx === selectedIndex;
            return (
              <box
                key={name}
                height={1}
                backgroundColor={sel ? t.element : undefined}
                flexDirection="row"
                onMouseDown={(e) => {
                  if (e.button !== 0) return;
                  pickIndex(idx);
                  void submit(false, !!thenAgent, candidateFullPath(pathRef.current, name));
                }}
              >
                <text wrapMode="none">
                  <span fg={sel ? t.accent : t.subtle}>{sel ? "▌ " : "  "}</span>
                  <span
                    fg={sel ? t.text : idx === 0 && selectedIndex < 0 ? t.text : t.muted}
                    attributes={sel ? TextAttributes.BOLD : TextAttributes.NONE}
                  >
                    {`${name}/`}
                  </span>
                </text>
              </box>
            );
          })}
          {candidates.length > max ? <text fg={t.subtle}>{`  … ${candidates.length - max} more`}</text> : null}
        </box>
      ) : null}
      {error ? (
        <text fg={t.error} wrapMode="word">{error}</text>
      ) : (
        <text fg={t.subtle} wrapMode="word">
          {/* With candidates on screen the dialog stays compact: one line instead of the explainer. */}
          {candidates.length ? "ctrl+n opens it and starts a session there" : "The folder becomes a workspace on this daemon. A git repository gets its branches and worktrees."}
        </text>
      )}
    </Overlay>
  );
}
