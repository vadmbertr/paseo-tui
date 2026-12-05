/**
 * Central key routing. App installs the context; every view calls viewShouldIgnore()
 * first, so a key is handled by exactly one owner:
 *   modal open → the modal · focus in composer → composer (+ modifier commands) ·
 *   otherwise → a matching global command, else the focused view.
 *
 * Leader chords (`ctrl+x` by default, then one more key within the timeout): the
 * leader key arms the chord and is consumed; the next key runs the `leader+…`
 * command, and any other key cancels the chord and flows on (typing continues).
 */
import { isTextKeySpec, matchKey, type KeyLike } from "./keys";
import { resolveCommands, type Command, type CommandCtx } from "./commands";

let ctx: CommandCtx | null = null;
let commands: Command[] = [];
let leaderArmed = false;
let leaderTimer: ReturnType<typeof setTimeout> | undefined;

/** The leader key and chord timeout, from settings.keymap ("leader.key", "leader.timeoutMs"). */
export function leaderConfig(): { keys: string[]; timeoutMs: number } {
  const km = ctx?.settings.getState().settings.keymap ?? {};
  const timeout = Number(km["leader.timeoutMs"]?.[0]);
  return {
    keys: km["leader.key"]?.length ? km["leader.key"]! : ["ctrl+x"],
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 2000,
  };
}

/** Test/UX hook: is a leader chord waiting for its second key? */
export const leaderIsArmed = () => leaderArmed;

function disarm() {
  leaderArmed = false;
  if (leaderTimer) {
    clearTimeout(leaderTimer);
    leaderTimer = undefined;
  }
}

export function installDispatcher(c: CommandCtx) {
  ctx = c;
  disarm();
  commands = resolveCommands(c.settings.getState().settings.keymap);
}

export function refreshKeymap() {
  if (ctx) commands = resolveCommands(ctx.settings.getState().settings.keymap);
}

export function activeCommands(): Command[] {
  return commands;
}

/** A `leader+x` spec matches the chord's second key. */
function matchChord(k: KeyLike, spec: string): boolean {
  return spec.startsWith("leader+") && matchKey(k, spec.slice("leader+".length));
}

function findCommand(k: KeyLike): { cmd: Command; spec: string } | undefined {
  if (!ctx) return undefined;
  const focus = ctx.ui.getState().focus;
  const inComposer = focus === "composer";
  for (const c of commands) {
    if (focus === "terminal" && c.id !== "terminal.toggle") continue;
    // While typing, a bare printable key belongs to the text field even if a
    // command (or a user remap) lists it; only modifier/special keys still run.
    if (inComposer && !c.inComposer) continue;
    // Leader chords only fire as a chord's second key (see dispatchGlobal).
    const spec = c.keys.find((s) => !s.startsWith("leader+") && matchKey(k, s) && !((inComposer || focus === "terminal") && isTextKeySpec(s)));
    if (spec && (c.when?.(ctx) ?? true)) return { cmd: c, spec };
  }
  return undefined;
}

function findChord(k: KeyLike): { cmd: Command; spec: string } | undefined {
  if (!ctx) return undefined;
  for (const c of commands) {
    const spec = c.keys.find((s) => matchChord(k, s));
    if (spec && (c.when?.(ctx) ?? true)) return { cmd: c, spec };
  }
  return undefined;
}

const run = (hit: { cmd: Command; spec: string }) => {
  if (!ctx) return;
  void Promise.resolve(hit.cmd.run(ctx, hit.spec)).catch(() => {});
};

/** Runs the matching global command, if any. Returns true when the key was consumed. */
export function dispatchGlobal(k: KeyLike): boolean {
  if (!ctx || ctx.ui.getState().modal) return false;
  // While the bottom dock is open it owns every key (see SessionDock).
  if (ctx.ui.getState().dock) return false;
  if (leaderArmed) {
    disarm();
    const hit = findChord(k);
    if (!hit) return false; // chord cancelled: the key flows on (typing continues)
    run(hit);
    return true;
  }
  const { keys, timeoutMs } = leaderConfig();
  if (keys.some((spec) => matchKey(k, spec))) {
    leaderArmed = true;
    leaderTimer = setTimeout(disarm, timeoutMs);
    return true;
  }
  const hit = findCommand(k);
  if (!hit) return false;
  run(hit);
  return true;
}

/** Views call this first: true when a modal owns input or a global command claims the key. */
export function viewShouldIgnore(k: KeyLike): boolean {
  if (!ctx) return false;
  if (ctx.ui.getState().modal || ctx.ui.getState().dock) return true;
  return !!findCommand(k) || leaderConfig().keys.some((spec) => matchKey(k, spec));
}

export function runCommand(id: string) {
  const cmd = commands.find((c) => c.id === id);
  if (ctx && cmd && (cmd.when?.(ctx) ?? true)) void Promise.resolve(cmd.run(ctx)).catch(() => {});
}

export const commandContext = () => ctx;
