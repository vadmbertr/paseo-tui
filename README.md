# paseo-tui

`paseo-tui` is a terminal interface for [Paseo](https://paseo.sh). It lets you run coding sessions across workspaces, review file changes and pull requests, run shell commands, and answer agent questions from the keyboard.

## Quick start

Make sure a Paseo daemon is running, then launch `paseo-tui`:

```bash
paseo-tui                           # connect to the local daemon (~/.paseo)
paseo-tui --host 127.0.0.1:6767     # connect to another host:port or ws:// address
paseo-tui --theme gruvbox-dark      # start with a chosen theme
paseo-tui --opaque                  # fill the background instead of keeping terminal transparency
paseo-tui --version
```

You can also set `PASEO_TUI_OPAQUE=1` for a solid background, `PASEO_TUI_TERMINAL_SHELL=zsh` to choose the shell used by the terminal panel, and `PASEO_TUI_DEBUG=1` to write debug logs to `~/.config/paseo-tui/paseo-tui.log`.

## Using paseo-tui

Projects and their sessions appear in the right panel. Opening a session adds a tab at the top of the main view, and the input box at the bottom stays focused so you can type at any time.

Each session runs an agent (`Orchestrator`, `Build`, or `Plan`) with a chosen model, reasoning level, and permission level (`Ask` or `Full access`). All four are shown under your prompt and can be changed independently during a conversation.

Press `Enter` to send a message, and `Alt+Enter` or `ctrl+j` to insert a new line. If you send a message while the agent is still working, your message waits in a queue above the input box and runs automatically when the current turn ends. To stop a running turn, press `Esc` twice; any queued messages move back into your input box so you can edit or resend them.

When an agent asks a question or requests permission to run a tool, you can answer directly in the prompt area with the arrow keys and `Enter`. You can also open a side panel for project files, diffs, and pull requests, a terminal on the right, or a bottom panel for subagents, quick shell commands (type `!` on an empty prompt), and open terminals. Drag the vertical line between panels with the mouse to resize them.

## Slash commands

Type `/` in the input box to browse commands (`Tab` completes a command name). Commands that `paseo-tui` does not handle itself are sent directly to the active session harness.

| Command | What it does |
| --- | --- |
| `/new` | Start a new `Orchestrator` session with your default model and reasoning level |
| `/sessions` | List and switch sessions in the current workspace |
| `/agents` | Switch the session agent (`Orchestrator`, `Build`, or `Plan`) |
| `/models` | Switch the model |
| `/variants` | Switch the reasoning level |
| `/permissions` | Switch between `Ask` and `Full access`, or review pending approvals (`/permissions ask`, `/permissions full-access`) |
| `/cd` | Change the working directory (`/cd ../other`, or `/cd` alone to pick a folder) |
| `/btw` | Ask a side question (`/btw <question>`) using the current conversation without adding to it or interrupting a turn |
| `/fork` | Copy the conversation up to this point into a new session tab |
| `/compact` | Summarize the conversation in place to free context space |
| `/rename` | Rename the current session (`/rename <title>`, or `/rename` to open a prompt) |
| `/undo` | Rewind the conversation (and files, when supported) to your last message |
| `/archive`, `/delete` | Archive or permanently delete the current session |
| `/subagents` | View subagents started by the current session |
| `/terminal` | Open or close the workspace terminal (`ctrl+d` or `exit` inside the shell also closes it) |
| `/files`, `/diff`, `/pr` | Open the project files, changes diff, or pull request panel (`/pr create` opens a new pull request) |
| `/editor` | Edit your current message in `$VISUAL` or `$EDITOR` |
| `/copy`, `/export` | Copy the last reply, or save the conversation as a Markdown file (`/export [path]`) |
| `/skills`, `/mcps` | List active instruction files, skills, or Model Context Protocol (MCP) servers used in the session |
| `/status` | Show connection details, session settings, and token usage |
| `/router` | Check router status, run diagnostics, or clear cooldowns when `paseo-router` is installed (`/router status`, `/router doctor`, `/router reset`) |
| `/index` | View or update the code search index when XERJ is installed (`/index [path]`) |
| `/emissions` | View climate, energy, water, and mineral footprint estimates when the `paseo-ecologits` plugin is installed |
| `/connect` | Switch or add a Paseo server |
| `/themes`, `/settings` | Preview and switch themes, or open settings |
| `/help`, `/exit` | Show all shortcuts and commands, or quit `paseo-tui` |

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `ctrl+p`, `ctrl+k` | Open the command palette |
| `ctrl+,` | Open settings |
| `ctrl+o` | Open the workspace and session menu |
| `ctrl+x b` | Show or hide the right workspace panel |
| `ctrl+x n` | Start a new session |
| `ctrl+x l` | Switch session |
| `ctrl+x w`, `ctrl+shift+t` | Close the current tab, or reopen the last closed tab |
| `ctrl+tab`, `ctrl+shift+tab` | Move to the next or previous tab (`ctrl+1` through `ctrl+0` jump to tabs 1 to 10) |
| `Shift+Tab`, `ctrl+x a` | Cycle through agents, or open the agent picker |
| `ctrl+x m`, `f2` | Switch model, or cycle through recently used models |
| `ctrl+t` | Cycle through reasoning levels |
| `ctrl+x p` | Switch permissions or review pending requests |
| `ctrl+x c`, `ctrl+x u` | Compact the session, or undo the last turn |
| `ctrl+x y`, `ctrl+x x` | Copy the last reply, or export the conversation as Markdown |
| `ctrl+r`, `ctrl+x s` | Rename the session, or view connection and token status |
| `ctrl+x g` | Return to the conversation from a file or diff view |
| `ctrl+x ↓`, `ctrl+x d` | Open the bottom panel (`Subagents`, `Shell`, `Terminals`) |
| `ctrl+x t` | Open or close the workspace terminal |
| `ctrl+alt+b`, `ctrl+alt+f` | Scroll the conversation up or down by a page (`ctrl+alt+u` and `ctrl+alt+d` scroll half a page) |
| `ctrl+g`, `ctrl+alt+g` | Jump to the top or bottom of the conversation |
| `Enter`, `Alt+Enter` / `ctrl+j` | Send message (or queue it while a turn runs), or add a new line |
| `Esc` twice | Stop the running turn and move queued messages back to the input box |
| `ctrl+c`, `ctrl+d`, `ctrl+x q` | Clear the input box (`ctrl+c` or `ctrl+d` when empty quits), or quit |
| Mouse drag, `⌘V` / `ctrl+v` | Copy selected text to the clipboard, or paste into the input box |

## Configuration and themes

Settings and saved state live in `~/.config/paseo-tui/`. Your preferences (theme, background transparency, default provider and model, terminal shell, and custom `"keymap"` shortcuts) are stored in `config.json`, while `hosts.json` and `state.json` store configured servers, open tabs, selected workspace, and prompt history.

To add a custom color theme, create `~/.config/paseo-tui/themes/<name>.json` extending any of the 17 built-in themes (`opencode2`, `opencode2-light`, Catppuccin, Gruvbox, GitHub, Tokyo Night, Nord, Dracula, One Dark, Rosé Pine, Solarized Dark, and Kanagawa), for example `{ "extends": "opencode2", "accent": "#7699fe" }`.

## Building from source

Requires [Bun](https://bun.sh) 1.3.14 or newer:

```bash
bun install
bun run dev          # run directly from source
bun run build        # build a standalone binary at dist/paseo-tui
bun test             # run unit and render tests
bun run typecheck    # run TypeScript checks
bun run package      # build release archives and checksums.txt in dist/release
```

## License

Licensed under [Apache-2.0](LICENSE). Upstream attributions are listed in [NOTICE](NOTICE).
