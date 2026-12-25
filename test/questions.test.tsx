import { describe, expect, test } from "bun:test";
import { HostRuntime } from "../src/paseo/host-runtime";
import { testRender } from "@opentui/react/test-utils";
import type { AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import { DEFAULT_SETTINGS } from "../src/config/settings";
import { AppContext } from "../src/stores/context";
import { createSessionStore, timelineKey } from "../src/stores/session";
import { createSettingsStore } from "../src/stores/settings";
import { createUiStore } from "../src/stores/ui";
import { AppRoot, createAppState } from "../src/app-root";
import { isInteractiveQuestionRequest } from "../src/ui/App";
import { InlinePrompt, pendingRequests } from "../src/ui/agent/InlinePrompt";
import { PermissionsModal } from "../src/ui/modals/PermissionsModal";
import { WorkspacePane } from "../src/ui/workspace/WorkspacePane";
import { QuestionForm } from "../src/ui/modals/QuestionForm";
import {
  allAnswered, buildAnswers, formatQuestionTrace, isAnswered, parseQuestions,
  type Question,
} from "../src/ui/modals/question-model";

const input = {
  questions: [
    { question: "Which database should we use?", header: "Database", options: [{ label: "Postgres", description: "Relational" }, { label: "SQLite", description: "Embedded" }], multiSelect: false },
    { question: "Which features do you want?", header: "Features", options: [{ label: "Auth" }, { label: "Billing" }, { label: "Search" }], multiSelect: true, allowOther: true },
  ],
};
const qs = parseQuestions(input)!;
describe("question model", () => {
  test("parses Desktop's form shape and refuses malformed input", () => {
    expect(qs).toHaveLength(2);
    expect(qs[1]).toMatchObject({ header: "Features", multiSelect: true, allowOther: true, allowEmpty: false });
    expect(qs[0]!.options[0]).toEqual({ label: "Postgres", description: "Relational", preview: undefined });
    expect(parseQuestions(null)).toBeNull();
    expect(parseQuestions({ questions: [] })).toBeNull();
    expect(parseQuestions({ questions: [{ question: "q", header: "h", options: [{ nolabel: 1 }] }] })).toBeNull();
    expect(parseQuestions({ questions: [{ question: "q", options: [] }] })).toBeNull(); // header is required
    expect(parseQuestions({ questions: [{ question: "q", header: "h", options: [], isOther: true }] })![0]!.allowOther).toBe(true);
  });

  test("answers: picks join, typed text replaces a single pick and extends a multi pick", () => {
    const sel = { 0: new Set([1]), 1: new Set([0, 2]) };
    expect(buildAnswers(qs, sel, {})).toEqual({ Database: "SQLite", Features: "Auth, Search" });
    // Typed text only counts where free text is allowed: the first question has no "other".
    expect(buildAnswers(qs, sel, { 0: "DuckDB", 1: "Metrics" })).toEqual({ Database: "SQLite", Features: "Auth, Search, Metrics" });
    const open = parseQuestions({ questions: [{ question: "q", header: "Database", options: [{ label: "A" }], allowOther: true }] })!;
    expect(buildAnswers(open, { 0: new Set([0]) }, { 0: "DuckDB" })).toEqual({ Database: "DuckDB" }); // single-select: typed replaces
    expect(isAnswered(qs[0]!, 0, {}, {})).toBe(false);
    expect(isAnswered(qs[1]!, 1, {}, { 1: "  " })).toBe(false); // blank text is not an answer
    expect(isAnswered(qs[1]!, 1, {}, { 1: "x" })).toBe(true);
    expect(allAnswered(qs, sel, {})).toBe(true);
    const free = parseQuestions({ questions: [{ question: "Notes?", header: "Notes", options: [], allowEmpty: true }] })!;
    expect(buildAnswers(free, {}, {})).toEqual({ Notes: "" });
  });

  test("formats single, multi, and dismissed traces", () => {
    const response = { behavior: "allow", updatedInput: { answers: { Database: "SQLite", Features: "Auth, Search" } } } as const;
    expect(formatQuestionTrace(qs.slice(0, 1), response)).toBe("Q: Which database should we use?\nA: SQLite");
    expect(formatQuestionTrace(qs, response)).toBe("Q: Which database should we use?\nA: SQLite\n\nQ: Which features do you want?\nA: Auth, Search");
    expect(formatQuestionTrace(qs, { behavior: "deny" })).toBe("Q: Which database should we use?\nA: (Dismissed)\n\nQ: Which features do you want?\nA: (Dismissed)");
  });
});

describe("question form", () => {
  function mount(extra: { questions?: Question[]; input?: Record<string, unknown> } = {}) {
    const responses: { response: AgentPermissionResponse; label: string }[] = [];
    const store = createSessionStore();
    const ui = createUiStore();
    const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
    return {
      responses,
      render: async () => {
        const origError = console.error;
        console.error = () => {};
        const t = await testRender(
          <AppContext.Provider value={{ store, ui, runtimes: {} as never, settings }}>
            <QuestionForm questions={extra.questions ?? qs} input={extra.input ?? input} agentTitle="Backend agent" busy={false} error={null} onRespond={(response, label) => { responses.push({ response, label }); }} />
          </AppContext.Provider>,
          { width: 100, height: 34 },
        );
        await t.renderOnce();
        const settle = async () => { await Bun.sleep(20); await t.renderOnce(); };
        return { t, settle, done: () => { t.renderer.destroy(); console.error = origError; } };
      },
    };
  }

  test("shows one question per step and lets the user edit an answer from review", async () => {
    const m = mount();
    const { t, settle, done } = await m.render();
    try {
      expect(t.captureCharFrame()).toContain("Question 1/2 · Database");
      expect(t.captureCharFrame()).toContain("from Backend agent");
      expect(t.captureCharFrame()).toContain("Which database should we use?");
      expect(t.captureCharFrame()).not.toContain("Which features do you want?");
      t.mockInput.pressKey("2");
      await settle();
      expect(t.captureCharFrame()).toContain("Question 2/2 · Features");
      expect(t.captureCharFrame()).not.toContain("Which database should we use?");
      t.mockInput.pressKey("1");
      t.mockInput.pressKey("3");
      await settle();
      expect(t.captureCharFrame()).toContain("Review answers →");
      expect(t.captureCharFrame()).not.toContain("Review & Confirm");
      t.mockInput.pressArrow("right");
      await settle();
      const review = t.captureCharFrame();
      for (const str of ["Review & Confirm", "1. Database", "Which database should we use?", "→ SQLite", "2. Features", "Which features do you want?", "→ Auth, Search", "▌ Confirm & send"]) {
        expect(review).toContain(str);
      }
      expect(m.responses).toEqual([]);

      t.mockInput.pressArrow("up");
      t.mockInput.pressArrow("up");
      t.mockInput.pressEnter();
      await settle();
      expect(t.captureCharFrame()).toContain("Question 1/2 · Database");
      t.mockInput.pressEnter(); // change SQLite to Postgres
      t.mockInput.pressKey("l");
      await settle();
      expect(t.captureCharFrame()).toContain("→ Postgres");
      expect(m.responses).toEqual([]);
      t.mockInput.pressKey("y");
      await settle();
      expect(m.responses).toEqual([
        { label: "Answered", response: { behavior: "allow", updatedInput: { ...input, answers: { Database: "Postgres", Features: "Auth, Search" } } } },
      ]);
    } finally {
      done();
    }
  });

  test("review highlights missing answers and jumps to the first missing question on confirm", async () => {
    const m = mount();
    const { t, settle, done } = await m.render();
    try {
      t.mockInput.pressKey("1");
      t.mockInput.pressArrow("right");
      await settle();
      expect(t.captureCharFrame()).toContain("▌ 2. Features");
      expect(t.captureCharFrame()).toContain("→ (unanswered)");
      t.mockInput.pressArrow("down");
      t.mockInput.pressKey("y");
      await settle();
      expect(m.responses).toEqual([]);
      expect(t.captureCharFrame()).toContain("Question 2/2 · Features");
      t.mockInput.pressKey(" ");
      for (let i = 0; i < 4; i++) t.mockInput.pressArrow("down");
      t.mockInput.pressEnter();
      await settle();
      expect(t.captureCharFrame()).toContain("→ Auth");
      t.mockInput.pressBackspace();
      await settle();
      expect(t.captureCharFrame()).toContain("Question 2/2 · Features");
    } finally {
      done();
    }
  });

  test("a single text question requires review and keeps editing when the answer is blank", async () => {
    const question = { ...qs[0]!, options: [] };
    const m = mount({ questions: [question] });
    const { t, settle, done } = await m.render();
    try {
      expect(t.captureCharFrame()).toContain("Question · Database");
      t.mockInput.pressEnter();
      await settle();
      t.mockInput.pressEnter();
      await settle();
      expect(t.captureCharFrame()).toContain("Type your answer");
      await t.mockInput.typeText("DuckDB");
      t.mockInput.pressEnter();
      await settle();
      expect(t.captureCharFrame()).toContain("Review & Confirm");
      expect(t.captureCharFrame()).toContain("→ DuckDB");
      expect(m.responses).toEqual([]);
      t.mockInput.pressEnter();
      await settle();
      expect(m.responses[0]?.response).toMatchObject({ updatedInput: { answers: { Database: "DuckDB" } } });
    } finally {
      done();
    }
  });

  test("'Other' shows a text field inside the popup and the answer is sent from there", async () => {
    const m = mount();
    const { t, settle, done } = await m.render();
    try {
      t.mockInput.pressKey("1"); // Postgres
      await settle();
      t.mockInput.pressKey("o");
      await settle();
      expect(t.captureCharFrame()).toContain("Question 2/2 · Features");
      expect(t.captureCharFrame()).not.toContain("Database");
      for (const ch of "Metrics") t.mockInput.pressKey(ch);
      await settle();
      expect(t.captureCharFrame()).toContain("Metrics");
      t.mockInput.pressEnter(); // closes the field, moves on
      await settle();
      t.mockInput.pressEnter(); // on the submit row
      await settle();
      expect(m.responses).toEqual([
        { label: "Answered", response: { behavior: "allow", updatedInput: { ...input, answers: { Database: "Postgres", Features: "Metrics" } } } },
      ]);
    } finally {
      done();
    }
  });

  test("d dismisses without answering", async () => {
    const m = mount();
    const { t, settle, done } = await m.render();
    try {
      t.mockInput.pressKey("d");
      await settle();
      expect(m.responses).toEqual([{ label: "Dismissed", response: { behavior: "deny", message: "Dismissed by user" } }]);
    } finally {
      done();
    }
  });
});

describe("question in the permissions modal and the inline prompt", () => {
  const request = { id: "r1", provider: "claude", name: "AskUserQuestion", kind: "question", title: "Questions", input };
  function seed(req: Record<string, unknown>, provider = "claude") {
    const store = createSessionStore();
    store.actions.addHost({ id: "h", label: "h", url: "ws://x/ws" });
    store.actions.setActiveHost("h");
    store.actions.setAgents("h", [{ id: "a", workspaceId: "w", status: "running", cwd: "/r", updatedAt: new Date().toISOString(), title: "Backend agent", provider, model: "m", pendingPermissions: [req] } as never]);
    const ui = createUiStore();
    ui.actions.openModal({ kind: "permissions" });
    const sent: { agentId: string; requestId: string; response: unknown }[] = [];
    const runtimes = { get: () => ({ respondToPermission: async (agentId: string, requestId: string, response: unknown) => { sent.push({ agentId, requestId, response }); } }) } as never;
    const settings = createSettingsStore(DEFAULT_SETTINGS, [], { persist: false });
    return { store, ui, runtimes, settings, sent };
  }
  async function mount(h: ReturnType<typeof seed>, node: React.ReactNode) {
    const origError = console.error;
    console.error = () => {};
    const t = await testRender(<AppContext.Provider value={{ store: h.store, ui: h.ui, runtimes: h.runtimes, settings: h.settings }}>{node}</AppContext.Provider>, { width: 100, height: 28 });
    await t.renderOnce();
    return { t, settle: async () => { await Bun.sleep(25); await t.renderOnce(); }, done: () => { t.renderer.destroy(); console.error = origError; } };
  }

  for (const provider of ["claude", "router"]) {
    test(`sends a confirmed answer for ${provider} and adds a local trace only for direct sessions`, async () => {
      const h = seed(request, provider);
      const { t, settle, done } = await mount(h, <PermissionsModal />);
      try {
        t.mockInput.pressKey("1");
        t.mockInput.pressKey("2");
        t.mockInput.pressArrow("right");
        await settle();
        expect(h.sent).toEqual([]);
        expect(t.captureCharFrame()).toContain("Review & Confirm");
        t.mockInput.pressEnter();
        await settle();
        const response = { behavior: "allow", updatedInput: { ...input, answers: { Database: "Postgres", Features: "Billing" } } } as const;
        expect(h.sent).toEqual([{ agentId: "a", requestId: "r1", response }]);
        expect(h.ui.getState().modal).toBeNull();
        const entries = h.store.getState().timelines[timelineKey("h", "a")]?.entries ?? [];
        expect(entries.map((entry) => entry.item)).toEqual(provider === "router" ? [] : [
          { type: "user_message", text: formatQuestionTrace(qs, response) },
        ]);
      } finally {
        done();
      }
    });
  }

  test("retries a mirrored question after a failed acknowledgment, then handles specialist free text", async () => {
    const frontInput = { questions: [input.questions[0]!] };
    const h = seed({ ...request, input: frontInput });
    h.ui.actions.openModal({ kind: "permissions", agentId: "a", requestId: "r1" });
    const front = { ...h.store.getState().hosts.h!.agents.a!, provider: "router" };
    const backing = { ...front, id: "backing", title: "Backing", labels: {
      "paseo.parent-agent-id": "a", "paseo.router-front-agent-id": "a", "paseo.router-role": "orchestrator",
    }, pendingPermissions: [] };
    const workerInput = { questions: [{ header: "Detail", question: "Describe the specialist change", options: [], allowOther: true }] };
    const worker = { ...front, id: "worker", title: "Specialist", labels: { "paseo.parent-agent-id": "backing" },
      pendingPermissions: [{ ...request, id: "r2", input: workerInput }] };
    h.store.actions.setAgents("h", [front, backing, worker] as never);
    const runtime = new HostRuntime({ id: "h", label: "local", url: "ws://x/ws" }, h.store);
    let reject = true;
    Object.defineProperty(runtime, "client", { value: { daemon: {
      respondToPermissionAndWait: async (agentId: string, requestId: string, response: unknown) => {
        h.sent.push({ agentId, requestId, response });
        if (reject) throw new Error("Missing acknowledgment");
        const agent = h.store.getState().hosts.h!.agents[agentId]!;
        h.store.actions.upsertAgent("h", { ...agent, pendingPermissions: [] });
      },
    } } });
    h.runtimes = { get: () => runtime } as never;
    const { t, settle, done } = await mount(h, <PermissionsModal />);
    try {
      t.mockInput.pressEnter();
      await settle();
      t.mockInput.pressEnter();
      await settle();
      expect(h.sent[0]).toMatchObject({ agentId: "a", requestId: "r1" });
      expect(t.captureCharFrame()).toContain("Missing acknowledgment");
      expect(pendingRequests(h.store.getState().hosts.h, "a").map((r) => r.agentId)).toEqual(["a", "worker"]);
      expect(h.store.getState().timelines[timelineKey("h", "a")]).toBeUndefined();
      expect(t.captureCharFrame()).toContain("Review & Confirm");
      reject = false;
      t.mockInput.pressEnter();
      await settle();
      expect(h.sent[1]).toEqual(h.sent[0]);
      expect(t.captureCharFrame()).toContain("Describe the specialist change");
      t.mockInput.pressEnter();
      await settle();
      await t.mockInput.typeText("Metrics");
      t.mockInput.pressEnter();
      await settle();
      expect(t.captureCharFrame()).toContain("→ Metrics");
      t.mockInput.pressEnter();
      await settle();
      expect(h.sent[2]).toEqual({ agentId: "worker", requestId: "r2", response: { behavior: "allow", updatedInput: { ...workerInput, answers: { Detail: "Metrics" } } } });
    } finally {
      done();
    }
  });

  test("a question the form can't parse still gets allow/deny", async () => {
    const h = seed({ ...request, input: { questions: "nonsense" }, title: "Odd question" });
    const { t, settle, done } = await mount(h, <PermissionsModal />);
    try {
      expect(t.captureCharFrame()).toContain("Odd question");
      t.mockInput.pressKey("y");
      await settle();
      expect(h.sent[0]!.response).toEqual({ behavior: "allow" });
    } finally {
      done();
    }
  });

  test("the workspace leaves the composer visible for pending questions", async () => {
    const h = seed(request);
    h.ui.actions.closeModal();
    h.store.actions.setWorkspaces("h", [{ id: "w", projectId: "p", title: "W", workspaceDirectory: "/r", status: "idle" } as never]);
    h.ui.actions.selectWorkspace("h", "w");
    h.ui.actions.updateTabs("h:w", (s) => ({ ...s, tabs: ["a"], active: "a" }));
    h.ui.actions.setFocus("main");
    const runtimes = { get: () => ({ openTimeline: () => () => {}, loadOlder: async () => {} }) } as never;
    h.runtimes = runtimes;
    const { t, settle, done } = await mount(h, <box width={100} height={26}><WorkspacePane width={100} height={26} /></box>);
    try {
      for (let i = 0; i < 3; i++) { await Bun.sleep(20); await t.renderOnce(); }
      const frame = t.captureCharFrame();
      expect(frame).toContain("Backend");
      expect(frame).not.toContain("Which database");
      expect(frame).toContain("Ask anything…");
      expect(frame).not.toContain("↑↓ select");

      const agent = h.store.getState().hosts.h!.agents.a!;
      h.store.actions.upsertAgent("h", { ...agent, pendingPermissions: [request, { id: "p1", kind: "tool", name: "Bash", title: "Run build" }] } as never);
      await settle();
      expect(t.captureCharFrame()).toContain("Run build");
      expect(t.captureCharFrame()).toContain("↑↓ select");
      expect(t.captureCharFrame()).not.toContain("Which database");
    } finally {
      done();
    }
  });

  test("pendingRequests covers the session and its subagents, session first", () => {
    expect(pendingRequests(undefined, "a")).toEqual([]);
    const h = seed(request);
    const host = h.store.getState().hosts.h!;
    const sub = { id: "s1", workspaceId: "w", status: "running", cwd: "/r", updatedAt: new Date().toISOString(), title: "Sub", provider: "claude", labels: { "paseo.parent-agent-id": "a" }, pendingPermissions: [{ id: "r2", kind: "tool", name: "Bash", title: "Run rm -rf build" }] } as never;
    h.store.actions.setAgents("h", [host.agents.a!, sub]);
    const list = pendingRequests(h.store.getState().hosts.h, "a");
    expect(list.map((r) => r.agentId)).toEqual(["a", "s1"]);
    expect(list[0]!.request.title).toBe("Questions");
    expect(list[1]!.request.title).toBe("Run rm -rf build");
  });

  test("inline renders only the tool permission when it coexists with a question and chooser", async () => {
    const h = seed(request);
    h.ui.actions.closeModal();
    const agent = h.store.getState().hosts.h!.agents.a!;
    const allow = { id: "allow", label: "Allow once", behavior: "allow" };
    const chooser = { id: "r2", kind: "tool", name: "Choose", title: "Deployment strategy", actions: [allow, { ...allow, id: "second" }] };
    const permission = { id: "r3", kind: "tool", name: "Bash", title: "Run build", actions: [allow, { id: "deny", label: "Deny", behavior: "deny" }] };
    h.store.actions.upsertAgent("h", { ...agent, pendingPermissions: [request, chooser, permission] } as never);
    const { t, settle, done } = await mount(h, <InlinePrompt agentId="a" width={100} />);
    try {
      const frame = t.captureCharFrame();
      expect(frame).not.toContain("Which database");
      expect(frame).not.toContain("Deployment strategy");
      expect(frame).toContain("Run build");
      expect(frame).toContain("Allow once");
      t.mockInput.pressEnter();
      await settle();
      expect(h.sent[0]).toMatchObject({ requestId: "r3", response: { behavior: "allow", selectedActionId: "allow" } });
    } finally {
      done();
    }
  });

  test("isInteractiveQuestionRequest matches structured questions and >=2 allow actions only", () => {
    expect(isInteractiveQuestionRequest({ kind: "question" })).toBe(true);
    expect(isInteractiveQuestionRequest({
      kind: "tool",
      actions: [
        { behavior: "allow" },
        { behavior: "allow" },
        { behavior: "deny" },
      ],
    })).toBe(true);
    expect(isInteractiveQuestionRequest({
      kind: "tool",
      actions: [
        { behavior: "allow" },
        { behavior: "deny" },
      ],
    })).toBe(false);
    expect(isInteractiveQuestionRequest({ kind: "tool" })).toBe(false);
  });

  test("Esc exits 'Other' text editing without closing PermissionsModal, then second Esc closes it", async () => {
    const h = seed(request);
    const { t, settle, done } = await mount(h, <PermissionsModal />);
    try {
      t.mockInput.pressKey("1"); // Postgres -> moves to Features
      await settle();
      for (let i = 0; i < 3; i++) t.mockInput.pressKey("j"); // -> "Something else…"
      await settle();
      t.mockInput.pressEnter(); // enter "Other" text input
      await settle();
      t.mockInput.pressEscape(); // should only stopEdit, NOT close modal
      await settle();
      expect(h.ui.getState().modal).toEqual({ kind: "permissions" });
      expect(t.captureCharFrame()).toContain("Something else…");
      t.mockInput.pressEscape(); // now closes modal
      await settle();
      expect(h.ui.getState().modal).toBeNull();
    } finally {
      done();
    }
  });

  test("vertical multi-action chooser wraps long labels and supports ↑↓ + Enter and 1-9 selection", async () => {
    const chooserReq = {
      id: "c1",
      provider: "acp",
      name: "choose",
      kind: "tool",
      title: "Select deployment strategy",
      actions: [
        { id: "canary", label: "Canary rollout with automated metric verification across staging clusters", behavior: "allow" },
        { id: "bluegreen", label: "Blue-green immediate cutover with fast rollback snapshot", behavior: "allow" },
        { id: "abort", label: "Cancel deployment", behavior: "deny" },
      ],
    };
    const h = seed(chooserReq);
    const { t, settle, done } = await mount(h, <PermissionsModal />);
    try {
      const frame = t.captureCharFrame();
      const lines = frame.split("\n");
      const firstIdx = lines.findIndex((l) => l.includes("1. Canary rollout"));
      const secondIdx = lines.findIndex((l) => l.includes("2. Blue-green"));
      const thirdIdx = lines.findIndex((l) => l.includes("3. Cancel deployment"));
      expect(firstIdx).toBeGreaterThan(-1);
      expect(secondIdx).toBeGreaterThan(firstIdx + 1); // wrapped onto continuation line, stacked vertically
      expect(thirdIdx).toBeGreaterThan(secondIdx);
      expect(lines[firstIdx]).toContain("staging");
      expect(lines[firstIdx + 1]).toContain("clusters"); // wrapped text not clipped
      expect(lines[firstIdx]).toContain("▌");

      t.mockInput.pressKey("j");
      await settle();
      const afterDown = t.captureCharFrame().split("\n");
      expect(afterDown.find((l) => l.includes("2. Blue-green"))).toContain("▌");

      t.mockInput.pressEnter();
      await settle();
      expect(h.sent).toEqual([{ agentId: "a", requestId: "c1", response: { behavior: "allow", selectedActionId: "bluegreen" } }]);
      expect(h.ui.getState().modal).toBeNull();
    } finally {
      done();
    }

    // 1-9 direct selection works too
    const h2 = seed(chooserReq);
    const m2 = await mount(h2, <PermissionsModal />);
    try {
      m2.t.mockInput.pressKey("3");
      await m2.settle();
      expect(h2.sent).toEqual([{ agentId: "a", requestId: "c1", response: { behavior: "deny", selectedActionId: "abort" } }]);
    } finally {
      m2.done();
    }
  });

  test("auto-opens floating modal on a fresh active question, does not re-open after Esc, and toasts non-active sessions", async () => {
    const origError = console.error;
    console.error = () => {};
    const state = createAppState();
    state.store.actions.addHost({ id: "h", label: "Host", url: "ws://localhost/ws" });
    state.store.actions.setActiveHost("h");
    state.store.actions.setProjects("h", [{ projectId: "p", projectDisplayName: "Alpha" } as never]);
    state.store.actions.setWorkspaces("h", [{
      id: "w", projectId: "p", projectDisplayName: "Alpha", name: "w", title: "w", status: "done",
      workspaceKind: "local_checkout", createdAt: "2026-01-01T00:00:00Z", activityAt: null, statusEnteredAt: null, pinnedAt: null, archivingAt: null,
    } as never]);
    const a1 = { id: "a1", workspaceId: "w", status: "running", cwd: "/r", updatedAt: "2026-03-01T00:00:00Z", title: "Active agent", provider: "claude", model: "m", pendingPermissions: [] } as never;
    const a2 = { id: "a2", workspaceId: "w", status: "running", cwd: "/r", updatedAt: "2026-03-01T00:00:00Z", title: "Other agent", provider: "claude", model: "m", pendingPermissions: [] } as never;
    state.store.actions.setAgents("h", [a1, a2]);
    state.ui.actions.selectWorkspace("h", "w");
    state.ui.actions.updateTabs("h:w", (s) => ({ ...s, tabs: ["a1", "a2"], active: "a1", mru: ["a1", "a2"] }));

    const t = await testRender(<AppRoot state={state} />, { width: 110, height: 32 });
    const settle = async () => { await Bun.sleep(25); await t.renderOnce(); };
    try {
      await settle();
      expect(state.ui.getState().modal).toBeNull();

      // Fresh question on active session auto-opens the floating PermissionsModal.
      state.store.actions.upsertAgent("h", { ...(a1 as object), pendingPermissions: [request] } as never);
      await settle();
      expect(state.ui.getState().modal).toEqual({ kind: "permissions", agentId: "a1", requestId: "r1" });

      // Esc ("later") closes the modal and subsequent agent updates do NOT re-open it in a loop.
      t.mockInput.pressEscape();
      await settle();
      expect(state.ui.getState().modal).toBeNull();
      state.store.actions.upsertAgent("h", { ...(a1 as object), updatedAt: "2026-03-01T00:00:05Z", pendingPermissions: [request] } as never);
      await settle();
      expect(state.ui.getState().modal).toBeNull();

      t.mockInput.pressKey("x", { ctrl: true });
      t.mockInput.pressKey("p");
      await settle();
      expect(state.ui.getState().modal).toEqual({ kind: "permissions" });
      expect(t.captureCharFrame()).toContain("Which database should we use?");
      t.mockInput.pressEscape();
      await settle();

      // A fresh question on a non-active session keeps modal closed and shows a toast.
      state.store.actions.upsertAgent("h", { ...(a2 as object), pendingPermissions: [{ ...request, id: "r2" }] } as never);
      await settle();
      expect(state.ui.getState().modal).toBeNull();
      expect(state.ui.getState().toasts.some((toast) => toast.text.includes("Other agent asks a question"))).toBe(true);
    } finally {
      t.renderer.destroy();
      await state.runtimes.disposeAll();
      console.error = origError;
    }
  });
});
