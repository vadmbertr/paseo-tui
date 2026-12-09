import { TextAttributes, type TextareaRenderable } from "@opentui/core";
import { useKeyboard, useTerminalDimensions } from "@opentui/react";
import { useEffect, useRef, useState } from "react";
import { selection } from "../../keyboard/commands";
import { useApp, useSettings } from "../../stores/context";
import { tabsKey, type AgentTarget } from "../../stores/ui";
import { useTheme } from "../../theme/theme";
import { openTab } from "../workspace/tabs-model";
import { Skeleton, WorkingLine } from "../motion/Motion";
import { truncate } from "../text";
import { Overlay, overlayInner } from "./Overlay";
import { SelectList } from "./SelectList";
import { modelLabel, normalizeModels, usableProviders, type ProviderInfo } from "./simple";

type Field = "provider" | "model" | "mode" | "prompt";
type Picker = "provider" | "model";
const FIELDS: Field[] = ["provider", "model", "mode", "prompt"];
const ORCHESTRATOR = "paseo-tui-orchestrator";

/** Where the agent goes: an explicit target (from "new agent in this folder") or the selection. */
export function agentTarget(
  target: AgentTarget | undefined,
  sel: { hostId: string | null; workspaceId?: string; workspace?: { id: string; workspaceDirectory?: string; projectRootPath?: string } },
): { hostId: string; workspaceId: string; cwd: string | undefined; label: string } | null {
  if (target) return { hostId: target.hostId, workspaceId: target.workspaceId, cwd: target.cwd, label: target.label };
  if (!sel.hostId || !sel.workspace) return null;
  const cwd = sel.workspace.workspaceDirectory ?? sel.workspace.projectRootPath;
  const label = (cwd ?? sel.workspace.id).split("/").filter(Boolean).pop() ?? sel.workspace.id;
  return { hostId: sel.hostId, workspaceId: sel.workspace.id, cwd, label };
}

