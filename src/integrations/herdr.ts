/**
 * Shows the Paseo agents paseo-tui can see in herdr's sidebar.
 *
 * herdr tracks one agent per terminal pane, and only for programs running in that pane. Paseo's
 * agents live on the daemon, so paseo-tui, the one process in the pane that sees all of them,
 * reports for its pane: `working` while any agent runs, `blocked` while any waits for an answer
 * or a permission, `idle` otherwise. That is the same rollup herdr applies to tabs and workspaces.
 * See https://herdr.dev/tui/docs/add-herdr-support/
 */
import type { SessionState, SessionStore } from "../stores/session";

export type HerdrState = "idle" | "working" | "blocked";

export interface AgentSummary {
  state: HerdrState;
  working: number;
  waiting: number;
  total: number;
}

/** What the agents on every connected host add up to, or null when there is nothing to show. */
export function summarizeAgents(hosts: SessionState["hosts"]): AgentSummary | null {
  let working = 0;
  let waiting = 0;
  let total = 0;
  for (const host of Object.values(hosts)) {
    // A dropped connection leaves the last-seen status behind; it would read as "working" forever.
    if (host.connection.status !== "connected") continue;
    for (const a of Object.values(host.agents)) {
      if (a.archivedAt) continue;
      total++;
      if ((a.pendingPermissions?.length ?? 0) > 0) waiting++;
      else if (a.status === "running") working++;
    }
  }
  if (total === 0) return null;
  return { state: waiting > 0 ? "blocked" : working > 0 ? "working" : "idle", working, waiting, total };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** herdr shows this next to a blocked agent. */
export const blockedMessage = (s: AgentSummary) => `${plural(s.waiting, "Paseo agent")} waiting for you`;

export const HERDR_SOURCE = "paseo-tui";
export const HERDR_AGENT = "paseo";

export interface HerdrEnv {
  paneId: string;
  bin: string;
}

/** Only inside a herdr pane (herdr sets these for every process in it); PASEO_TUI_HERDR=0 opts out. */
export function herdrEnv(env: Record<string, string | undefined> = process.env): HerdrEnv | null {
  if (env.PASEO_TUI_HERDR === "0") return null;
  if (env.HERDR_ENV !== "1" || !env.HERDR_PANE_ID || !env.HERDR_BIN_PATH) return null;
  return { paneId: env.HERDR_PANE_ID, bin: env.HERDR_BIN_PATH };
}

export interface HerdrIo {
  /** Runs the herdr CLI in the background; failures are ignored by the caller. */
  run: (bin: string, args: string[]) => Promise<unknown>;
  /** Runs it and waits, for the one report that must land before the process exits. */
  runSync: (bin: string, args: string[]) => void;
  now: () => number;
}

const TIMEOUT_MS = 2000;
/** After a failed report, wait this long before trying again (store changes arrive many times a second). */
const RETRY_MS = 3000;

export const realIo: HerdrIo = {
  run: async (bin, args) => {
    const proc = Bun.spawn([bin, ...args], { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: TIMEOUT_MS });
    if ((await proc.exited) !== 0) throw new Error(`herdr exited with ${proc.exitCode}`);
  },
  runSync: (bin, args) => {
    Bun.spawnSync([bin, ...args], { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: TIMEOUT_MS });
  },
  now: () => Date.now(),
};

/**
 * Keeps herdr's view of this pane in step with the session store. Reports are coalesced: while
 * one is in flight only the newest wanted state is kept, and an unchanged state is never resent.
 * Returns a stop function that releases the pane, or null outside herdr.
 */
export function startHerdrReporter(store: SessionStore, env: HerdrEnv | null = herdrEnv(), io: HerdrIo = realIo): (() => void) | null {
  if (!env) return null;
  const { paneId, bin } = env;
  let seq = 0;
  // herdr drops a report whose number isn't higher than the last it took, so keep it rising across restarts.
  const nextSeq = () => (seq = Math.max(seq + 1, io.now()));
  const base = ["--source", HERDR_SOURCE, "--agent", HERDR_AGENT];

  let held = false; // herdr has our agent on the pane
  let sent = ""; // what herdr was last told
  let wanted = "";
  let wantedArgs: string[] | null = null;
  let busy = false;
  let stopped = false;
  let coolUntil = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;

  const requestFor = (s: AgentSummary | null): { key: string; args: string[] | null } => {
    if (!s) return { key: "release", args: held ? ["pane", "release-agent", paneId, ...base] : null };
    const key = s.state === "blocked" ? `blocked:${s.waiting}` : s.state;
    const args = ["pane", "report-agent", paneId, ...base, "--state", s.state, ...(s.state === "blocked" ? ["--message", blockedMessage(s)] : [])];
    return { key, args };
  };

  const pump = async () => {
    if (busy) return;
    busy = true;
    try {
      while (wantedArgs && wanted !== sent && !stopped) {
        const [key, args] = [wanted, wantedArgs];
        sent = key;
        held = key !== "release";
        try {
          await io.run(bin, [...args, "--seq", String(nextSeq())]);
        } catch {
          sent = "";
          coolUntil = io.now() + RETRY_MS;
          retry ??= setTimeout(() => {
            retry = null;
            sync();
          }, RETRY_MS);
          retry.unref?.();
          return;
        }
      }
    } finally {
      busy = false;
    }
  };

  const sync = () => {
    const { key, args } = requestFor(summarizeAgents(store.getState().hosts));
    if (key === wanted && key === sent) return;
    wanted = key;
    wantedArgs = args;
    if (!args) sent = key; // nothing to release: we never held the pane
    else if (io.now() >= coolUntil) void pump();
  };

  const unsubscribe = store.subscribe(sync);
  sync();

  return () => {
    stopped = true;
    if (retry) clearTimeout(retry);
    unsubscribe();
    if (held) io.runSync(bin, ["pane", "release-agent", paneId, ...base, "--seq", String(nextSeq())]);
    held = false;
  };
}
