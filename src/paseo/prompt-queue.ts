import { isCompacting } from "./compaction";
/**
 * Client-side FIFO prompt queue per session (`${hostId}:${agentId}`).
 * Paseo's human `send()` always interrupts an active turn on the daemon, so prompts
 * submitted while a turn is running are queued here and dispatched one at a time as
 * soon as the turn finishes (mirroring OpenCode's prompt queue).
 */
import type { PaseoAgent } from "@getpaseo/client";
import { useEffect } from "react";
import type { RuntimeManager } from "./runtime-manager";
import type { SessionStore } from "../stores/session";
import type { UiStore } from "../stores/ui";
import { composerHandle } from "../ui/agent/composer-handle";

export const INTERRUPT_ARM_MS = 4000;

export function isSessionRunning(agent: PaseoAgent | undefined): boolean {
  if (!agent) return false;
  if (agent.activeTurn !== undefined) return !!agent.activeTurn;
  return agent.status === "running";
}

/**
 * OpenCode-style double-Escape interrupt:
 * - 1st Esc while running arms interrupt for 4s and notifies the user ("press esc again to interrupt").
 * - 2nd Esc while armed cancels the running turn AND restores any queued prompts back into the draft.
 */
export async function handleEscapeInterrupt(ctx: {
  ui: UiStore;
  store: SessionStore;
  runtimes: RuntimeManager;
  hostId: string;
  agentId: string;
  ttlMs?: number;
}): Promise<"armed" | "interrupted" | "noop"> {
  const { ui, store, runtimes, hostId, agentId, ttlMs = INTERRUPT_ARM_MS } = ctx;
  const agent = store.getState().hosts[hostId]?.agents[agentId];
  if (!isSessionRunning(agent)) {
    ui.actions.clearInterruptArm();
    ui.actions.setFocus("composer");
    return "noop";
  }
  const key = `${hostId}:${agentId}`;
  const armed = ui.getState().interruptArmed;
  const isArmed = !!armed && armed.key === key && armed.until > Date.now();
  if (!isArmed) {
    ui.actions.armInterrupt(key, ttlMs);
    ui.actions.toast("Press Esc again to interrupt", "info", ttlMs);
    ui.actions.setFocus("composer");
    return "armed";
  }
  ui.actions.clearInterruptArm();
  const popped = ui.actions.popAllPrompts(key);
  if (popped.length > 0) {
    const existing = ui.getState().drafts[key] ?? "";
    const merged = [...popped, ...(existing.trim() ? [existing] : [])].join("\n\n");
    ui.actions.setDraft(key, merged);
    composerHandle.setText(merged);
  }
  ui.actions.setFocus("composer");
  try {
    await runtimes.get(hostId)?.cancel(agentId);
    ui.actions.toast("Interrupted");
  } catch (err) {
    ui.actions.toast(`Not stopped: ${err instanceof Error ? err.message : String(err)}`, "error", 5000);
  }
  return "interrupted";
}

const dispatching = new Set<string>();
const pendingStartTimers = new Map<string, ReturnType<typeof setTimeout>>();

function releaseKey(key: string, recheck: () => void) {
  const timer = pendingStartTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    pendingStartTimers.delete(key);
  }
  dispatching.delete(key);
  queueMicrotask(recheck);
}

/** Subscribes to `store` and `ui` and drains the next queued prompt whenever a session finishes its turn. */
export function usePromptQueueDrainer(ui: UiStore, store: SessionStore, runtimes: RuntimeManager | undefined) {
  useEffect(() => {
    if (!runtimes || typeof runtimes.get !== "function") return;
    const watches = new Map<string, { stop: () => void; ready: boolean }>();
    const check = () => {
      const hosts = store.getState().hosts;
      // Release any post-send grace lock as soon as the daemon marks the new turn running.
      for (const [key] of pendingStartTimers) {
        const sep = key.indexOf(":");
        const agent = hosts[key.slice(0, sep)]?.agents[key.slice(sep + 1)];
        if (isSessionRunning(agent)) releaseKey(key, check);
      }

      const queuedMap = ui.getState().queuedPrompts;
      const keys = Object.keys(queuedMap);
      for (const [key, watch] of watches) {
        if (!queuedMap[key]?.length) {
          watch.stop();
          watches.delete(key);
        }
      }
      for (const key of keys) {
        if (dispatching.has(key)) continue;
        const queue = queuedMap[key];
        if (!queue?.length) continue;
        const sep = key.indexOf(":");
        if (sep <= 0) continue;
        const hostId = key.slice(0, sep);
        const agentId = key.slice(sep + 1);
        const agent = hosts[hostId]?.agents[agentId];
        if (!agent || agent.archivedAt) continue;
        const runtime = runtimes.get(hostId);
        if (!watches.has(key) && runtime?.watchCompaction) {
          const watch = { stop: () => {}, ready: false };
          watches.set(key, watch);
          watch.stop = runtime.watchCompaction(agentId, () => {
            if (watches.get(key) !== watch) return;
            watch.ready = true;
            check();
          });
        }
        if (watches.get(key)?.ready === false) continue;
        if (isCompacting(store.getState(), key) || isSessionRunning(agent) || (agent.pendingPermissions?.length ?? 0) > 0) continue;
        if (!runtime || typeof runtime.send !== "function") continue;

        // Claim the lock BEFORE mutating `ui` so `ui.subscribe(check)` cannot re-enter for `key`.
        dispatching.add(key);
        const next = ui.actions.shiftPrompt(key);
        if (!next) {
          dispatching.delete(key);
          continue;
        }
        void (async () => runtime.send(agentId, next))()
          .then(() => {
            const latest = store.getState().hosts[hostId]?.agents[agentId];
            if (isSessionRunning(latest)) {
              dispatching.delete(key);
              return;
            }
            // Give the daemon's `status: "running"` event a brief window to arrive before
            // sending a second queued item into the same turn.
            const timer = setTimeout(() => releaseKey(key, check), 150);
            pendingStartTimers.set(key, timer);
          })
          .catch((err: unknown) => {
            dispatching.delete(key);
            const existing = ui.getState().drafts[key];
            ui.actions.setDraft(key, existing ? `${next}\n\n${existing}` : next);
            ui.actions.toast(`Queued prompt not sent: ${err instanceof Error ? err.message : String(err)}`, "error", 6000);
          });
      }
    };
    check();
    const unsubStore = store.subscribe(check);
    const unsubUi = ui.subscribe(check);
    return () => {
      unsubStore();
      unsubUi();
      for (const watch of watches.values()) watch.stop();
      watches.clear();
    };
  }, [ui, store, runtimes]);
}
