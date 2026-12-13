# Configuration

Every user-facing choice in SyPi is a setting with a type, a default, a description, the layers
that may set it and a flag saying whether a change applies live. Nothing else in the client holds
a literal default. The settings page (Ctrl+, or `/settings`) lists all of them with their
description, built-in default and where the current value comes from.

## Files and layers

Settings are TOML files. A key `group.name` is the key `name` in the table `[group]`:

```toml
# ~/.sypi/config/config.toml
[theme]
id = "paper"

[layout]
density = "compact"

[statusline]
left = "profile,workspace,model"
```

Five layers combine, lowest precedence first:

| Layer    | Where                                     | Notes                                         |
| -------- | ----------------------------------------- | --------------------------------------------- |
| defaults | built into the client                     | Every setting has one                         |
| global   | `<home>/config/*.toml`                    | `<home>` is `~/.sypi` or `SYPI_HOME`          |
| project  | `<workspace>/.sypi/*.toml`                | Travels with the repository                   |
| profile  | `<home>/config/profiles/<profile>/*.toml` | The profile named by `profiles.active`        |
| live     | memory only                               | Set while the client runs; gone when it exits |

- Inside a layer every `*.toml` file is read in file-name order, and the file `settings.toml`
  last. `settings.toml` is the file the settings page writes (its first line says so); edits you
  make to it by hand are kept.
- **Parent folders.** The project layer also reads `.sypi/*.toml` from the folders above the
  workspace, up to the repository root (the folder holding `.git`); with no repository it goes up
  to, not including, your home folder, and reads no parent folder at all when the workspace is
  outside your home folder. The nearest folder wins for each key, and the workspace's
  own `.sypi` is read last. `config.projectWalkUp` (Settings, Behaviour, on by default) turns it
  off; it is a global or profile setting, so a repository cannot widen its own reach. Parent files
  follow every rule of project files below: a sensitive key in one is dropped and reported. The
  settings page shows the file and line a value came from; `Settings.parentConfigFiles` lists the
  parent files that were read.
- `--config-file <file.toml>` replaces the whole global layer with that one file.
- A setting's `scopes` limit where it may be set. `theme.directory` and `profiles.active` are
  global or live only, `runtime.toolHeartbeatMs` and the other `runtime.*` limits and tool choices
  below, and every `jobs.*` setting, are global only; a value in another layer is
  reported and ignored.
- A repository writes its own `<workspace>/.sypi/*.toml`, so a **project file cannot set a setting
  that names a program, reaches a URL or path your data goes to, or weakens a protection or
  consent**. Such a key is dropped on its own (the rest of the file still applies), the default or
  your own value stays in force, and the Settings page shows a warning under that row
  (`settings.toml:2 cannot be set in project files; ignored`); the same line goes to stderr at
  start. Set them in the global file, a profile file, or on the Settings page. These settings are
  flagged `sensitive` in the registry; a test fails when a new program, path or URL setting is left
  open to project files:
  - programs and their arguments: `diagrams.mmdcPath`, `dotPath`, `plantumlPath`,
    `mmdcBrowserConfig`, `mermaidEngine`, `mmdcSandbox`; `panes.lazygitCommand`, `lazygitArgs`,
    `lazygitCwd`, `nvimCommand`, `nvimArgs`, `nvimCwd`; `multiplexers.shellCommand`;
    `prompts.openCommand`; `copy.runMode`
  - where data goes: `notifications.channelNtfy`, `ntfyUrl`, `ntfyTokenEnv`; `modelRoles.*`;
    `subagents.fallbacks`, `worktreeBase`, `branchPrefix`, `rolesDirs`, `allowedModels`; `prompts.extraDirectories`;
    `forgeSetup.apiCredentialReference`, `directoryWrites`;
    `studio.exportDirectory`
  - protections and consents: `redaction.*`; `subagents.autoApply`, `maxEffort`, `isolatedCommands`, `isolationBackend`, `ovnfs.path`; `approvals.enabled`, `showArguments`,
    `maxArgumentLines`, `codeRows`, `showDiff`, `diffLines`, `redactMask`, `unattendedMinutes`;
    `ask.permissionGuardMillis`, `models.confirmDestination`, `session.cdConfirm`, `memory.confirmForget`,
    `extensions.confirmRemove`, `mcp.confirmRemove`, `mcp.injectInstructions`, `mcp.roots`, `mcp.readProjectFile`,
    `mcp.elicitation`, `mcpContext.hold`,
    `pluginViews.clipboardRead`, `selectionRead`, `confirmDestructive`;
    `actions.keymap`, `actions.commands` (they can rebind or hide approval answers);
    the approval answer labels (`approvals.once`, `session`, `always`, `deny`, `alwaysPositions`,
    `alwaysProgram`, `moreLabel`, `scopeLabel`);
    the guided-setup credential references and destination prefixes
    (`forgeSetup.credentialReference`, `trackerSetup.credentialReference`,
    `forgeSetup.destinationPrefix`, `trackerSetup.destinationPrefix`,
    `httpSetup.destinationPrefix`)
  - what commands and tools may see or do: `runtime.commandEnvPass`, `searchExcludes`,
    `withholdTools`, `tools.allowed`, `instructions.append`, `context.basePrompt`, `toolDescriptionOverrides`, `commandReviewer*`, `grants.commandDeny`,
    `runtime.gitGuard*`, `runtime.sandbox`, `runtime.commandSplitAnd`, `command.timeoutMax`, `model.toolLoopExempt`,
    `edits.fuzzy*`, `edits.requireRead`, `edits.generatedNudge`, `edits.generatedBlock`
- Package (plugin) settings are not in any project file: they are saved in the active profile, so a
  repository cannot set them.
- An unknown key, a wrong type or an out-of-range value is rejected with the file, line and key
  (`file:line [group.key]: message`). A layer with problems keeps contributing its last valid
  values, so a typo never resets the interface.

## Hot reload

