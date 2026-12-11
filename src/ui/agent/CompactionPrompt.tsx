import { useApp, useSession } from "../../stores/context";
import { timelineKey } from "../../stores/session";
import { useTheme } from "../../theme/theme";

export function CompactionPrompt({ hostId, agentId }: { hostId: string; agentId: string }) {
  const { ui, store, runtimes } = useApp();
  const t = useTheme();
  const key = timelineKey(hostId, agentId);
  const operation = useSession((s) => s.compactions[key]);
  if (!operation) return null;
  const event = operation.event;
  const running = operation.local || event?.status === "loading";
  const label = running ? "Compacting session…" : event?.status === "canceled" ? "Compaction canceled"
    : event?.status === "failed" ? "Compaction failed" : "Compaction summary";
  const cancel = async () => {
    try {
      const result = await runtimes.get(hostId)?.cancelCompaction(agentId);
      if (!result?.canceled) ui.actions.toast("Compaction can no longer be canceled");
    } catch (error) {
      ui.actions.toast(String(error instanceof Error ? error.message : error), "error");
    }
  };
  return (
    <box flexDirection="column" flexShrink={0} paddingLeft={1}>
      <box flexDirection="row" height={1}>
        <text fg={t.accent} wrapMode="none">{label}</text>
        <box flexGrow={1} />
        <box onMouseDown={() => {
          if (running) void cancel();
          else store.actions.patchCompaction(key, { event: undefined });
        }}>
          <text fg={t.muted}>{running ? "Cancel" : "Dismiss"}</text>
        </box>
      </box>
      {event?.text ? (
        <scrollbox height={4} stickyScroll stickyStart={running ? "bottom" : "top"} scrollY>
          <text fg={t.text} wrapMode="word">{event.text}</text>
        </scrollbox>
      ) : null}
    </box>
  );
}
