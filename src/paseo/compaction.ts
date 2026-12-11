import { timelineKey, type SessionState, type SessionStore } from "../stores/session";
import type { UiStore } from "../stores/ui";

export interface CompactionEvent {
  id: string;
  agentId: string;
  status: "loading" | "completed" | "failed" | "canceled";
  trigger: "manual" | "auto";
  text: string;
}

export interface CompactionResult {
  mode: "in-place" | "replaced";
  agentId: string;
  previousAgentId?: string;
  compactedBy: string;
  provider: string;
  model: string | null;
  summary?: string;
}

export function parseCompaction(event: unknown, agentId: string): CompactionEvent | undefined {
  if (!event || typeof event !== "object") return;
  const e = event as Partial<CompactionEvent>;
  if (e.agentId !== agentId || typeof e.id !== "string" || typeof e.text !== "string" ||
    (e.trigger !== "manual" && e.trigger !== "auto") ||
    (e.status !== "loading" && e.status !== "completed" && e.status !== "failed" && e.status !== "canceled")) return;
  return e as CompactionEvent;
}

export function isCompacting(state: SessionState, key: string): boolean {
  const operation = state.compactions[key];
  return !!operation?.local || operation?.event?.status === "loading";
}

export async function compactSession(
  store: SessionStore,
  ui: UiStore,
  hostId: string,
  agentId: string,
  invoke: () => Promise<CompactionResult>,
  replace: (agentId: string) => void,
): Promise<CompactionResult> {
  const key = timelineKey(hostId, agentId);
  if (isCompacting(store.getState(), key)) throw new Error("Session compaction is already running.");
  store.actions.patchCompaction(key, { local: true, event: undefined });
  try {
    const result = await invoke();
    const event = store.getState().compactions[key]?.event;
    const targetKey = timelineKey(hostId, result.agentId);
    const text = result.summary ?? event?.text;
    const completion: CompactionEvent | undefined = text !== undefined ? {
      id: event?.id ?? key, agentId: result.agentId, status: "completed", trigger: "manual", text,
    } : undefined;
    if (result.agentId !== agentId && result.mode === "replaced") {
      store.actions.patchCompaction(targetKey, { local: true, event: completion });
      try {
        ui.actions.movePromptState(key, targetKey);
        replace(result.agentId);
        store.actions.patchCompaction(key, { event: undefined });
      } finally {
        store.actions.patchCompaction(targetKey, { local: false });
      }
    } else if (completion) {
      store.actions.patchCompaction(key, { event: completion });
    }
    return result;
  } catch (error) {
    const event = store.getState().compactions[key]?.event;
    if (event?.status === "loading") store.actions.patchCompaction(key, { event: { ...event, status: "failed" } });
    throw error;
  } finally {
    store.actions.patchCompaction(key, { local: false });
  }
}
