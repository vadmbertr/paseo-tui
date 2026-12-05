import { describe, expect, test } from "bun:test";
import { herdrEnv, startHerdrReporter, summarizeAgents, type HerdrIo } from "../src/integrations/herdr";
import { createSessionStore } from "../src/stores/session";

const agent = (id: string, extra: Record<string, unknown> = {}) => ({ id, status: "idle", archivedAt: null, pendingPermissions: [], ...extra }) as never;
const host = (agents: unknown[], status = "connected") =>
  ({ connection: { status }, agents: Object.fromEntries((agents as { id: string }[]).map((a) => [a.id, a])) }) as never;

describe("summarizeAgents", () => {
  test("working beats idle; a waiting agent makes it blocked", () => {
    expect(summarizeAgents({ h: host([agent("a")]) })).toMatchObject({ state: "idle", total: 1 });
    expect(summarizeAgents({ h: host([agent("a"), agent("b", { status: "running" })]) })).toMatchObject({ state: "working", working: 1 });
    const blocked = summarizeAgents({ h: host([agent("a", { status: "running" }), agent("b", { status: "running", pendingPermissions: [{}] })]) });
    expect(blocked).toMatchObject({ state: "blocked", working: 1, waiting: 1 });
  });

  test("archived agents and hosts that are not connected don't count; nothing left means null", () => {
    expect(summarizeAgents({ h: host([agent("a", { status: "running", archivedAt: "2026-01-01" })]) })).toBeNull();
    expect(summarizeAgents({ h: host([agent("a", { status: "running" })], "disconnected") })).toBeNull();
    expect(summarizeAgents({ h: host([agent("a")], "connecting"), g: host([agent("b", { status: "running" })]) })).toMatchObject({ state: "working", total: 1 });
    expect(summarizeAgents({})).toBeNull();
  });
});

test("herdrEnv only inside a herdr pane, and PASEO_TUI_HERDR=0 opts out", () => {
  const inside = { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p2", HERDR_BIN_PATH: "/bin/herdr" };
  expect(herdrEnv(inside)).toEqual({ paneId: "w1:p2", bin: "/bin/herdr" });
  expect(herdrEnv({})).toBeNull();
  expect(herdrEnv({ ...inside, HERDR_ENV: "0" })).toBeNull();
  expect(herdrEnv({ ...inside, HERDR_PANE_ID: undefined })).toBeNull();
  expect(herdrEnv({ ...inside, PASEO_TUI_HERDR: "0" })).toBeNull();
});

function rig(opts: { failFirst?: number } = {}) {
  const store = createSessionStore();
  store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
  store.actions.setConnection("h", { status: "connected" });
  const calls: string[][] = [];
  const sync: string[][] = [];
  let clock = 1_000_000;
  let fails = opts.failFirst ?? 0;
  const io: HerdrIo = {
    run: async (_bin, args) => {
      calls.push(args);
      if (fails-- > 0) throw new Error("herdr is down");
    },
    runSync: (_bin, args) => void sync.push(args),
    now: () => clock,
  };
  const stop = startHerdrReporter(store, { paneId: "w1:p1", bin: "herdr" }, io)!;
  const flush = () => Bun.sleep(5);
  return { store, calls, sync, stop, flush, tick: (ms: number) => (clock += ms) };
}
const state = (args: string[]) => args[args.indexOf("--state") + 1];
const seqOf = (args: string[]) => Number(args[args.indexOf("--seq") + 1]);

describe("herdr reporter", () => {
  test("not in herdr: does nothing", () => {
    expect(startHerdrReporter(createSessionStore(), null)).toBeNull();
  });

  test("reports each change once, with a rising seq, and nothing while there are no agents", async () => {
    const r = rig();
    await r.flush();
    expect(r.calls).toEqual([]); // no agents yet: nothing to show, nothing to release
    r.store.actions.setAgents("h", [agent("a")]);
    await r.flush();
    expect(r.calls.map(state)).toEqual(["idle"]);
    r.store.actions.upsertAgent("h", agent("a", { updatedAt: "later" })); // unrelated change
    await r.flush();
    expect(r.calls).toHaveLength(1);
    r.store.actions.upsertAgent("h", agent("a", { status: "running" }));
    await r.flush();
    r.store.actions.upsertAgent("h", agent("a", { status: "running", pendingPermissions: [{}] }));
    await r.flush();
    expect(r.calls.map(state)).toEqual(["idle", "working", "blocked"]);
    const blocked = r.calls[2]!;
    expect(blocked.slice(0, 3)).toEqual(["pane", "report-agent", "w1:p1"]);
    expect(blocked[blocked.indexOf("--message") + 1]).toBe("1 Paseo agent waiting for you");
    expect(blocked[blocked.indexOf("--source") + 1]).toBe("paseo-tui");
    const seqs = r.calls.map(seqOf);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(3);
  });

  test("releases the pane when the agents go away, and again on quit", async () => {
    const r = rig();
    r.store.actions.setAgents("h", [agent("a", { status: "running" })]);
    await r.flush();
    r.store.actions.removeAgent("h", "a");
    await r.flush();
    expect(r.calls.map((c) => c[1])).toEqual(["report-agent", "release-agent"]);
    r.store.actions.setAgents("h", [agent("a")]);
    await r.flush();
    r.stop();
    expect(r.sync.map((c) => c[1])).toEqual(["release-agent"]); // held again, so quitting lets go
    r.stop();
    expect(r.sync).toHaveLength(1);
  });

  test("a busy herdr only ever gets the newest state", async () => {
    const store = createSessionStore();
    store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
    store.actions.setConnection("h", { status: "connected" });
    const seen: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((res) => (release = res));
    const io: HerdrIo = { run: async (_b, args) => { seen.push(state(args)!); if (seen.length === 1) await gate; }, runSync: () => {}, now: () => 1 };
    startHerdrReporter(store, { paneId: "p", bin: "herdr" }, io);
    store.actions.setAgents("h", [agent("a", { status: "running" })]); // sent, then stuck in flight
    await Bun.sleep(5);
    store.actions.setAgents("h", [agent("a")]); // idle: superseded…
    store.actions.setAgents("h", [agent("a", { status: "running", pendingPermissions: [{}] })]); // …by blocked
    release();
    await Bun.sleep(10);
    expect(seen).toEqual(["working", "blocked"]);
  });

  test("a failed report is retried after a pause, not on every store change", async () => {
    const r = rig({ failFirst: 1 });
    r.store.actions.setAgents("h", [agent("a", { status: "running" })]);
    await r.flush();
    expect(r.calls).toHaveLength(1);
    for (let i = 0; i < 5; i++) r.store.actions.upsertAgent("h", agent("a", { status: "running", title: `t${i}` }));
    await r.flush();
    expect(r.calls).toHaveLength(1); // cooling down: the churn didn't spawn five more
    r.tick(3001);
    r.store.actions.upsertAgent("h", agent("a", { status: "running", title: "later" }));
    await r.flush();
    expect(r.calls.map(state)).toEqual(["working", "working"]);
    r.stop();
  });
});
