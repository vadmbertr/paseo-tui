/**
 * `!` shell commands: each one runs in a PTY terminal owned by the workspace,
 * so the daemon tracks the process and the dock's Shell tab can show its live
 * output, view finished output, and kill running commands — including on
 * remote daemon hosts.
 *
 * The terminal is created as an interactive `sh` and the command is written to
 * its input after the output stream is attached. A one-shot `sh -c` would race
 * the subscription: the daemon deletes a finished terminal before
 * `observeTerminal` can attach, losing the output of fast commands.
 */
import type { UiStore } from "../stores/ui";
import type { HostRuntime } from "./host-runtime";

export async function runShellCommand(ui: UiStore, runtime: HostRuntime, workspaceId: string, command: string) {
  const api = runtime.api;
  const handle = await api.workspaces.ref(workspaceId).terminals.create({
    command: "sh",
    size: { rows: 24, cols: 120 },
    name: `! ${command}`.slice(0, 80),
  });
  ui.actions.pushShellRun({ id: handle.id, hostId: runtime.id, workspaceId, command, status: "running", output: "", startedAt: Date.now() });
  const controller = new AbortController();
  const finish = (status: "done" | "error") => {
    if (controller.signal.aborted) return;
    controller.abort();
    ui.actions.patchShellRun(handle.id, { status });
  };
  try {
    const decoder = new TextDecoder();
    const subscription = api.daemon.observeTerminal(handle.id, (event) => {
      if (event.type === "output") ui.actions.appendShellOutput(handle.id, decoder.decode(event.data));
      else if (event.type === "replay" && event.replay.type === "data") ui.actions.appendShellOutput(handle.id, decoder.decode(event.replay.data));
    }, { signal: controller.signal });
    subscription.subscribe({
      snapshot: (payload) => {
        if (payload.error) finish("error");
      },
      update: (event) => {
        if (event.type === "terminal_stream_exit") finish(event.payload.error ? "error" : "done");
      },
      error: () => finish("error"),
    });
    const ready = await subscription.ready;
    if (ready.error) {
      finish("error");
    } else {
      // `exit` runs after the command completes, so terminal_stream_exit marks
      // the run done only once its full output has been streamed.
      handle.write(`${command}\nexit\n`);
    }
  } catch {
    finish("error");
  }
  return handle.id;
}

export async function killShellRun(ui: UiStore, runtime: HostRuntime, id: string) {
  await runtime.api.terminals.ref(id).kill();
  ui.actions.patchShellRun(id, { status: "done" });
}