export function NewAgentModal({ target }: { target?: AgentTarget }) {
  const t = useTheme();
  const { ui, store, runtimes } = useApp();
  const defaults = useSettings((s) => s.settings.agentDefaults);
  const { width, height } = useTerminalDimensions();
  const sel = selection({ ui, store });
  const where = agentTarget(target, sel);
  const runtime = where ? runtimes.get(where.hostId) : undefined;

  const [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const [pi, setPi] = useState(0);
  const [catalog, setCatalog] = useState<{ provider: string; models: ReturnType<typeof normalizeModels> } | null>(null);  const [mi, setMi] = useState(0);
  const [modeOverride, setModeOverride] = useState<string>();
  const [field, setField] = useState<Field>("prompt");
  const [picker, setPicker] = useState<Picker | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const promptRef = useRef<TextareaRenderable>(null);

  useEffect(() => {
    runtime
      ?.providers()
      .then((snap) => {
        const list = usableProviders(snap);
        setProviders(list);
        const preferred = defaults.provider ?? sel.agent?.provider;
        const idx = list.findIndex((p) => p.provider === preferred);
        setPi(idx >= 0 ? idx : 0);
      })
      .catch((e) => setError(String(e?.message ?? e)));
  }, []);

  const provider = providers?.[pi];
  const models = catalog && catalog.provider === provider?.provider ? catalog.models : null;
  const usesDefaultProvider = provider?.provider === defaults.provider;
  const nativeModes = provider?.modes ?? [];
  const orchestrator = provider && defaults.orchestratorPrompt ? defaults.orchestratorModes?.[provider.provider] : undefined;
  const hasOrchestrator = Boolean(orchestrator && nativeModes.some((mode) => mode.id === orchestrator.modeId));
  const preferredModel = (hasOrchestrator ? orchestrator?.model : undefined)
    ?? (provider?.provider === (defaults.provider ?? sel.agent?.provider) ? defaults.model ?? sel.agent?.model : undefined);
  const preferredThinking = (hasOrchestrator ? orchestrator?.thinkingOptionId : undefined)
    ?? (usesDefaultProvider ? defaults.thinkingOptionId : undefined);
  useEffect(() => {
    if (!provider || !runtime) return;
    let active = true;
    setCatalog(null);
    runtime
      .listModels(provider.provider)
      .then((r) => {
        if (!active) return;
        const list = normalizeModels(r);
        const idx = list.findIndex((m) => m.id === preferredModel);
        setMi(idx >= 0 ? idx : 0);
        setCatalog({ provider: provider.provider, models: list });
      })
      .catch(() => {
        if (active) setCatalog({ provider: provider.provider, models: [] });
      });
    return () => { active = false; };
  }, [provider?.provider]);

  const model = models?.[mi];
  const usesPreferredModel = Boolean(preferredModel && model?.id === preferredModel);
  const thinking = usesPreferredModel && preferredThinking
    ? model?.thinkingOptions?.find((option) => option.id === preferredThinking)
    : undefined;
  const remainingModes = hasOrchestrator && orchestrator!.modeId.toLowerCase() === "orchestrator"
    ? nativeModes.filter((mode) => mode.id !== orchestrator!.modeId)
    : nativeModes;
  const modes = hasOrchestrator ? [{ id: ORCHESTRATOR, label: "Orchestrator" }, ...remainingModes] : nativeModes;
  const preselectedMode =
    (hasOrchestrator ? modes[0] : undefined)
    ?? (usesDefaultProvider ? remainingModes.find((mode) => mode.id === defaults.modeId) : undefined)
    ?? remainingModes.find((mode) => mode.id === provider?.defaultModeId)
    ?? remainingModes[0]
    ?? modes[0];
  const selectedMode = modes.find((mode) => mode.id === modeOverride) ?? preselectedMode;

  const submit = async () => {
    if (!runtime || !provider || !where || busy || models === null) return;
    const prompt = promptRef.current?.plainText.trim() ?? "";
    const orchestrating = selectedMode?.id === ORCHESTRATOR && Boolean(orchestrator);
    const mode = orchestrating ? orchestrator!.modeId : selectedMode?.id;
    setBusy(true);
    setError(null);
    try {
      const handle = await runtime.createAgent({
        workspaceId: where.workspaceId,
        cwd: where.cwd,
        config: {
          provider: model ? `${provider.provider}/${model.id}` : provider.provider,
          ...(mode ? { modeId: mode } : {}),
          ...(orchestrating && orchestrator?.options ? { options: orchestrator.options } : {}),
          ...(thinking ? { thinkingOptionId: thinking.id } : {}),
          ...(orchestrating ? { systemPrompt: defaults.orchestratorPrompt } : {}),
        },
        ...(prompt ? { prompt } : {}),
      });
      const key = tabsKey(where.hostId, where.workspaceId);
      ui.actions.updateTabs(key, (s) => openTab(s, handle.id, { after: "active" }));
      ui.actions.setPickerOpen(false);
      ui.actions.closeModal();
      ui.actions.setFocus(prompt ? "main" : "composer");
      ui.actions.toast(`Started ${provider.label} session`, "success");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const cycle = (d: number) => {
    const field = fieldRef.current;
    if (field === "provider" && providers && providers.length > 1) {
      setCatalog(null);
      setModeOverride(undefined);
      setPi((i) => (i + d + providers.length) % providers.length);
    }
    if (field === "model" && models?.length) setMi((i) => (i + d + models.length) % models.length);
    if (field === "mode" && modes.length) {
      const index = modes.findIndex((mode) => mode.id === selectedMode?.id);
      setModeOverride(modes[(index + d + modes.length) % modes.length]?.id);
    }
  };

  const fieldRef = useRef(field);
  fieldRef.current = field;
  const go = (f: Field) => {
    fieldRef.current = f;
    setField(f);
  };

  useKeyboard((k) => {
    if (busy || picker) return;
    if (k.name === "escape") return ui.actions.closeModal();
    const field = fieldRef.current;
    const fi = FIELDS.indexOf(field);
    if (k.name === "tab") return go(FIELDS[(fi + (k.shift ? FIELDS.length - 1 : 1)) % FIELDS.length]!);
    if (field !== "prompt") {
      if (k.name === "up") return go(FIELDS[Math.max(0, fi - 1)]!);
      if (k.name === "down") return go(FIELDS[fi + 1]!);
      if (k.name === "left" || k.name === "h") return cycle(-1);
      if (k.name === "return" || k.name === "space") {
        if (field === "provider" && providers?.length) return setPicker("provider");
        if (field === "model" && models?.length) return setPicker("model");
        if (k.name === "return" && field === "mode") return void submit();
      }
      if (k.name === "right" || k.name === "l" || k.name === "space") return cycle(1);
    }
  });

  const inner = overlayInner(72, width);
  const choices = picker === "provider"
    ? (providers ?? []).map((p) => ({ id: p.provider, label: p.label }))
    : picker === "model"
      ? (models ?? []).map((m) => ({ id: m.id, label: modelLabel(m), detail: m.description }))
      : [];
  const selectedId = picker === "provider" ? provider?.provider : models?.[mi]?.id;
  const fieldHint: Record<Field, string> = {
    provider: providers?.length ? "⏎ browse providers" : "",
    model: models?.length ? "⏎ browse models" : "",
    mode: "⏎ starts the session",
    prompt: "⏎ starts the session · ⇧⏎ new line",
  };
  const pickRow = (f: Field, label: string, value: string | null, extra?: string) => {
    const on = field === f;
    return (
      <box height={1} flexShrink={0} backgroundColor={on ? t.element : undefined}>
        <text wrapMode="none">
          <span fg={on ? t.accent : t.subtle}>{on ? "▌ " : "  "}</span>
          <span fg={on ? t.text : t.muted}>{label.padEnd(10)}</span>
          {value === null ? (
            <span fg={t.subtle}>{"loading…"}</span>
          ) : (
            <>
              <span fg={on ? t.accent : t.subtle}>{"‹ "}</span>
              <span fg={t.text} attributes={TextAttributes.BOLD}>{truncate(value, inner - 22)}</span>
              <span fg={on ? t.accent : t.subtle}>{" ›"}</span>
              {extra ? <span fg={t.subtle}>{`  ${extra}`}</span> : null}
            </>
          )}
        </text>
      </box>
    );
  };

  return (
    <Overlay
      title={picker === "provider" ? "Provider for new session" : picker === "model" ? `Model · ${provider?.label ?? ""}` : `New session · ${truncate(where?.label ?? "", 30)}`}
      width={72}
      height={20}
      footer={picker ? "↑↓ move · ⏎ select · esc back" : "tab fields · ←→ change · esc cancel"}
    >
      {picker ? (
        <SelectList
          items={choices.map((item) => ({
            ...item,
            hint: item.id === selectedId ? "current" : "",
            marker: { glyph: item.id === selectedId ? "●" : "○", color: item.id === selectedId ? t.accent : t.subtle },
          }))}
          initialId={selectedId}
          width={inner}
          height={Math.min(20, height - 2) - 2}
          placeholder={picker === "provider" ? "Search providers" : "Search models"}
          onCancel={() => setPicker(null)}
          onSelect={(item) => {
            const index = choices.findIndex((choice) => choice.id === item.id);
            if (picker === "provider") {
              setModeOverride(undefined);
              setPi(index);
            } else setMi(index);
            setPicker(null);
          }}
        />
      ) : null}
      <box flexDirection="column" flexGrow={1} visible={!picker}>
        {!providers && !error ? (
          <Skeleton rows={3} width={inner} />
        ) : (
          <>
            {pickRow("provider", "Provider", provider?.label ?? "none available", providers ? `${pi + 1}/${providers.length}` : undefined)}
            {pickRow("model", "Model", models === null ? null : model ? modelLabel(model) : "default", thinking?.label ?? (models?.length ? `${mi + 1}/${models.length}` : undefined))}
            {pickRow("mode", "Agent", selectedMode?.label ?? "default")}
            <box height={1} />
            <text fg={field === "prompt" ? t.accent : t.muted} attributes={field === "prompt" ? TextAttributes.BOLD : TextAttributes.NONE}>{"First message (optional)"}</text>
            <box border borderStyle="rounded" borderColor={field === "prompt" ? t.accent : t.border} flexGrow={1} paddingLeft={1} paddingRight={1}>
              <textarea
                ref={promptRef}
                focused={field === "prompt" && !busy && !picker}
                placeholder="What should it work on?"
                placeholderColor={t.subtle}
                textColor={t.text}
                focusedTextColor={t.text}
                backgroundColor={t.overlay}
                focusedBackgroundColor={t.overlay}
                cursorColor={t.accent}
                keyBindings={[
                  { name: "return", action: "submit" },
                  { name: "return", shift: true, action: "newline" },
                  { name: "linefeed", action: "newline" },
                ]}
                onMouseDown={(event) => {
                  if (event.button !== 0) return;
                  if (busy) event.preventDefault();
                  else go("prompt");
                }}
                onSubmit={() => void submit()}
              />
            </box>
          </>
        )}
        <box height={1} flexShrink={0}>
          {busy ? <WorkingLine label="Starting session…" /> : error ? <text fg={t.error}>{truncate(error, inner)}</text> : (
            <text fg={t.subtle}>{fieldHint[field]}</text>
          )}
        </box>
      </box>
    </Overlay>
  );
}
