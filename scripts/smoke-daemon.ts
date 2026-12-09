/**
 * Live smoke test against a disposable Paseo daemon (PASEO_HOME override, ephemeral port):
 * connect, workspace registries, provider snapshot, create/rename/archive/delete an agent,
 * timeline subscribe. No model turn needed (the scratch daemon has no provider keys).
 * Usage: PASEO_HOME=/tmp/paseo-smoke-home bun scripts/smoke-daemon.ts
 */
import { defaultHostsFile } from "../src/config/hosts";
import { RuntimeManager } from "../src/paseo/runtime-manager";
import { createSessionStore, timelineKey } from "../src/stores/session";

const step = (s: string) => console.log(`• ${s}`);
const until = async (pred: () => boolean, ms: number, what: string) => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(100);
  }
};

const store = createSessionStore();
const mgr = new RuntimeManager(store, { hostsFile: defaultHostsFile() });
mgr.start();
const rt = mgr.get("local")!;
try {
  await until(() => !!store.getState().hosts.local?.loaded.agents, 15_000, "connection");
  step(`connected: ${store.getState().hosts.local ? "yes" : "no"}`);

  // Provider snapshot & defaults
  const providers = await rt.providers();
  step(`provider snapshot: ${providers.entries.map((p) => p.provider).join(", ") || "(none)"}`);

  // Workspace registries (the disposable daemon starts empty)
  await until(() => Object.keys(store.getState().hosts.local?.workspaces ?? {}).length > 0, 10_000, "workspace registries");
  step("workspace registries loaded");

  // Create / list / rename / timeline subscribe / archive / delete
  const cwd = "/tmp/paseo-tui-e2e";
  const handle = await rt.createAgent({ cwd, config: { provider: "claude/haiku", modeId: "plan" }, title: "smoke (safe to delete)" });
  step(`created agent ${handle.id.slice(0, 8)}`);
  await rt.renameAgent(handle.id, "smoke renamed");
  const release = rt.openTimeline(handle.id);
  const key = timelineKey("local", handle.id);
  await until(() => !!store.getState().timelines[key], 10_000, "timeline subscription");
  step("timeline subscribed");
  release();
  await rt.archive(handle.id);
  await until(() => { const g = store.getState().hosts.local!.agents[handle.id]; return !g || !!g.archivedAt; }, 10_000, "archive");
  step("archived");
  await rt.delete(handle.id);
  await until(() => !store.getState().hosts.local!.agents[handle.id], 10_000, "delete");
  step("deleted — smoke passed");
} catch (err) {
  console.error(`SMOKE FAILED: ${err instanceof Error ? err.message : err}`);
  process.exitCode = 1;
} finally {
  await mgr.disposeAll();
}
