# OpenCode v2.3.0 reference capture notes (TUI-01)

## Reference build

- Binary: `/usr/local/bin/opencode` → `/usr/local/lib/node_modules/@opencode/cli/bin/opencode.exe`
  (bun-compiled ELF, arm64, not stripped). `opencode --version` reports **v2.3.0**
  (it offers `/update to install v2.4.4`; we kept the pinned 2.3.0, shown in the footer).
- New designs + `opencode2` theme were enabled for the captures by writing
  `~/.config/opencode/cli.json` (the v2 TUI config file, schema `https://opencode.ai/v2/cli.json`):

  ```json
  {
    "$schema": "https://opencode.ai/v2/cli.json",
    "theme": { "name": "opencode2" },
    "experimental": { "new-designs": true }
  }
  ```

- With `experimental.new-designs` off, the theme picker lists only the legacy set
  (`aura` … `carbonfox`, plus `opencode`). With it on, `opencode2` (the New-designs
  default theme) appears in `/themes` and is marked as selected. There is no
  separate "designs" toggle in v2.3.0 — the old design was removed; "New designs"
  is the experiment id `new-designs` in the settings dialog's Experiments section.
- The TUI persists its own settings (theme, keymaps, drafts) in the state dir
  (`~/.local/share/opencode/kv.json` merged with `~/.config/opencode/tui.json`);
  picking a theme in `/themes` during probing did **not** persist without the
  experiment flag, hence the declarative `cli.json` above.
- Auth state at capture time: `~/.local/share/opencode/auth.json` is `{}`; the
  `alan` and `zai-coding-plan` providers come from `~/.config/opencode/opencode.jsonc`
  with `ALAN_API_KEY` / `ZAI_API_KEY` from the environment. `/mcps` shows the
  container's `xerj` MCP server connected.

## How the captures were taken

No tmux/screen is installed in the container, so each screen was produced by
driving the binary through util-linux `script` (a pty sized with
`stty cols W rows H`, `TERM=xterm-256color`) and replaying the raw byte stream
through a small VT emulator, then saving the settled frame as plain text.
Screens with streaming model output could not be captured reliably this way
(keystrokes raced with TUI redraws and the free "Seaglass Alpha" provider opened
its Connect wizard on send), so only the static screens below are included.

## Captured screens

Files in `captures/`, named `opencode-2.3.0-newdesigns-opencode2-<WxH>-<screen>.txt`:

| Screen | 132x38 | 80x38 |
| --- | --- | --- |
| Home (empty prompt, "Ask anything…") | 01-home | 01-home |
| New session draft (composer focused, typed draft) | 02-new-session-draft | 02-new-session-draft |
| Command palette (`Ctrl+P`, "Search commands") | 03-command-palette | 03-command-palette |
| Slash-command menu (typing `/`) | 04-slash-menu | 04-slash-menu |
| Model picker (`/models`, "Search models") | 05-model-picker | 05-model-picker |
| Theme picker (`/themes`, "Search themes", `opencode2` marked) | 06-theme-picker | 06-theme-picker |
| Session view (tab bar, timeline gutter, MCP side info) — bonus frame, no streaming content | 07-session-view | not captured |

Not captured live (would need a working provider turn under the scripted pty):
active session with streaming output, long tool output, an inline diff, and a
pending permission/question prompt. The equivalent keyboard states and the
permission/confirm dialogs are documented from the binary's command registry
(`session.compact`, `session.undo/redo`, permission prompts rendered by the
session route) and should be captured interactively during TUI-02 verification.

## Keyboard transitions (as driven and as observed)

- **On entry**: opencode opens the home view; the composer is focused and shows
  the placeholder "Ask anything…" plus the current agent/model line
  ("Build · Seaglass Alpha Free OpenCode"). Typing immediately edits the draft.
- **Draft**: text persisted in the draft survives dialog open/close; `Esc`
  closes overlays but leaves the draft; `Backspace`/`Del` edits it.
- **Tab bar / sessions**: session tabs render at the top ("New session",
  auto-named "New session - <iso timestamp>" once a turn starts); switching is
  via `Ctrl+Tab` / `Alt+Down` (`session.tab.next`, from the keymap table in the
  binary), closing `Ctrl+X d`-style bindings are palette entries
  (`session.tab.close`, `session.tab.reopen`).
- **Command palette**: `Ctrl+P` opens "Search commands" with Suggested entries
  and category groups (VCS, System, …); `Esc` closes it.
- **Slash menu**: typing `/` in the composer opens the command list inline above
  the prompt; the list is alphabetical, filtered as you type; `Enter` runs the
  highlighted command; `Esc` closes. Commands with `arguments:!0` (`/rename`,
  `/cd`, `/btw`) take free-form text after the space.
- **Pickers**: `/models` → "Search models" (provider groups: Z.AI Coding Plan,
  Free, Alan, …, footer "Connect an integration ctrl+a · Favorite ctrl+f");
  `/themes` → "Search themes" (legacy set + `opencode2` when new-designs is on,
  current theme marked). Both close on `Esc`.
- **Interrupt**: while a turn runs, the footer shows "esc interrupt".
- **Exit**: `/exit` (aliases `/quit`, `/q`) exits the TUI.

## Harness quirks (for whoever re-runs the captures)

- The first byte written to the pty after an idle period is sometimes dropped
  by the TUI input reader; the capture driver retries with verification.
- `\b` (0x08) is ignored by the composer — use DEL (`\x7f`).
- Escape sequences must be written atomically (never split `\x1b[B`).
- Sessions, tabs and drafts persist per project directory in
  `~/.local/share/opencode/`, so each capture run used a fresh directory.
