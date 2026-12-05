# paseo-tui command and reference inventory (TUI-01)

Inventories pinned on 2026-12-03 against:
- OpenCode **v2.3.0** (New designs experiment on, `opencode2` theme), extracted from the
  installed binary `/usr/local/lib/node_modules/@opencode/cli/bin/opencode.exe` (bun bundle,
  not stripped) — the slash/command tables below come from the TUI's own registry strings.
- `paseo-tui` at commit `8a38b82` ("Initial commit: v0.4.0 baseline with
  paseo-container patches 0001-0007 applied").
- `/workspace/paseo-container/README.md` (workflows).

---

## 1. OpenCode v2.3.0 built-in `/...` slash commands

Extracted from the binary's TUI command registry (`slash:{name:…,aliases:…}` entries).
`args` = the command accepts free-form arguments (`arguments:!0`).

### Session

| Slash | Aliases | Args | Command id | Palette title | Notes |
| --- | --- | --- | --- | --- | --- |
| `/sessions` | `resume`, `continue` | – | `session.list` | Switch session | session picker |
| `/new` | – | – | `session.new` | New session | |
| `/clear` | – | – | `session.clear` | Clear session | separate command, **not** an alias of `/new` |
| `/open` | `projects`, `project` | – | `open.menu` | Open session or project | recent sessions + projects |
| `/rename` | – | args | `session.rename` | Rename session | with arg renames directly; without arg opens a rename dialog |
| `/timeline` | – | – | `session.timeline` | Jump to message | message jump list |
| `/fork` | – | – | `session.fork` | Fork session | |
| `/compact` | – | – | `session.compact` | Compact session | compacts with the current model + variant |
| `/undo` | – | – | `session.undo` | Undo previous message | reverts the last user message |
| `/redo` | – | – | `session.redo` | Redo | clears the revert (`session/revert.clear`) |
| `/copy` | – | – | `messages.copy` | Copy last assistant message | also picks up completed compaction summaries |
| `/export` | – | – | `session.export` | Export session transcript | opens a dialog (format choice incl. sanitized JSON), not a path argument |
| `/worktrees` | – | – | `session.move` | Manage workspaces | |
| `/editor` | – | – | `prompt.editor` | Open editor | opens external editor with the prompt draft |
| `/terminal` | – | – | `terminal.suspend` | New terminal / Suspend terminal | |
| `/cd` | – | args | – | Change working directory | |
| `/btw` | – | args | – | One-shot answer from the session's context without adding to the conversation | |
| `/diff` | – | – | – | Open diff viewer | group VCS |

### Prompt / Agent

| Slash | Aliases | Args | Command id | Palette title |
| --- | --- | --- | --- | --- |
| `/skills` | – | – | `prompt.skills` | Skills (inserts `@skill` mention) |
| `/models` | – | – | `model.list` | Switch model |
| `/agents` | – | – | `agent.list` | Switch agent |
| `/usage` | – | – | `usage.show` | View usage |
| `/mcps` | – | – | `mcp.list` | MCP servers |
| `/variants` | `thinking`, `effort` | – | `variant.list` | Switch model variant |
| `/connect` | – | – | `provider.connect` | Connect an integration |

### System

| Slash | Aliases | Args | Command id | Palette title |
| --- | --- | --- | --- | --- |
| `/themes` | – | – | `theme.switch` | Switch theme |
| `/settings` | – | – | `opencode.settings` | Open settings |
| `/status` | – | – | `opencode.status` | View status |
| `/update` | – | – | `opencode.update` | Update OpenCode |
| `/pair` | `web` | – | `server.pair` | Pair device |
| `/restart` | – | – | `service.restart` | Restart service |
| `/reload` | – | – | `location.reload` | Reload configuration |
| `/debug` | – | – | `opencode.debug` | View debug info |
| `/highlights` | – | – | `opencode.highlights` | Show release highlights |
| `/plugins` | – | – | – | Plugins |
| `/stats` | – | – | – | Usage statistics |
| `/help` | – | – | `help.show` | Help |
| `/exit` | `quit`, `q` | – | `app.exit` | Exit the app |

Palette-only (no slash trigger) registry entries, for the parity work:
`session.tab.next` / `session.tab.previous` / `session.tab.next_unread` /
`session.tab.previous_unread` / `session.tab.close` / `session.tab.reopen`,
`model.cycle_recent(±)`, `model.cycle_favorite(±)`, `agent.cycle(±)`,
`theme.switch_mode`, `theme.mode.lock`, `docs.open`, `app.debug`, `app.console`,
`terminal.suspend`, `terminal.title.toggle`, `app.toggle.animations`,
`app.toggle.file_context`, `app.toggle.diffwrap`, `session.toggle.thinking`,
`session.toggle.scrollbar`, `session.toggle.exploration_grouping`,
`session.verbosity.cycle`, `session.messages_last_user`, `session.message.next`
/ `session.message.previous` / `session.message.user.next` /
`session.message.user.previous`, `session.copy.id`, `session.copy` (transcript),
`session.background`, `session.child.first` (subagent picker),
`session.queued_prompts`, `session.parent`.
Sample keybindings from the binary's keymap: `session_new` = `<leader>n`,
`session_list` = `<leader>l`, `open_menu` = `ctrl+o`,
`session_tab_next` = `ctrl+tab,alt+down`.

**Not present in v2.3.0** (checked in the binary): `/share`, `/unshare`, `/init`,
`/details`, `/thoughts`, `/timestamps`, `/permissions`, `/mode`, `/model` (as alias
of `/models`), `/theme` (as alias of `/themes`), `/stop`, `/abort`, `/cancel`,
`/summarize`, `/archive`, `/delete`, `/subagents`, `/hosts`, `/router`, `/files`,
`/changes`, `/pr`, `/index`, `/specs`.

---

## 2. paseo-tui command registry (`src/keyboard/commands.ts`)

`inComposer` = also fires while typing (modifier/escape keys only). `when` guard
summarized. The palette, help screen, and `settings.keymap` all read this registry;
`resolveCommands()` lets `settings.keymap` override defaults per id.

| id | Title | Group | Default keys | Guard / notes |
| --- | --- | --- | --- | --- |
| `palette.open` | Command palette | General | `ctrl+k`, `ctrl+p` | hidden; inComposer |
| `help.open` | Keyboard shortcuts | General | `?` | |
| `emissions.open` | LLM emissions… | General | `E` | EcoLogits overlay |
| `settings.open` | Settings | General | `,`, `ctrl+,` | |
| `app.quit` | Quit | General | `q` | |
| `focus.cycle` | Switch pane | Navigation | `tab` | hidden; not inComposer |
| `sidebar.toggle` | Toggle sidebar | Navigation | `ctrl+b` | inComposer |
| `composer.focus` | Write a message | Agent | `i` | when agent selected |
| `composer.focusEnter` | Write a message | Agent | `return` | hidden; only from conversation focus |
| `workspace.open` | Add folder… | Workspace | `A` | |
| `workspace.archive` | Archive a workspace… | Workspace | – | when a non-archiving workspace exists |
| `project.remove` | Remove a project… | Workspace | – | when projects exist |
| `terminal.toggle` | Toggle terminal | Workspace | `f2` | when workspace selected or terminal open; inComposer |
| `panel.toggle` | Toggle files & changes panel | Workspace | `C` | when workspace selected |
| `panel.files` | Show files | Workspace | – | when workspace selected |
| `panel.changes` | Show changes | Workspace | – | when workspace selected |
| `panel.pr` | Show pull request | Workspace | `P` | when workspace selected |
| `pr.create` | Create pull request… | Workspace | – | confirm modal → `workspace.pr`; toasts if PR already open |
| `agent.new` | New agent… | Agent | `ctrl+o`, `n` | newAgent modal, or addFolder when no workspace; inComposer |
| `agent.list` | Open another agent… | Agent | – | when workspace selected; shows agent count |
| `agent.cancel` | Stop the running turn | Agent | `ctrl+x` | when agent running; inComposer |
| `agent.subagents` | Subagents… | Agent | – | when agent selected |
| `agent.cycleMode` | Next mode | Agent | `shift+tab` | when >1 available modes; inComposer |
| `agent.mode` | Change mode… | Agent | – | when agent selected; shows current mode |
| `agent.model` | Change model… | Agent | `M` | when agent selected; shows current model |
| `agent.thinking` | Change thinking… | Agent | – | when agent selected; shows current thinking |
| `agent.permissions` | Answer questions & review permissions | Agent | `p` | when any agent has pendingPermissions |
| `agent.archive` | Archive agent… | Agent | – | confirm modal |
| `agent.delete` | Delete agent… | Agent | `X` | confirm modal (`confirmDeleteAgent`) |
| `hosts.open` | Switch host… | Hosts | `H` | |
| `hosts.add` | Add host… | Hosts | – | |
| `theme.open` | Change theme… | Appearance | `T` | settings modal, appearance section |
| `transparency.toggle` | Toggle transparent background | Appearance | – | |
| `motion.toggle` | Toggle animations | Appearance | – | |

View-local keys (`LOCAL_KEYS`, handled by views, documented in help): sidebar
`↑↓ j k`, `⏎/Space`, `a`, `h l`, `m`/right-click menu; tabs `1–9 [ ]`, backtick,
`o x`; conversation `↑↓ j k ^D ^U`, `g G`, `e r`; panel `[ ] 1 2 3`, `⏎ h l . r`,
`⏎ m`, `o ⏎`; composer `⏎`, `⌥⏎/^J`, `↑ ↓`, `Esc`; emissions `↑↓ r Esc`.

---

## 3. paseo-tui slash registry (`src/ui/agent/slash.ts`) and workspace menus

`SLASH_COMMANDS` (exact, no aliases today; matching is exact-name or unique
prefix; sorted alphabetically in the menu; `Tab` completes; argument text is
**not** parsed — anything after a space prevents resolution, so no command
currently accepts arguments):

| name | title | hint | guard (`when`) |
| --- | --- | --- | --- |
| `compact` | Compact this session via a free Alan model | compacts and hands over in place | agent selected and not running |
| `fork` | Fork this conversation into a new tab | carries the whole history up to now | agent selected |
| `stop` | Stop the running turn | – | agent running |
| `delete` | Delete this agent for good | the X key's confirm, from the composer | agent selected |
| `new` | Start a new agent | – | – |
| `agents` | List this workspace's agents | pick one to open as a tab | workspace selected |
| `subagents` | Open this agent's subagents | – | agent selected |
| `model` | Change this agent's model | – | – |
| `mode` | Change this agent's mode | – | – |
| `thinking` | Change this agent's thinking level | – | – |
| `settings` | Open settings | – | – |

Sidebar workspace menus (`src/ui/sidebar/menu-model.ts`, `menuItems()`):

| Target | Items (id — label) |
| --- | --- |
| Project | `newAgent` — New agent (disabled when no workspace); `toggle` — Expand/Collapse (`h l`); `removeProject` — Remove project… (danger) |
| Workspace | `open` — Open (`⏎`); `newAgent` — New agent; `copyPath` — Copy path (needs directory); `archive` — Archive… (danger) |

---

## 4. `paseo-container` README.md workflows that must stay reachable

| Workflow | README anchor | Current paseo-tui surface |
| --- | --- | --- |
| Build/run container: `./build.sh build`, `./pc init`, `./pc`; Apptainer `./build.sh sync`, `./pc restart`; env knobs (`PC_NAME`, `PC_PASEO_PORT`, `PC_XERJ_PORT`, `PC_RUNTIME_DIR`, `PC_GPU`, `PC_SIF`, `PASEO_BOX_IMAGE`) | "Start the container" | outside TUI (launcher); TUI only needs the daemon connection |
| Harness sign-in: `./pc login codex\|agy\|vibe\|claude\|opencode`; `ALAN_API_KEY`/`ZAI_API_KEY` | "Sign in and open a project" | `/connect`/`/hosts` must surface `./pc login <harness>` hints (plan) |
| In-TUI basics: **A** add project, **n** new session, **Enter** send, **Ctrl-J** newline, **^X p** permissions, **^P** palette, **^X t** terminal, divider drag resize, `PASEO_TUI_TERMINAL_SHELL`, `--theme`, `--opaque` | "Sign in and open a project" | all present in §2 (`workspace.open`, `agent.new`, `agent.permissions`, `panel.*`, `palette.open`, `terminal.toggle`) |
| GitHub access: `GH_EXPECTED_LOGIN`/`GH_TOKEN`, `GIT_AUTHOR_*`/`GIT_COMMITTER_*`, `gh api … user --jq .login` check | "Set up GitHub access" | agent-side; no TUI surface needed |
| Router defaults: `router` provider, `orchestrator` model, `router`/`plan` modes; mid-turn failover with Alan/local handover; `/compact` and `/model` keep the same tab | "Choose how agents run" | `agent.mode`/`agent.cycleMode` (shift+tab), `agent.model`, slash `compact`/`model` already do in-place handover |
| Router shell tools: `paseo-router status/doctor/reset/compact <agentId>` from `./pc shell` | "Choose how agents run" | plan's `/status` + `/router` need to expose these |
| Delegation: `paseo-role ROLE --mode plan\|build`, council/balanced routes, `pc-orchestrator` profile | "Delegate by role" | `/subagents` + session tree (TUI-03) |
| XERJ indexing: `./pc index [path]`, `PC_XERJ_INDEX=1`, `xerj_map` | "Search project files" | plan's `/index`; container-only |
| EcoLogits: **E** report, `r` refresh, 24h/7d/30d, per-model bounds, backfill | "Read emissions estimates" | `emissions.open` (§2) + EmissionsModal |
| Lifecycle: `./pc stop/status/logs`, close leaves daemon running | "Stop or update the container" | `app.quit` leaves daemon running |
| Launcher entrypoints `./pc` and `./pc tui` | plan TUI-05 | outside TUI |

---

## 5. Plan slash-table → concrete mapping

Plan section "Special slash commands (`/...`) adapted to Paseo" mapped to: the new
command id to register in `src/ui/agent/slash.ts`, the existing paseo-tui action to
reuse, and the capability guard needed. "OpenCode" column shows what v2.3.0
actually has (see §1).

| Plan row | New id (+ plan aliases) | OpenCode v2.3.0 | Existing paseo-tui action to reuse | Guard needed |
| --- | --- | --- | --- | --- |
| `/new` (`/clear`) | `new` | `/new` yes; `/clear` is a **separate** command | `agent.new` command | needs workspace context (Add Folder when none) |
| `/sessions` (`/resume`, `/continue`, `/agents`) | `sessions` | `/sessions` (resume, continue) exists; `/agents` is a different command (switch agent) | `agent.list` command + agents modal | workspace selected |
| `/subagents` | `subagents` | not built-in (palette `session.child.first`) | `agent.subagents` | agent selected; delegated children only |
| `/fork` | `fork` | `/fork` yes | slash `fork` | agent selected; open tab |
| `/compact` (`/summarize`) | `compact` | `/compact` yes; no `/summarize` alias | slash `compact` (Alan router compaction) | agent idle |
| `/stop` (`/abort`, `/cancel`) | `stop` | none (esc interrupts) | slash `stop`, `agent.cancel` (`ctrl+x`) | agent running |
| `/rename [title]` | `rename` | `/rename` yes, args | none — needs daemon session update | agent (or workspace) selected |
| `/archive`, `/delete` | `archive`, `delete` | neither built-in | `agent.archive`, `agent.delete`/slash `delete` | agent selected; delete confirms |
| `/undo`, `/redo` | `undo`, `redo` | both exist (message revert) | none — needs Paseo rewind (`supportsRewindConversation/Files/Both`) | per-agent capability |
| `/model` (`/models`) | `model` | `/models` primary; `/model` **not** an alias | slash `model`, `agent.model` (`M`) | agent selected |
| `/mode` | `mode` | none | slash `mode`, `agent.mode`, `agent.cycleMode` (`shift+tab`) | >1 available modes |
| `/thinking` | `thinking` | `/variants` (aliases `thinking`, `effort`) | slash `thinking`, `agent.thinking` | thinking options present |
| `/status`, `/router [status\|doctor\|reset]` | `status`, `router` | `/status` yes; `/router` n/a | none — new status view + router plugin probe | host/router plugin present |
| `/connect` (`/hosts`) | `connect` | `/connect` yes (integrations wizard) | `hosts.open` (`H`), `hosts.add` | – |
| `/permissions` | `permissions` | none (inline prompts) | `agent.permissions` (`p`) | pending permissions/questions exist |
| `/terminal` (`/shell`) | `terminal` | `/terminal` = new terminal (different semantics) | `terminal.toggle` (`f2`) | workspace selected or terminal open |
| `/files`, `/changes` (`/diff`), `/pr [create]` | `files`, `changes`, `pr` | `/diff` exists (diff viewer) | `panel.files`, `panel.changes`, `panel.pr` (`P`), `pr.create` | workspace selected; PR needs forge |
| `/emissions` (`/ecologits`) | `emissions` | none | `emissions.open` (`E`) | ledger present |
| `/index [path]` | `index` | none | none — new; probes `pc-xerj` | XERJ available on host |
| `/editor` | `editor` | `/editor` yes | none — new (editor bridge) | `$EDITOR`/`$VISUAL` set |
| `/copy` | `copy` | `/copy` = copy last assistant message | existing clipboard path (`src/ui/clipboard-selection.ts`) | agent selected |
| `/export [path]` | `export` | `/export` yes but dialog-driven (format choice), not path arg | none — new | agent selected |
| `/details`, `/thoughts` (`/reasoning`), `/timestamps` | `details`, `thoughts`, `timestamps` | none (verbosity/thinking toggles are palette-only) | none — new display toggles | agent selected (details/thoughts) |
| `/theme` (`/themes`) | `theme` | `/themes` primary; `/theme` not an alias | `theme.open` (`T`) | – |
| `/skills` | `skills` | `/skills` yes (inserts `@skill`) | none — new listing view | workspace/environment skills exist |
| `/init` | `init` | **not built-in** in v2.3.0 | none — prompt command | agent selected; passes through |
| `/settings`, `/help`, `/exit` (`/quit`, `/q`) | `settings`, `help`, `exit` | all exist (aliases quit, q) | slash `settings`, `help.open`, `app.quit` | – |
| `/share` | omitted per plan | confirmed absent in v2.3.0 | – | – |

OpenCode v2.3.0 commands with no plan row (candidates for passthrough or later
adoption): `/open` (projects), `/timeline`, `/worktrees`, `/cd`, `/btw`, `/usage`,
`/mcps`, `/variants`, `/update`, `/pair`, `/restart`, `/reload`, `/debug`,
`/highlights`, `/plugins`, `/stats`.

---

## 6. Discrepancies found

Between the plan's "Special slash commands" table and reality:

1. **`/clear` is not an alias of `/new`** in OpenCode v2.3.0: `session.new` and
   `session.clear` are separate commands (clear wipes the current session, new
   starts one). The plan should decide what `/clear` does in paseo-tui (plan
   behavior — start a new agent — is a deliberate divergence; keep it).
2. **`/model` vs `/models` reversed**: OpenCode's command is `/models` with no
   `/model` alias; the plan's primary/alias order (`/model` (`/models`)) matches
   paseo-tui's existing `model` slash but not the reference.
3. **`/theme` vs `/themes` reversed**: same — OpenCode primary is `/themes`, no
   `/theme` alias.
4. **`/thinking` is an alias, not the primary**: OpenCode exposes thinking effort
   as `/variants` with aliases `thinking` and `effort`; paseo-tui adopts `/variants`.
5. **`/sessions` and `/agents` are different commands** in OpenCode (`switch
   session` vs `switch agent`); the plan folds `/agents` into `/sessions` aliases.
   In paseo-tui `agents` opens the workspace's agent list — same folding is
   intentional, but be aware the reference semantics differ.
6. **`/stop` (`/abort`, `/cancel`) does not exist** in OpenCode v2.3.0 —
   interrupting is `esc` ("esc interrupt" footer). Paseo keeps the slash form.
7. **`/subagents` does not exist** in OpenCode (closest palette-only
   `session.child.first` subagent picker).
8. **`/archive`, `/delete` do not exist** in OpenCode (no archive concept; tabs
   close/reopen instead).
9. **`/rename [title]` matches** (arg renames directly, no arg opens dialog).
10. **`/undo`/`/redo` exist** but are OpenCode's message-revert (undo = revert
    last user message, redo = clear revert) — not git file rollback; plan already
    scopes them to Paseo rewind capabilities.