The client checks the files' size, modification time and inode four times a second (polling, because
file watchers drop events on a loaded machine) and applies a change after a short debounce, without
a restart. All
changes from one reload apply together. A setting that is not live is reported as _restart
needed_ on the settings page and keeps its old value until the client restarts:

`keys.themeNext`, `keys.quit`, `keys.agents`, `keys.lazygit`, `keys.nvim`, `keys.paneFullscreen`,
`theme.directory`, `runtime.toolHeartbeatMs`, the `jobs.*` settings and every setting in the table
below.

Switching the active profile (`/profile`, or `profiles.active`) swaps the profile layer live and
never touches a run already in flight.

## Command and tool limits

These settings are read when the runtime starts (restart needed), except the `edits.*` settings,
which apply from the next run. They sit on the Runtime tab (the `jobs.*` settings on Agents).

| Setting                                                                 | Default                      | Effect                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------------------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime.commandTimeoutSeconds`                                         | 30 (1 to 300)                | Seconds before a command is stopped                                                                                                                                                                                                                                                                                   |
| `runtime.commandEnvPass`                                                | empty                        | Up to 64 names of SyPi's environment variables commands start with; credential-like names are refused                                                                                                                                                                                                                 |
| `runtime.backgroundCommands`                                            | true                         | Off removes background mode and the `wait` tool                                                                                                                                                                                                                                                                       |
| `runtime.backgroundModelTokens`                                         | 256 (0 to 4096)              | Most output tokens one background model call from a package may ask for; 0 refuses such calls. Applies at the next start                                                                                                                                                                                              |
| `runtime.backgroundModelSeconds`                                        | 20 (1 to 120)                | Longest one background model call from a package may take. Applies at the next start                                                                                                                                                                                                                                  |
| `composer.ghostText`                                                    | true                         | Lets a package offer one suggested message in the empty message box, shown dimmed; Tab accepts, typing dismisses                                                                                                                                                                                                      |
| `runtime.maxRunningJobs`                                                | 8 (1 to 64)                  | Background commands running at once                                                                                                                                                                                                                                                                                   |
| `runtime.jobOutputBytes`                                                | 1048576 (4096 to 8388608)    | Output kept per background command                                                                                                                                                                                                                                                                                    |
| `runtime.jobDeadlineMinutes`                                            | 60 (1 to 1440)               | Minutes before a background command is stopped                                                                                                                                                                                                                                                                        |
| `jobs.stopWithRun`                                                      | true                         | Stopping a run stops its background commands                                                                                                                                                                                                                                                                          |
| `jobs.autoDeliver`                                                      | true                         | A background command's ending, and output lines the agent asked to watch, reach the agent without a `wait`                                                                                                                                                                                                            |
| `jobs.autoBackgroundSeconds`                                            | 20 (0 to 3600)               | A foreground command still running after this long moves to the background as a job; 0 keeps it in front                                                                                                                                                                                                              |
| `jobs.watchMaxLines`                                                    | 20 (1 to 200)                | Matching output lines one job may send the agent in all                                                                                                                                                                                                                                                               |
| `jobs.watchIntervalSeconds`                                             | 10 (1 to 300)                | Least seconds between two messages of watched lines from one job                                                                                                                                                                                                                                                      |
| `runtime.waitDefaultSeconds`                                            | 60 (1 to 3600)               | Wait the agent gets when it names none                                                                                                                                                                                                                                                                                |
| `runtime.waitMaxSeconds`                                                | 600 (10 to 3600)             | Longest wait the agent may ask for                                                                                                                                                                                                                                                                                    |
| `runtime.readMaxBytes`                                                  | 65536 (4096 to 262144)       | Slice of a file one read returns, and the largest file an edit works on                                                                                                                                                                                                                                               |
| `runtime.searchExcludes`                                                | `.git,.hg,.svn,node_modules` | Names every workspace search skips                                                                                                                                                                                                                                                                                    |
| `runtime.withholdTools`                                                 | empty                        | Tools never offered (`read`, `search`, `workspace_search`, `glob`, `edit`, `write`, `command`, `todo`, `wait`)                                                                                                                                                                                                        |
| `tools.allowed`                                                         | empty                        | The only tools offered, as a comma-separated list of the names above; empty offers all. The Permissions page switches them one by one                                                                                                                                                                                 |
| `instructions.append`                                                   | empty                        | Text (up to 4000 characters) added after the agent's base instructions; it never replaces them                                                                                                                                                                                                                        |
| `context.basePrompt`                                                    | `builtin`                    | `builtin` keeps the built-in base instructions, `off` drops them, a path to a markdown file (relative to the workspace) replaces them. Read once when the runtime starts; a missing, unreadable or empty file keeps the built-in base and prints a warning. Profile instructions and the tool sections are unaffected |
| `prompt.personality`                                                    | `default`                    | `concise`, `friendly` or `direct` adds one style sentence after the base instructions; `default` adds nothing                                                                                                                                                                                                         |
| `runtime.toolIntent`                                                    | true                         | Off removes the "why" sentence from tool calls                                                                                                                                                                                                                                                                        |
| `runtime.toolDescriptionOverrides`                                      | empty                        | Your own description for a file or command tool, by name                                                                                                                                                                                                                                                              |
| `runtime.originalRetentionDays`                                         | 7 (1 to 365)                 | Retention until a client saves its own                                                                                                                                                                                                                                                                                |
| `model.loopGuard`                                                       | true                         | Stops a reply that repeats one block of text, drops it and tells the model to move on                                                                                                                                                                                                                                 |
| `model.loopGuardReasoning`                                              | true                         | Applies a repeat check to streamed reasoning text (a block repeated 8 times over 1500 characters, against 4 over 400 for a reply)                                                                                                                                                                                     |
| `model.toolLoopGuard`                                                   | true                         | Tells the model when it makes the same tool call, with the same arguments, several times in a row                                                                                                                                                                                                                     |
| `model.toolLoopThreshold`                                               | 5 (2 to 100)                 | Identical calls in a row before that note                                                                                                                                                                                                                                                                             |
| `model.toolLoopExempt`                                                  | wait                         | Tools never reported as a loop (comma-separated names; sensitive)                                                                                                                                                                                                                                                     |
| `model.streamAbortRetries`                                              | 1 (0 to 5)                   | Times a plugin stream rule may stop a reply mid-stream and have the request retried, per turn; 0 ends the turn with a notice instead (plugin rules only, none by default)                                                                                                                                             |
| `model.autoRecover`                                                     | true                         | Nudges the model after an empty or cut-off reply, twice at most, then asks you                                                                                                                                                                                                                                        |
| `todos.reminders`                                                       | true                         | Reminds the model when it stops with todos still open                                                                                                                                                                                                                                                                 |
| `todos.remindersMax`                                                    | 3 (0 to 20)                  | Reminders per turn; each also counts against `maxContinuationsPerTurn`                                                                                                                                                                                                                                                |
| `todos.usage`                                                           | balanced                     | `low`, `balanced` or `high`: how readily the model uses the todo list (one sentence of the tool guidance)                                                                                                                                                                                                             |
| `subscription.autoWait`                                                 | true                         | Off, a usage limit fails the request instead of pausing until the reset                                                                                                                                                                                                                                               |
| `runtime.commandReviewerProvider`, `Model`, `Credential`, `MaximumRisk` | off, empty, empty, moderate  | The model that rates commands' risk; used only when provider, model and credential are all set                                                                                                                                                                                                                        |
| `grants.commandDeny`                                                    | empty                        | Command prefixes always refused, before any permission or approval mode (see [Command safety](permissions.md#command-safety))                                                                                                                                                                                         |
| `permissions.deniedPaths`                                               | empty                        | Folders and globs the agent can never read, change or run a command in (see [Denied paths](permissions.md#denied-paths))                                                                                                                                                                                              |
| `tools.approval`                                                        | empty                        | Per-tool rules `glob=allow\|ask\|deny`, such as `command=ask,mcp.*=deny` (see [Tool approval rules](permissions.md#tool-approval-rules))                                                                                                                                                                              |
| `runtime.gitGuard`                                                      | false                        | Refuse git stash, reset --hard, clean, restore and checkout over uncommitted changes in a main checkout                                                                                                                                                                                                               |
| `runtime.sandbox`                                                       | off                          | Run commands in an OS sandbox (`workspace`): write only in workspace, temp, cache                                                                                                                                                                                                                                     |
| `runtime.gitGuardAllow`, `runtime.gitGuardDeny`                         | empty, empty                 | Git commands (without `git`) the guard lets through, and ones it always refuses in a main checkout                                                                                                                                                                                                                    |
| `network.proxy`                                                         | empty                        | Proxy for provider, MCP, plugin requests; empty reads `HTTPS_PROXY`, `NO_PROXY`; `off` ignores ([how](providers.md#network-proxy))                                                                                                                                                                                    |
| `runtime.commandSplitAnd`                                               | false                        | Check `sh`, `bash` or `zsh -c 'a && b'` piece by piece against remembered permissions                                                                                                                                                                                                                                 |
| `runtime.commandNonInteractive`                                         | true                         | Start agent commands with no pager, editor, password prompt or colour; the `nonInteractive` call field overrides it                                                                                                                                                                                                   |
| `runtime.commandDirenv`                                                 | false                        | Load the nearest `.envrc` through direnv (and `direnv allow`) for agent commands; asked once, secrets masked                                                                                                                                                                                                          |
| `edits.readLineNumbers`                                                 | false                        | Numbers the lines of a read under the whole, patch and replace formats                                                                                                                                                                                                                                                |
| `edits.formats`                                                         | all five                     | Edit formats the agent may be given (`whole`, `patch`, `hashline`, `replace`, `patchset`); others fall back                                                                                                                                                                                                           |
| `edits.fuzzy`                                                           | true (sensitive)             | Accept one place matching apart from whitespace when a patch, patchset or replace finds no exact match                                                                                                                                                                                                                |
| `edits.fuzzyThreshold`                                                  | 95 (50 to 100, sensitive)    | Percent of lines that must match for fuzzy matching                                                                                                                                                                                                                                                                   |
| `edits.requireRead`                                                     | true (sensitive)             | Refuse patch, patchset, hashline and replace edits of lines not read this session or changed since                                                                                                                                                                                                                    |
| `edits.generatedNudge`                                                  | both (sensitive)             | Generated files the model is told to edit at the source instead: `none`, `lockfiles`, `headers` (`@generated`, `DO NOT EDIT`) or `both`                                                                                                                                                                               |
| `edits.generatedBlock`                                                  | none (sensitive)             | Generated files whose edits and writes are refused: `none`, `lockfiles`, `headers` or `both`; wins over the nudge                                                                                                                                                                                                     |
| `runtime.parallelReads`                                                 | true                         | Read-only tool calls of one turn run together; results keep call order                                                                                                                                                                                                                                                |
| `command.timeoutMax`                                                    | 300 (1 to 300), sensitive    | Ceiling for a per-call `timeoutSeconds` on `command`; larger requests are lowered to it                                                                                                                                                                                                                               |
| `tools.listMaxEntries`                                                  | 200 (10 to 2000)             | Entries a directory read lists                                                                                                                                                                                                                                                                                        |
| `read.imageMaxBytes`                                                    | 600000 (16384 to 675000)     | Largest png, jpg or webp a read returns to the model                                                                                                                                                                                                                                                                  |
| `search.regex`                                                          | true                         | Workspace search may take a regular expression; off refuses one                                                                                                                                                                                                                                                       |
| `search.gitignore`                                                      | true                         | Workspace search and `glob` skip what git ignores (per-call `gitignore` overrides)                                                                                                                                                                                                                                    |
| `tools.globMaxResults`                                                  | 200 (1 to 1000)              | Paths one `glob` returns                                                                                                                                                                                                                                                                                              |
| `tools.globTimeoutSeconds`                                              | 10 (1 to 60)                 | Wall-clock limit of one `glob`                                                                                                                                                                                                                                                                                        |
| `tools.maxLineChars`                                                    | 2000 (80 to 100000)          | Longer lines in reads, search results and command output are cut with a `… [N more characters]` marker                                                                                                                                                                                                                |
| `tools.outputInlineBytes`                                               | 51200 (4096 to 1048576)      | Bytes of one command output stream the agent sees; a longer one keeps its start and end with a marker naming `@out/<id>` to page the rest                                                                                                                                                                             |
| `tools.outputInlineLines`                                               | 3000 (10 to 100000)          | Lines of one command output stream the agent sees                                                                                                                                                                                                                                                                     |
| `tools.outputMaxBytes`                                                  | 16777216 (65536 to 67108864) | Bytes of one command output stream kept for paging; beyond it the start and end are kept                                                                                                                                                                                                                              |

## The settings page

`settings.open` (Ctrl+, , `/settings`, or the palette entry **Settings**) opens a full-screen page
with one tab per group of settings: Appearance, Chat, Composer, Header, Layout, Behaviour, Hotkeys,
Interface, Plugins, MCP, Skills, Agents, Models, Runtime, Profiles, Permissions, Destinations and
Labels. Search
finds a setting by name or description (`@settings` in the palette does the same). Chat, Composer
and Header open with a live preview of that part of the app, drawn with the values you have staged
and before anything is saved.

| Key (setting)                   | Action                                                          |
| ------------------------------- | --------------------------------------------------------------- |
| Up/Down, Tab                    | Choose a setting, next tab                                      |
| Enter, Left/Right               | Edit a value, adjust a choice                                   |
| Ctrl+S (`settingsUi.keySave`)   | Write the staged changes                                        |
| Ctrl+R (`settingsUi.keyReset`)  | Stage the selected setting's default                            |
| Ctrl+U (`settingsUi.keyRevert`) | Drop every staged change (also the Revert button)               |
| Ctrl+L (`settingsUi.keyScope`)  | Switch the selected setting between the global and project file |

While a search field has focus, the readline keys (Ctrl+A/E/K/U/W, Alt+B/F, Ctrl/Alt+Backspace
and Ctrl/Alt+Delete) edit its text, so a page action bound to one of those chords, such as Ctrl+U
Revert or a custom binding, only fires with focus outside the field.

Each row shows the layer and file the value comes from (`settingsUi.setIn`); a value read from a
project folder above the workspace names the whole path of that file, and the line under the list
names every such file read (`settingsUi.parentFiles`). It also shows whether a change is
staged (`settingsUi.unsaved`) and whether it needs a restart. `settingsUi.descriptions` and
`settingsUi.defaults` hide the description and the default. The page also hosts the editors for
the theme, the key map and the status line, and the pages of plugins (slot
`settings.section.<tab>`), permissions, MCP, skills and extensions.

## Setting groups

The settings page is the complete, always-correct list; this is the map. Group names are the TOML
table names. Counts of keys vary as features grow, so only the shape is listed.

| Group                                                                       | What it configures                                                                                                                                                         |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `theme`, `appearance`                                                       | Active theme, follow light/dark, user theme folder, token overrides; ASCII mode, high contrast, colour vision                                                              |
| `git`                                                                       | Whether the client reads git at all: branch, changes, file markers, `@` file list, pull request                                                                            |
| `layout`, `gem`                                                             | Density, sidebar widths and breakpoints, dock heights; the header gem                                                                                                      |
| `labels`, `transcript`                                                      | Title and placeholders; bubble style, width, spacing, role labels, thinking blocks                                                                                         |
| `chat`                                                                      | Your side, author marks, time on hover, markdown spacing and headings, code, tool cards                                                                                    |
| `composer`, `history`                                                       | Prefixes, completion (commands, arguments, `#` references), bare exit, paste chips, history size; older messages                                                           |
| `statusline`                                                                | Segment order, position, separator style, colours, truncation priority, labels (see [status line](statusline.md))                                                          |
| `keys`, `actions`                                                           | Global chords (`actions.keymap`, see [keyboard](keyboard.md)); command titles, names, hiding (`actions.commands`, see [commands](actions.md#renaming-aliasing-and-hiding)) |
| `tools`, `diff`, `edits`, `search`, `har`, `images`, `diagrams`             | Tool cards, diffs, edit formats, search and fetch cards, HAR captures, images, diagram pictures                                                                            |
| `annotate`                                                                  | `enabled` (on) and `excerptLines` (3, 1 to 50) for notes pinned to lines; every label and line of the block sent with the prompt                                           |
| `todos`, `intent`, `goal`, `queue`, `memory`, `subagents`                   | Surfaces of the work in progress                                                                                                                                           |
| `approvals`, `grants`, `redaction`, `destinations`, `originals`, `receipts` | Permissions and what is kept (see [security](security.md))                                                                                                                 |
| `session`, `runtime`, `runControl`, `quit`, `switching`                     | Context usage, compaction, `/cd`, stop and continue, quitting                                                                                                              |
| `models`, `profiles`, `profileEditor`, `onboarding`, `subscription`         | Model picker and sign-in, profiles, first run, paused subscriptions                                                                                                        |
| `providers`                                                                 | Retries and concurrency of model requests (see [providers](providers.md))                                                                                                  |
| `notifications`, `environment`, `copy`, `panes`                             | Alerts, host detection labels, copy buttons and copy on select, lazygit and Neovim panes                                                                                   |
| `extensions`, `extensionOps`, `mcp`, `mcpContext`, `skills`, `pluginViews`  | Packages, MCP, skills (see [extensions](extensions.md))                                                                                                                    |
| `palette`, `library`, `prompts`, `usage`, `settingsUi`                      | Palette, session library, prompt templates, usage view, this page                                                                                                          |
| `session.private`, `privacy`, `gc`, `pack`                                  | Private sessions, offline mode, storage cleanup, session packs (see below)                                                                                                 |

Most groups also hold the text the surface shows: titles, button labels, notices. Texts that take
values name them in braces, for example `session.contextLabel = "ctx {percent}%"`.

### Keys by feature

Some features are configured under a group named for where the check runs rather than for the
feature. These are the exact keys; plugin keys sit in the plugin's own settings form.

| Feature                                    | Keys                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Command time limits and background jobs    | `command.timeoutMax`, `jobs.autoDeliver`, `jobs.autoBackgroundSeconds`                                                                                                                                                                                                                                                                                                        |
| Sandbox, parallel reads, `&&` splitting    | `runtime.sandbox`, `runtime.parallelReads`, `runtime.commandSplitAnd`                                                                                                                                                                                                                                                                                                         |
| Denied commands and paths                  | `grants.commandDeny`, `permissions.deniedPaths`                                                                                                                                                                                                                                                                                                                               |
| Edits                                      | `edits.fuzzy`, `edits.fuzzyThreshold`, `edits.requireRead`, `edits.formats`, `edits.readLineNumbers`, `tools.maxLineChars`                                                                                                                                                                                                                                                    |
| Stats speed, cache, errors and traces tabs | `stats.traceLimit`, `stats.cacheReadPercent`, `stats.retainDays`, `stats.keyTab`                                                                                                                                                                                                                                                                                              |
| Generated and lock files                   | `edits.generatedNudge`, `edits.generatedBlock` (replace `edits.generatedFiles`, whose saved value is carried over)                                                                                                                                                                                                                                                            |
| Auto effort                                | `effort.default` (`auto` by default), `effort.autoCeiling` (`high`), `effort.autoTimeoutMs` (4000, 500-60000)                                                                                                                                                                                                                                                                 |
| Loop guard                                 | `model.loopGuardReasoning`                                                                                                                                                                                                                                                                                                                                                    |
| Secret masking                             | `redaction.heldMinLength`, `redaction.storedSecrets`                                                                                                                                                                                                                                                                                                                          |
| Context windows                            | `models.contextWindows`; subagent wrap-up is the profile's `softRequestsPerChild` (profile editor, Context)                                                                                                                                                                                                                                                                   |
| Models and providers                       | `models.fallbackChains`, `models.disabledProviders`, `models.cacheRetention`, `models.modelTiers`, `models.sources`, `models.catalogHintDismissed`, `providers.customFile`, `providers.customFilePath`, `network.proxy`                                                                                                                                                       |
| Git staging screen (Git plugin)            | `stagingView` (`split`; `inline`, `hunks`), `stagingHunksPerPage` (3, 1-8), in the plugin's own settings form                                                                                                                                                                                                                                                                 |
| Editor connection                          | `acp.enabled`, `acp.editorFiles`, `acp.editorWrites`, `acp.askQuestions`, `acp.thoughts`                                                                                                                                                                                                                                                                                      |
| Plans and forks                            | `plan.autosave`, `plan.autosaveDir`, `plan.freshSession`, `plan.freshSummary`, `plan.executeModel`, `prewalk.auto`, `planMode.freshSeed`, `planMode.freshSeedSummary`, `plan.useModelRole`, `fork.summarize`                                                                                                                                                                  |
| Todos, MCP, project config, subscriptions  | `todos.usage`, `todos.reminders`, `todos.remindersMax`, `mcp.injectInstructions`, `config.projectWalkUp`, `subscription.autoWait`                                                                                                                                                                                                                                             |
| Agent search of past sessions (`@session`) | `addresses.sessionSearchSessions` (400, 1-2000), `addresses.sessionSearchRecords` (4000, 100-20000), `addresses.sessionSearchBudget` (16384 bytes, 256-65536)                                                                                                                                                                                                                 |
| Rule files above the workspace             | profile Context rows `ruleWalkUp` (`rules.walkUp`), `ruleUserFile` (`rules.userFile`), `extraRuleFiles`, `ruleFileMaxBytes` — see [rule files](rule-files.md)                                                                                                                                                                                                                 |
| Code intelligence (plugin)                 | `outlineLanguages`, `outlineOnRead`, `outlineOnReadMinBytes`, `diagnosticsOnWrite`, `diagnosticsOnEdit`, `diagnosticsDedupe`, `diagnosticsSubagentEdits`, `diagnosticsBudgetMs`, `serverPresets`, `serverPrompt`, `diagnosticsPushWaitMs`, `syntaxRepair`, `syntaxRepairMaxLines`, `languages`, `ask`, `askMaxCandidates`, `askMaxBytes`, `askBudgetSeconds`, `askModelCalls` |
| Auto-parallel delegation (subagents)       | `autoParallel` (off): `delegate` accepts `items`; independent groups run as parallel helpers within host limits                                                                                                                                                                                                                                                               |
| Diagnostics Fix all (code intelligence)    | `diagnosticsFixAll` (off), `diagnosticsFixMaxFiles` (5, 1-10)                                                                                                                                                                                                                                                                                                                 |
| Web search and fetch (plugin)              | `searchEngine`, `searchDestination`, `searchEndpoint`, `fetchDestination`, `preferLlmsTxt`, `pageBytes`, `defaultResults`, `timeoutSeconds`, `minIntervalMs`                                                                                                                                                                                                                  |
| Eval kernel (plugin)                       | `bridges`, `bridgeTools`, `bridgeAgents`, `bridgeJudge`, `bridgeCompletion`, `bridgeMaxCalls`, `bridgeConcurrency`                                                                                                                                                                                                                                                            |
| Memory (plugin)                            | `autoLearn`, `autoRetain`, `autoRetainMax`, `autoSummarize`, `autoSummarizeMax`, `projectSummary`, `projectSummaryBudget`, `projectPlaybooks`, `semantic`, `semanticUrl`, `semanticModel`, `semanticAllowRemote`                                                                                                                                                              |
| Shared MCP servers                         | `mcp.shared` (off): one server process per identical profile, server and credential, used by every window                                                                                                                                                                                                                                                                     |
| Model approval for helpers (`^`)           | `composer.modelEnabled` (on), `composer.modelPrefix` (`^`); an approval holds for one session only                                                                                                                                                                                                                                                                            |
| SSH transfer (ssh-hosts plugin)            | `scpPath` (`scp`), `maxTransferMb` (10, 1-1024), in the plugin's own settings form                                                                                                                                                                                                                                                                                            |
| Word completion (prompt-suggest plugin)    | `wordCompletion` (off), `wordPrefix` (3, 2-8), `wordHistory` (2000, 200-5000), in the plugin's own settings form; `composer.ghostText` also gates it                                                                                                                                                                                                                          |
| Questions and permission cards             | `ask.compactBelowRows` (30, 4-200), `ask.permissionGuardMillis` (1000 ms, 0-10000; sensitive)                                                                                                                                                                                                                                                                                 |
| Composer limits and paste menu             | `composer.maxMentions` (16, 1-200), `composer.maxAttachedRefs` (5, 1-50), `composer.pasteMenuWidth` (44 columns, 20-120)                                                                                                                                                                                                                                                      |
| Panel heights                              | `annotate.editorMaxRows` (10, 3-60), `changesReview.stackedListRows` (6, 2-40, heading included)                                                                                                                                                                                                                                                                              |
| Prompt templates and extensions            | `prompts.previewLines` (4, 1-50), `extensionSources.shown` (12, 1-100), `extensions.fieldMaxLines` (4, 1-20)                                                                                                                                                                                                                                                                  |
| Plugin bundles                             | `pluginBundles.directories` (folders to read bundles from, at most 16; sensitive, live with `--plugin-dir`), `pluginBundles.consent` (the bundles you enabled; written by the Enable and Disable buttons; sensitive) — see [plugin bundles](plugin-bundles.md)                                                                                                                |
| Detached subagents                         | `subagents.maxDetached` (`0`, off), `subagents.revive` (on), `subagents.directorMode` (off), `subagents.reviveLabel`                                                                                                                                                                                                                                                          |
| Other plugins                              | advisor `cadence`, `everyN`, `evictStale`, `maxNotes`; security-scan `validateOnScan`; github `gitCommand`; task-runner `services`, `maxServices`, `endWithSession`                                                                                                                                                                                                           |

## Private and offline runs

Both are sensitive settings (a project file cannot set them), live for one run with `--private`
and `--offline`, and shown on the status line while on (`privacy.privateLabel`,
`privacy.offlineLabel`; an empty label hides the mark). Settings, Behaviour, Privacy.

- **Private session** (`session.private`, off). The sessions this run starts (the new session it
  opens at launch, `/new`, forks and handoffs) are erased from the saved history when SyPi closes,
  and no resume command is printed. A session the run only opened, by `--continue`, `--resume` or
  the library, is never erased. Nothing is hidden while SyPi runs: the messages are saved like any
  session's, and a crash or a killed terminal leaves them until you delete the session in the
  library. Runs without the screen (`sypi --print`) are not covered.
- **Offline mode** (`privacy.offline`, off). Every network request and background model call a
  plugin makes (prompt suggestions, for one) is refused with "offline mode is on" before any
  approval is asked, and the version check is skipped. The extension manager does not fetch a catalog source either (it says "offline mode is on"). The conversation's own model requests and
  sign-in are not blocked: choose a local provider if nothing should leave the
  machine. The setting reaches the runtime with the rest of the policy, so it holds for every
  plugin the runtime hosts until a client sends a different value.

## Model sources

The model list comes from each provider's own `/models` listing. Details the listing leaves out
(context window, prices, reasoning efforts, release date, deprecation) can come from public
catalogs, consulted in trust order: the provider first, then models.dev, pi.dev and OpenRouter,
field by field. A provider without a listing shows the first catalog's models for it, or else only
its default model.

- **Model sources** (`models.sources`, `provider`). Comma-separated, in trust order; `provider` is
  always first. Turn the catalogs on with `provider,models.dev,pi.dev,openrouter` (we recommend all
  three). Only public model lists are fetched, with no keys or chat content; each is cached in the
  state directory and refreshed at most once a day. Offline mode (`privacy.offline`) fetches
  nothing. Settings, Models, Providers.
- **Catalog hint** (`models.catalogHintDismissed`, off). While the catalogs are off, the model
  picker's foot offers to turn them on (alt+l) or hide the hint for good (alt+q). The note that a
  provider lists only its default model stays after the hint is hidden.

Within a provider the picker lists the newest release first; models without a date come last, in
the order the provider gave. A model its source marks deprecated carries the
`models.deprecatedBadge` tag.

## Storage cleanup

`gc.blobs`, `gc.archive`, `gc.coldArchiveAfterDays` and `gc.retentionDays` (Settings, Behaviour,
Storage) steer `sypi --gc`, which only ever runs when you run it; see [command line](cli.md#cleaning-up-storage).

## Updates and release notes

SyPi never updates itself. Two quiet toasts appear a few seconds after the app starts:

- **A new version is available** (`update.check`, on by default). At most once a day SyPi
  requests the tag list of its repository from `git.jarodschupp.com`
  (`/api/v1/repos/Synthryn/sypi/tags`). That is the only request, it sends nothing about you or
  your work, and a failed request is silent. The host must allow read access to that tag list
  without signing in; where it does not, the check finds nothing and stays quiet. When a newer version exists for your channel
  (`update.channel`: `stable` offers release tags, `beta` also offers pre-release tags) the toast
  names it, the release page, and the command to run in your SyPi checkout to upgrade:
  `git pull && pnpm install --frozen-lockfile && pnpm run build`. Switch `update.check` off to
  make no request. Offline mode (`privacy.offline`) skips the check too.
- **Release notes after an update** (`startup.changelog`, `once` by default). The first start
  after the installed version changed shows one toast with the release page for that version.
  A first run only records the version. `off` shows nothing.

`update.lastCheck` and `startup.lastVersion` are kept by SyPi to count the day and notice an
update; they are ordinary global settings and can be reset like any other.

## Reading and changing settings from the shell

`sypi --config` works on the same registry as the settings page and writes the same managed file.

```
sypi --config get toasts.max                    # value, then where it comes from (layer, file:line)
sypi --config set toasts.max 7 [--scope global|project|profile]
sypi --config list [--changed] [prefix]
```

`set` checks the value against the setting's type and range and refuses a layer the setting
may not use (a project file cannot set a sensitive setting). A changed sensitive value is shown
as `<hidden>`. An unknown key lists the closest settings.

`sypi --debug config [--all]` prints the changed settings with secrets masked, `sypi --debug auth`
lists each provider's sign-in state (never a token), and `sypi --debug bundle [--out file]` writes
a diagnostic JSON file (version, platform, masked settings, the tail of recent `*.log` files
under the SyPi home with secrets masked, timings) readable only by you, and prints its path.
Environment variables are never included.

`sypi --login [provider]` and `sypi --logout [provider]` use the same sign-in flow as the app's
sign-in sheet, with prompts in the terminal. A key is typed without echo; a browser sign-in
prints the address and asks for the code; a provider's agent program is downloaded only after
you approve the release it shows.

## Profiles

A _profile_ in the runtime is a named set of model bindings, permissions and package selections
(`/profile` switches, the profile editor edits them). A session runs under the profile it was
started with, and resuming a session selects its stored profile. The settings layer of the
active profile is `<home>/config/profiles/<profile>/*.toml`; `profiles.active` names it
(empty means none). A profile can follow a parent's setting live, freeze a copy of it, or detach
(`profiles.follow`, `profiles.freeze`, `profiles.detach`).

### Tool cards for files

The edit and write cards show the caution a result carries (for example that the file looks
generated) as a warning line; `search.showNotice = false` hides it. A glob card lists the matched
paths with a count (`search.globLabel`) and says when the list was cut (`search.globCutLabel`) or
the walk ran out of time (`search.globTimedOutLabel`). Reading a folder shows its tree with an entry
count (`search.treeLabel`) and a note when it was cut (`search.treeCutLabel`). Reading an image file
draws the picture under a details line (`search.imageLabel`: `{path}`, `{type}`, `{size}`).

### Context keys

The profile editor's Context rows hold these keys; each applies from the next message.

| Key                    | Default    | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `softRequestsPerChild` | `0`        | Model requests after which a subagent is told to wrap up and report; 0 never. Keep it below `maxModelRequestsPerChild`.                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `thresholdTokens`      | `0`        | Estimated input tokens at which compaction is offered, even when the window is unknown. 0 uses `warningThreshold` (a percent of the window).                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `modelThresholds`      | `{}`       | JSON object of model name to warning percent; a listed model uses its own percent instead of `warningThreshold`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `reserveTokens`        | `0`        | Tokens of the window kept free of conversation, on top of the output reserve.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `keepRecentTokens`     | `0`        | A compaction also keeps whole earlier messages up to about this many tokens (a kept span starts at a user message). 0 keeps only the newest.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `method`               | `summary`  | `summary` asks the model for a summary, `truncate` omits older history. **Experimental:** `snapcompact` draws the older history as monospaced text in PNG image frames and attaches them in place of a summary: no model call, and a model that reads images must read them back. A model that does not read images, `imageInput` set to `withhold`, or history needing more than `snapFrames` frames uses `summary` instead (then `methodFallback`). Never chosen unless you set it. Frames are drawn in plain ASCII (other characters show as `?`) and stay with the session. |
| `snapFrames`           | `6`        | Experimental: most frames a snapcompact checkpoint may hold (1 to 8; also capped at about 450 KB of image data).                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `snapFrameSize`        | `768`      | Experimental: side of one square frame in pixels (256 to 2048); a frame holds about (size-12)/7 characters by (size-12)/12 lines.                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `methodFallback`       | `none`     | `truncate`: when a summary fails, omit older history deterministically instead of stopping.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `summaryMaxBytes`      | `65536`    | Largest summary a compaction accepts (1024 to 262144).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `maxRequestBytes`      | `700000`   | Largest serialized request, in bytes, for the Messages API, which resets connections above about 780 KB. See below. 0 disables.                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `extraRuleFiles`       | empty      | Up to 8 more workspace-relative `.md`, `.mdc` or `.txt` files read as [rule files](rule-files.md).                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `ruleFileMaxBytes`     | `32768`    | Most one rule file contributes (1024 to 262144); the total is three times this, at least 96 KiB.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `ruleWalkUp`           | `on`       | `rules.walkUp`: also read the [rule files](rule-files.md) of the folders above the workspace, up to the repository root (home folder with no repository); `config.projectWalkUp` is the separate switch for `.sypi` config.                                                                                                                                                                                                                                                                                                                                                     |
| `ruleUserFile`         | `rules.md` | `rules.userFile`: a `.md`, `.mdc` or `.txt` name inside SyPi's home folder, read before the project's rule files; empty reads none. Rule files may `@import` more, up to 5 hops.                                                                                                                                                                                                                                                                                                                                                                                                |
| `includeModel`         | `off`      | `on` adds a line naming the model to the instructions.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `environmentLine`      | `on`       | `on` adds a line with the date, the working folder, the platform and the git branch to the instructions, after the stable part; `off` leaves it out.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `autoPrune`            | `off`      | `on` leaves out of each request the tool results from before the current turn beyond the newest `autoPruneKeepLast`; the stored conversation and originals stay, and a left-out result points to its original. Only results whose original is still readable are dropped.                                                                                                                                                                                                                                                                                                       |
| `autoPruneKeepLast`    | `20`       | Tool results kept whole when `autoPrune` is on (1 to 10000).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `supersedeReads`       | `on`       | `on` replaces an older complete read of a file, read whole again later, with a short stand-in in each request; the stored conversation and originals stay.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `dropUseless`          | `on`       | `on` replaces consumed tool results that found nothing (no matches, empty output, timed-out waits) with a short stand-in in each request; originals stay.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `workspaceTree`        | `off`      | `shallow` or `full` adds a names-only listing of the workspace (depth 1 or 4, hidden folders and build output skipped) to the instructions.                                                                                                                                                                                                                                                                                                                                                                                                                                     |

`maxRequestBytes` guards the Messages API only. A request above it is compacted first (asking
for consent unless `compaction` is `auto`); if compaction is declined or cannot shrink it enough,
the message is not sent and the error says to run `/compact` or raise the limit.

A summary or truncation keeps the user's own prompts from the compacted span word for word beside
it, newest first up to about 16 KB, so earlier instructions survive later compactions too.

Session and handoff settings in the app:

| Setting                      | Default          | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context.idleCompactMinutes` | `0`              | After this many idle minutes (no run, no approval waiting) a conversation the runtime reports at or above the profile's compaction threshold (or at `context.idleCompactTokens`) is compacted; the summary may cost tokens. 0 is off.                                                                                                                                                                                                                                                        |
| `context.idleCompactTokens`  | `0`              | Idle compaction once the latest request holds this many tokens. 0 uses the profile's own compaction threshold (see [Context keys](#context-keys)). Needs `context.idleCompactMinutes` above 0.                                                                                                                                                                                                                                                                                               |
| `session.recapOnResume`      | `false`          | Returning to a session after `session.recapAfterMinutes` adds a note with the time away and the last request and reply, built from the saved transcript (no model call).                                                                                                                                                                                                                                                                                                                     |
| `session.recapAfterMinutes`  | `30`             | Minutes away before that recap shows.                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `session.recapTemplate`      | see setting      | Wording of the recap; `{away}`, `{request}`, `{reply}`.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `launch.resumeLast`          | `false`          | Start in the most recent session that ran in this workspace (known to the home dashboard's record) instead of a new one.                                                                                                                                                                                                                                                                                                                                                                     |
| `launch.quiet`               | `false`          | One switch for a quiet start: no landing artwork (`hero.enabled` off), no intro (`launch.mode` off) and no tip or folder line on the home page.                                                                                                                                                                                                                                                                                                                                              |
| `ui.mode`                    | `full`           | `full`: header, sidebars, panes and palette around the conversation. `minimal`: only the conversation, the composer and one status line; panes and sheets open over the whole screen. Same commands, keys and plugins in both. `/ui` switches and remembers; `--set ui.mode=minimal` for one run.                                                                                                                                                                                            |
| `ui.fullOnlyToast`           | see setting      | Toast when a key or command only the Full interface has (zen mode, the sidebars) is used in Minimal; `{action}` names it.                                                                                                                                                                                                                                                                                                                                                                    |
| `ui.printOnExit`             | `false`          | When the app closes, print the conversation (your messages after `> `, replies, one `* tool` line per call) to the terminal so it stays in the scrollback. Nothing is printed when output is not a terminal.                                                                                                                                                                                                                                                                                 |
| `plan.useModelRole`          | `false`          | While plan mode is planning or waiting for your decision, your messages run on the `plan` model role; with none bound the session's model answers.                                                                                                                                                                                                                                                                                                                                           |
| `plan.freshSession`          | `never`          | The default way an approved plan is carried out (there is no separate setting for it): `never` stays in the session, `ask` opens a question first (Stay here, Start fresh, and Run on the Execution model when one is set; Esc or closing it continues here and sends the approval message; the question closes unanswered if you switch session), `always` starts a new session at once. With `never` the question still appears when `plan.executeModel` is set and `prewalk.auto` is off. |
| `plan.freshSummary`          | `true`           | A fresh session's first message holds the approved plan and a recap of the planning written by the handoff summary model (`handoff.modelRole`), never the transcript; if the recap fails a notice says so and only the plan is sent. Off asks that model nothing.                                                                                                                                                                                                                            |
| `plan.executeModel`          | empty            | The model that carries out an approved plan (name or id as the model list shows it); empty keeps the current model. Offered as a button at approval; the switch is announced in the transcript and stays until you change it (`/model`). A model of another account asks first while `models.confirmDestination` is on.                                                                                                                                                                      |
| `prewalk.auto`               | `false`          | Plan on a strong model, run on a cheaper one: on approval switch to `plan.executeModel` without the button, with a notice. Never changes account silently: another account asks first. Does nothing while `plan.executeModel` is empty.                                                                                                                                                                                                                                                      |
| `fork.summarize`             | `ask`            | After a fork from an earlier message, the conversation left on the original: `never` ignores it, `ask` opens a question (Summarize or Not now) offering `/fork-summary`, `always` summarizes it at once and sends the summary to the new session.                                                                                                                                                                                                                                            |
| `handoff.timeoutSeconds`     | `0`              | Cancel the handoff summary after this many seconds (0 waits).                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `handoff.saveToDisk`         | `false`          | Also write the reviewed summary to a new Markdown file when the new session starts.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `handoff.directory`          | `.sypi/handoffs` | Workspace folder for those files; never outside the workspace, never overwritten.                                                                                                                                                                                                                                                                                                                                                                                                            |

## Examples

```toml
[appearance]
ascii = true            # plain ASCII glyphs for terminals without symbol fonts

[transcript]
style = "flat"          # chat, flat or compact
codeLineNumbers = true

[composer]
shellPrefix = "!"
historySize = 200

[context]
idleCompactMinutes = 15   # compact a conversation left idle at the profile's compaction threshold
```

## Session packs

`sessions.packIncludeFiles` (default on) and `sessions.packMaxMegabytes` (default 50), in Settings,
Behaviour, Storage, steer `sypi --pack` and `sypi --unpack`; see [command line](cli.md#session-packs).
