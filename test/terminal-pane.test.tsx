import { expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { createAppState, AppRoot } from "../src/app-root";
import { sanitizeSettings } from "../src/config/settings";
import type { HostRuntime } from "../src/paseo/host-runtime";

test("the terminal opens at half the previous chat width, receives input, and detaches when hidden", async () => {
  const state = createAppState({ settings: sanitizeSettings({ terminalShell: " bash " }) });
  state.store.actions.addHost({ id: "h", label: "Host", url: "ws://localhost/ws" });
  state.store.actions.setWorkspaces("h", [{ id: "w", title: "Workspace" }] as never);
  state.ui.actions.selectWorkspace("h", "w");
  state.ui.actions.setFocus("main");
  const attachments: { workspace: string; command?: string; cols: number; signal: AbortSignal }[] = [];
  const input: string[] = [];
  let quits = 0;
  const attachShell: HostRuntime["attachShell"] = async (workspace, command, size, write, _end, signal) => {
    attachments.push({ workspace, command, cols: size.cols, signal });
    write({ terminalId: "test", subscriptionId: "test", type: "output", data: new TextEncoder().encode("shell ready") });
    return { write: (text) => input.push(text), resize: () => {} };
  };
  state.runtimes.get = () => ({ attachShell }) as HostRuntime;
  const t = await testRender(<AppRoot state={state} onQuit={() => quits++} />, { width: 100, height: 20, exitOnCtrlC: false });
  const settle = async () => {
    await Bun.sleep(25);
    await t.renderOnce();
  };
  try {
    await settle();
    t.mockInput.pressKey("x", { ctrl: true }); // leader+t: toggle terminal
    t.mockInput.pressKey("t");
    await settle();
    expect(t.renderer.root.findDescendantById("resize-terminal")!.x).toBe(69);
    expect(t.captureCharFrame()).toContain("shell ready");
    expect(attachments[0]).toMatchObject({ workspace: "w", command: "bash", cols: 28 });
    t.mockInput.pressKey("q");
    t.mockInput.pressCtrlC();
    expect(input.join("")).toBe("q\x03");
    expect(quits).toBe(0);
    t.mockInput.pressKey("x", { ctrl: true }); // leader+t: toggle terminal
    t.mockInput.pressKey("t");
    await settle();
    expect(attachments[0]!.signal.aborted).toBe(true);
    expect(state.ui.getState().focus).toBe("main");
    expect(t.captureCharFrame()).not.toContain("shell ready");
    t.mockInput.pressKey("x", { ctrl: true }); // leader+t: toggle terminal
    t.mockInput.pressKey("t");
    await settle();
    expect(attachments).toHaveLength(2);
    expect(t.captureCharFrame()).toContain("shell ready");
  } finally {
    t.renderer.destroy();
  }
});

test.each(["left", "right"] as const)("mouse dividers resize all panes with the explorer on the %s", async (panelSide) => {
  const state = createAppState({ settings: { panelSide } });
  state.store.actions.addHost({ id: "h", label: "Host", url: "ws://localhost/ws" });
  state.store.actions.setWorkspaces("h", [{ id: "w", title: "Workspace" }] as never);
  state.ui.actions.selectWorkspace("h", "w");
  state.ui.actions.openPanel("files");
  state.ui.actions.toggleTerminal();
  const sizes: number[] = [];
  state.runtimes.get = () => ({
    loadChanges: async () => {},
    listDir: async () => {},
    attachShell: async () => ({ write: () => 0, resize: (cols: number) => sizes.push(cols) }),
  }) as unknown as HostRuntime;
  const t = await testRender(<AppRoot state={state} />, { width: 200, height: 20 });
  const settle = async () => {
    await Bun.sleep(25);
    await t.renderOnce();
  };
  const x = (name: string) => t.renderer.root.findDescendantById(`resize-${name}`)?.x;
  const drag = async (name: string, to: number) => {
    await t.mockMouse.drag(x(name)!, 5, to, 5);
    await settle();
  };
  try {
    await settle();
    expect(x("terminal")).toBe(144);
    // Below 100 columns of left pane the sidebar undocks (the overlay drawer replaces it).
    await drag("terminal", 99);
    expect(x("terminal")).toBe(99);
    expect(x("sidebar")).toBeUndefined();
    await drag("terminal", 109);
    expect(x("terminal")).toBe(109);
    expect(x("sidebar")).toBe(panelSide === "left" ? 70 : 37);
    // The sidebar's divider sits left of it: dragging left widens the tree.
    const before = x("explorer")!;
    const grow = panelSide === "left" ? 1 : -1;
    await drag("explorer", before + grow * 10);
    expect(x("explorer")).toBe(before + grow * 10);
    await drag("explorer", grow === 1 ? 0 : 198);
    expect(x("explorer")).toBe(grow === 1 ? 30 : 78);
    await drag("explorer", before);
    expect(x("explorer")).toBe(before);

    // Dragging left widens the workspace tree; dragging right narrows it to the 28-column floor.
    await drag("sidebar", panelSide === "left" ? 60 : 20);
    expect(x("sidebar")).toBe(panelSide === "left" ? 60 : 20);
    await drag("sidebar", panelSide === "left" ? 150 : 80);
    expect(x("sidebar")).toBe(panelSide === "left" ? 80 : 47);

    expect(x("terminal")).toBe(109);
    await drag("terminal", 1);
    expect(x("terminal")).toBe(90);
    await drag("terminal", 198);
    expect(x("terminal")).toBe(179);
    expect(sizes.at(-1)).toBe(18);
    t.mockInput.pressKey("x", { ctrl: true }); // leader+t: toggle terminal
    t.mockInput.pressKey("t");
    await settle();
    t.mockInput.pressKey("x", { ctrl: true }); // leader+t: toggle terminal
    t.mockInput.pressKey("t");
    await settle();
    expect(x("terminal")).toBe(179);
  } finally {
    t.renderer.destroy();
  }
});

test("exiting the shell cleanly (Ctrl+D / exit) closes the terminal pane automatically and restores composer focus", async () => {
  const state = createAppState();
  state.store.actions.addHost({ id: "h", label: "Host", url: "ws://localhost/ws" });
  state.store.actions.setActiveHost("h");
  state.store.actions.setWorkspaces("h", [{ id: "w", title: "Workspace" }] as never);
  state.store.actions.setAgents("h", [{ id: "a", workspaceId: "w", status: "idle", cwd: "/r", updatedAt: new Date().toISOString(), provider: "router", model: "orchestrator", title: "Session" }] as never);
  state.ui.actions.selectWorkspace("h", "w");
  state.ui.actions.updateTabs("h:w", (s) => ({ ...s, tabs: ["a"], active: "a" }));
  let exitShell: ((err?: string) => void) | undefined;
  const attachShell: HostRuntime["attachShell"] = async (_workspace, _command, _size, write, end) => {
    exitShell = end;
    write({ terminalId: "test", subscriptionId: "test", type: "output", data: new TextEncoder().encode("shell ready") });
    return { write: () => 0, resize: () => {} };
  };
  state.runtimes.get = () => ({ attachShell, openTimeline: () => () => {} }) as unknown as HostRuntime;
  const t = await testRender(<AppRoot state={state} />, { width: 110, height: 22 });
  const settle = async () => {
    await Bun.sleep(25);
    await t.renderOnce();
  };
  try {
    await settle();
    // Open terminal via leader+t (same action as /terminal).
    t.mockInput.pressKey("x", { ctrl: true });
    t.mockInput.pressKey("t");
    await settle();
    expect(state.ui.getState().terminalOpen).toBe(true);
    expect(state.ui.getState().focus).toBe("terminal");
    expect(t.captureCharFrame()).toContain("shell ready");

    // Simulate Ctrl+D causing clean shell exit.
    exitShell?.();
    await settle();
    expect(state.ui.getState().terminalOpen).toBe(false);
    expect(state.ui.getState().focus).toBe("composer");
    expect(t.captureCharFrame()).not.toContain("shell ready");
  } finally {
    t.renderer.destroy();
  }
});

test("hovering and leaving a vertical panel separator switches the mouse cursor between ew-resize and default", async () => {
  const state = createAppState();
  state.store.actions.addHost({ id: "h", label: "Host", url: "ws://localhost/ws" });
  state.store.actions.setActiveHost("h");
  state.store.actions.setWorkspaces("h", [{ id: "w", title: "Workspace" }] as never);
  state.ui.actions.selectWorkspace("h", "w");
  const t = await testRender(<AppRoot state={state} />, { width: 132, height: 24 });
  const pointers: string[] = [];
  const origSetPointer = t.renderer.setMousePointer.bind(t.renderer);
  t.renderer.setMousePointer = (style) => {
    pointers.push(style);
    origSetPointer(style);
  };
  const settle = async () => {
    await Bun.sleep(25);
    await t.renderOnce();
  };
  try {
    await settle();
    const dividerX = t.renderer.root.findDescendantById("resize-sidebar")!.x;
    await t.mockMouse.moveTo(dividerX, 5);
    await settle();
    expect(pointers.at(-1)).toBe("ew-resize");

    await t.mockMouse.moveTo(10, 5);
    await settle();
    expect(pointers.at(-1)).toBe("default");
  } finally {
    t.renderer.destroy();
  }
});
