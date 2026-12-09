import { homedir } from "node:os";
import { posix } from "node:path";
import { longestCommonPrefix } from "../../util/text";

/**
 * Shell-style path splitting and completion for folder pickers and `/cd`.
 * Pure: callers supply the directory entries, so the rules are testable without a daemon.
 */

/** The directory to list and the partial name inside it. `~/a/b` → dir `~/a/`, prefix `b`. */
export function splitFolderInput(input: string): { dir: string; prefix: string } {
  if (input === "~") return { dir: "~/", prefix: "" };
  const cut = input.lastIndexOf("/");
  if (cut < 0) return { dir: "", prefix: input };
  return { dir: input.slice(0, cut + 1), prefix: input.slice(cut + 1) };
}

export interface Completion {
  /** The input after completing as far as the matches allow. */
  value: string;
  /** Matching directory names, for the candidate list. */
  candidates: string[];
  /** Absolute directory that was listed (after `~` expansion), for the caller to fetch. */
  listDir: string;
}

/** Filters directory names against `prefix`; dot-directories only appear when `prefix` starts with `.`. */
export function filterFolderEntries(entries: string[], prefix: string): string[] {
  return entries
    .filter((name) => (prefix.startsWith(".") || !name.startsWith(".")) && name.startsWith(prefix))
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Completes `input` from the directory entries of its parent.
 * One match fills it in (with a trailing slash); several extend to the common prefix.
 * Dot-directories only match when the typed prefix starts with a dot, as in a shell.
 */
export function completeFolder(input: string, entries: string[], home: string): Completion {
  const { dir, prefix } = splitFolderInput(input);
  const expanded = dir === "" ? `${home}/` : dir === "~/" ? `${home}/` : dir.startsWith("~/") ? `${home}/${dir.slice(2)}` : dir;
  const candidates = filterFolderEntries(entries, prefix);
  if (candidates.length === 0) return { value: input, candidates, listDir: expanded };
  if (candidates.length === 1) return { value: `${dir}${candidates[0]}/`, candidates, listDir: expanded };
  const common = longestCommonPrefix(candidates);
  return { value: common.length > prefix.length ? `${dir}${common}` : input, candidates, listDir: expanded };
}

/** Extracts the path argument of a `/cd` composer draft, or `null` when the draft is not `/cd`. */
export function parseCdDraft(draft: string): string | null {
  const t = draft.trimStart();
  if (/\n/.test(t)) return null;
  const m = /^\/cd(?:\s+(.*))?$/i.exec(t);
  if (!m) return null;
  return m[1] ?? "";
}

export interface CdTarget {
  /** Prefix kept before each candidate name when displaying or completing (e.g. `""`, `"src/"`, `"../"`). */
  dir: string;
  /** Partial directory name filtered inside `listDir`. */
  prefix: string;
  /** Absolute directory path (ending in `/`) to list on the daemon. */
  listDir: string;
}

/** Resolves the directory to list for `/cd [arg]`, where an empty `arg` stands for `.` (`baseDir`). */
export function resolveCdInput(rawArg: string, baseDir?: string | null, home = homedir()): CdTarget {
  const clean = rawArg.replace(/^['"]+|['"]+$/g, "");
  let dir: string;
  let prefix: string;
  if (clean === "") {
    dir = "";
    prefix = "";
  } else if (clean === "~") {
    dir = "~/";
    prefix = "";
  } else if (clean === ".") {
    dir = "";
    prefix = ".";
  } else if (clean === "..") {
    dir = "../";
    prefix = "";
  } else {
    ({ dir, prefix } = splitFolderInput(clean));
  }

  const root = baseDir?.startsWith("/") ? (baseDir.replace(/\/+$/, "") || "/") : (home.replace(/\/+$/, "") || "/");
  let listDir: string;
  if (dir === "") {
    listDir = root === "/" ? "/" : `${root}/`;
  } else if (dir === "~/" || dir.startsWith("~/")) {
    const p = posix.resolve(home, dir.slice(2));
    listDir = p === "/" ? "/" : `${p}/`;
  } else if (dir.startsWith("/")) {
    const p = posix.normalize(dir);
    listDir = p.endsWith("/") ? p : `${p}/`;
  } else {
    const p = posix.resolve(root, dir);
    listDir = p === "/" ? "/" : `${p}/`;
  }
  return { dir, prefix, listDir };
}
