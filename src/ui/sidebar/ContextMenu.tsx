import { TextAttributes } from "@opentui/core";
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/react";
import { useRef, useState } from "react";
import { useApp, useSession, useUi } from "../../stores/context";
import type { SidebarMenuTarget } from "../../stores/ui";
import { useTheme } from "../../theme/theme";
import { copyForUser } from "../../util/clipboard";
import { padEnd, truncate } from "../text";
import { confirmArchiveAgent, confirmArchiveWorkspace, confirmDeleteAgent, confirmRemoveProject } from "../../keyboard/commands";
import { menuAgentTarget, menuItems, menuTitle, menuWorkspace, type MenuAction, type MenuItem } from "./menu-model";
import { openTab } from "../workspace/tabs-model";
import { tabsKey } from "../../stores/ui";

/** The menu opens at the click; keep it on screen. */
export function menuPlacement(x: number, y: number, width: number, height: number, term: { width: number; height: number }) {
  return {
    left: Math.max(0, Math.min(x, term.width - width)),
    top: Math.max(0, Math.min(y, term.height - 1 - height)),
  };
}

/** Right-click (or `m`) menu for a sidebar row: open, new agent, copy path, archive. */
export function SidebarMenu({ hostId, target, x, y }: { hostId: string; target: SidebarMenuTarget; x: number; y: number }) {
  const t = useTheme();
  const { ui, store } = useApp();
  const term = useTerminalDimensions();
  const renderer = useRenderer();
  const host = useSession((s) => s.hosts[hostId]);
  const collapsed = useUi((s) => s.collapsed);
  const items = host ? menuItems({ ...host, collapsed }, hostId, target) : [];
  const title = host ? menuTitle(host, target) : "";
  const [cursor, show] = useState(() => Math.max(0, items.findIndex((i) => !i.disabled)));
  // Keys can arrive faster than React re-renders, so the cursor lives in a ref too.
  const at = useRef(cursor);
  const setCursor = (i: number) => {
    at.current = i;
    show(i);
  };
  const live = useRef({ items });
  live.current = { items };

  const perform = (action: MenuAction) => {
    if (!host) return;
    const w = menuWorkspace(host, target);
    switch (action) {
      case "toggle":
        if (target.kind === "project") ui.actions.toggleCollapsed(`${hostId}:${target.projectId}`);
        return;
      case "open":
        if (target.kind === "session") {
          const agent = host.agents[target.agentId];
          if (agent) {
            ui.actions.selectWorkspace(hostId, target.workspaceId);
            ui.actions.updateTabs(tabsKey(hostId, target.workspaceId), (s) => openTab(s, target.agentId, { after: "active" }));
            ui.actions.setPickerOpen(false);
            ui.actions.setDiffPath(null);
            ui.actions.setFilePath(null);
            setTimeout(() => ui.actions.setFocus("composer"), 0);
          }
          return;
        }
        if (w) {
          ui.actions.selectWorkspace(hostId, w.id);
          ui.actions.setFocus("main");
        }
        return;
      case "newAgent": {
        const where = menuAgentTarget(host, hostId, target);
        if (!where) return;
        ui.actions.selectWorkspace(hostId, where.workspaceId);
        ui.actions.openModal({ kind: "newAgent", target: where });
        return;
      }
      case "copyPath": {
        const dir = w?.workspaceDirectory ?? w?.projectRootPath;
        if (!dir) return;
        void copyForUser(dir, (s) => renderer.copyToClipboardOSC52(s)).then((ok) =>
          ui.actions.toast(ok ? "Path copied" : "Could not reach the clipboard", ok ? "success" : "error"),
        );
        return;
      }
      case "archive":
        if (target.kind === "session") {
          const agent = host.agents[target.agentId];
          if (agent) confirmArchiveAgent({ ui }, agent.id, agent.title);
          return;
        }
        if (w) confirmArchiveWorkspace({ ui, store }, hostId, w.id);
        return;
      case "rename":
        if (target.kind === "session") {
          const agent = host.agents[target.agentId];
          if (agent) ui.actions.openModal({ kind: "rename", agentId: agent.id, current: agent.title || "Untitled agent" });
        }
        return;
      case "delete":
        if (target.kind === "session") {
          const agent = host.agents[target.agentId];
          if (agent) confirmDeleteAgent({ ui, store }, agent);
        }
        return;
      case "removeProject":
        if (target.kind === "project") confirmRemoveProject({ ui, store }, hostId, target.projectId);
        return;
    }
  };

  const run = (item: MenuItem | undefined) => {
    if (!item || item.disabled) return;
    ui.actions.closeModal();
    perform(item.id);
  };

  useKeyboard((k) => {
    const { items: list } = live.current;
    const c = at.current;
    const step = (d: number) => {
      const enabled = list.map((i, idx) => (i.disabled ? -1 : idx)).filter((i) => i >= 0);
      if (!enabled.length) return;
      const from = Math.max(0, enabled.indexOf(c));
      setCursor(enabled[(from + d + enabled.length) % enabled.length]!);
    };
    if (k.name === "escape" || k.name === "q" || k.name === "m") return ui.actions.closeModal();
    if (k.name === "down" || k.name === "j" || k.name === "tab") return step(1);
    if (k.name === "up" || k.name === "k") return step(-1);
    if (k.name === "return" || k.name === "enter") return run(list[c]);
  });

  const labelW = Math.max(...items.map((i) => i.label.length + (i.hint ? i.hint.length + 2 : 0)), title.length, 14);
  const width = Math.min(term.width - 2, labelW + 6);
  const inner = width - 4;
  const height = items.length + 2;
  const { left, top } = menuPlacement(x, y, width, height, term);

  return (
    <>
      {/* Anything outside the menu dismisses it, like a native context menu. */}
      <box position="absolute" left={0} top={0} width={term.width} height={term.height} zIndex={99} onMouseDown={() => ui.actions.closeModal()} />
      <box
        position="absolute"
        left={left}
        top={top}
        width={width}
        height={height}
        zIndex={100}
        border
        borderStyle="rounded"
        borderColor={t.accent}
        backgroundColor={t.overlay}
        title={` ${truncate(title, inner)} `}
        titleColor={t.accent}
        paddingLeft={1}
        paddingRight={1}
        flexDirection="column"
      >
        {items.map((it, i) => {
          const sel = i === cursor && !it.disabled;
          const fg = it.disabled ? t.subtle : it.danger ? t.error : sel ? t.text : t.muted;
          const hint = it.hint ?? "";
          return (
            <box
              key={it.id}
              height={1}
              flexShrink={0}
              backgroundColor={sel ? t.element : undefined}
              onMouseOver={() => !it.disabled && setCursor(i)}
              onMouseDown={(e) => {
                e.stopPropagation();
                run(it);
              }}
            >
              <text wrapMode="none">
                <span fg={fg} attributes={sel ? TextAttributes.BOLD : TextAttributes.NONE}>{padEnd(it.label, inner - hint.length)}</span>
                <span fg={t.subtle}>{hint}</span>
              </text>
            </box>
          );
        })}
      </box>
    </>
  );
}