11. **`/export [path]` argument behavior differs**: OpenCode opens a format dialog
    (including sanitized JSON) rather than taking a path argument.
12. **`/details`, `/thoughts`, `/timestamps`, `/permissions`, `/mode`, `/files`,
    `/changes`, `/pr`, `/emissions`, `/index`, `/init`, `/hosts` are not OpenCode
    built-ins** — they are Paseo adaptations (plan mostly already says so, but
    `/permissions`, `/mode`, and `/init` are presented as OpenCode-style and
    actually have no OpenCode counterpart; OpenCode answers permissions inline).
13. **`/connect` exists but is a provider-integration wizard** (API keys/OAuth),
    not host management; the plan correctly replaces it with host management.
14. **`/terminal` semantics differ**: OpenCode's opens a new terminal pane;
    paseo-tui maps it to the workspace PTY toggle (`^X t` / `/terminal`).
15. **`/share` is indeed absent** in v2.3.0 — the plan's omission is confirmed
    (no `/share`/`/unshare` strings in the binary).
16. **`/summarize` is not an alias of `/compact`** in OpenCode (compact exists
    with no aliases).
17. **`/help` in OpenCode shows shortcuts; `/exit` aliases are `quit`, `q`** —
    plan matches; also OpenCode has palette-only `docs.open` and
    `app.toggle.*` toggles worth mirroring in the paseo-tui palette.

Between the plan and paseo-tui's current registries: the slash registry
(§3) is missing every alias (none exist), argument parsing (none — a space
defeats resolution), capability guards (`when` exists but only for agent
status/presence), and all of: `sessions`, `undo`, `redo`, `rename`, `archive`,
`permissions`, `connect`, `terminal`, `files`, `changes`, `pr`, `emissions`,
`index`, `editor`, `copy`, `export`, `details`, `thoughts`, `timestamps`,
`theme`, `skills`, `init`, `help`, `exit`, `status`, `router`. The command
registry (§2) already covers the README workflows listed in §4.

paseo-tui current-screen captures: **not taken** — `scripts/screenshots.tsx`
renders in-process against fixture data but writes SVGs outside
`docs/reference/`, and an interactive `paseo-tui` run needs a live Paseo daemon
connection; capturing it would have required writing outside the allowed
directory, so only the note is recorded here.
