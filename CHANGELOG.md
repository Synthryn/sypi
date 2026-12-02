# Changelog

## Unreleased

### Approval-gated turns and runtime ownership

- A workspace search that asks for each file no longer spends its 10 s budget while you answer the approvals, and running out of its own time now tells the model instead of cutting the whole turn off ("The reply was cut off…") and holding the session's queue.
- Resume queue (`/continue-queue`) now also lifts the runtime's hold on a cut-off session, so the next message reports the session's real state instead of the same cut-off notice until the runtime restarts.
- Starting a second runtime on a state directory a live runtime still owns now names that process, so it is clear to attach or quit it rather than look for stale credentials; a runtime that died (SIGKILL or crash) is still reclaimed on the next launch.

### Sessions: starting and sending are reliable

- A refused plugin reconciliation no longer fails `/new` (or opening, importing or deleting a session): the session is made and selected, and the refusal is logged by the runtime. Before, the client was told the switch failed after the runtime had made it, and then could not send.
- Enter and Send read the draft when pressed, not from the last render, so a press that races typing no longer sends nothing; a message sent before the runtime attached clears the text the attach copied to the real session.
- A lone message the runtime has yet to start no longer flashes "queued"; the queue shows when a message waits behind another or the queue is held.

### Sign-in and model picker fixes

- The sign-in sheet's fields are rounded text boxes with a focus ring: click anywhere in one to type, and text typed or pasted shows. The sign-in address sits in a read-only box with a copy button. Browser sign-in failures say why, with the HTTP class (401 unauthorized, 403, 404, 429, 5xx, network) and never a token or body; they no longer end in "details withheld".
- A sign-in's starting model is chosen from the provider's list (the catalogue now carries each host's built-in models), not typed. A finished sign-in shows a check, "Signed in to <provider>" and Continue, which returns to the providers so onboarding can sign in to several.
- Choose model opens at once with a loading line, shows "Switching to <model>" after Enter, and onboarding's model step names the chosen model. Rows use icons for reasoning and vision and put them before context and cost so they are not cut off.
- Claude models other than Sonnet/Opus 4.6 now report reasoning levels: Opus 4.5 takes low/medium/high with a thinking budget, 4.7 and later take low to max, and Haiku 4.5 takes a thinking budget. Setting names `models.reasoningBadge`, `thinkingBadge`, `visionBadge` take `{icon}`.

### Meta addresses

- `@kind/path?query:from-to` names things SyPi keeps: `@agents/peers`, `@session/<id>?turns=-3`, `@out/<name>:10-40`, `@jobs/<id>`, `@plugins/<name>`, `@settings/<key>`, `@docs/<page>`, plus skills, rules, git and help. The `read` and `search` tools take an address as their path; they are the agent's, the message box `@` stays for files. A file called like a kind is `@./name`. See `docs/addresses.md`.
- Addresses in replies and `read` cards are links that open what they name, read-only, in a sheet (Esc returns); the runtime answers a new `client.address.read` with the agent's profile scoping and masks. Settings `addresses.links` and `addresses.linkStyle`.
- New setting `addresses.modelWrites` (default `read-only`): when `allowed` the model may message its own subagents, write its own artifacts under `@out` and stop its own jobs through an address. Settings, other sessions and package kinds are never writable. The runtime reads it when a run is admitted; models and packages cannot change it.
- Packages may offer read-only `@<package>/...` kinds through the new `sypi/sdk/addresses` entry; they follow the package's consent and vanish when it is disabled.
- Address links are in-app links (`sypi-address:`) that no terminal is handed, so web links in the same reply keep their own behaviour. Enabled package kinds are linked too (the client asks the runtime through `client.address.kinds` when the session or its packages change), and `search` cards link the address searched and each address that matched.

### Scheduled and heartbeat runs: pre-approved grants

- New profile setting `unattended runs` (Settings > Grants): `read-only` (default, as before) or `pre-approved`, where a scheduled or heartbeat run may write, run commands and send only with grants you list ahead of time. Anything else is refused, not queued for a person, and recorded in the run's tool results. The runtime enforces it from the admitted profile; a change reaches runs that start later, and revoking a grant blocks the next action of a run already admitted. Packages and models cannot select the mode or add grants.

### Client surfaces: pages and terminals from packages

- A package manifest may declare `clientSurfaces` (versioned): full-screen pages (palette entry, slash names, Esc returns) and terminals on the client's terminal surface. They exist only while the package is enabled; turning it off removes the page, ends the programs it opened and returns focus to the message box, without a restart. The install review lists them under "Adds to SyPi's screen". See the plugin SDK docs.
- Any package can add a page, not only the bundled ones: a page that names a `view` is drawn by the client from the portable nodes the package publishes (same controls, limits and look as its panel; same palette entry, slash names, Esc and live disable), so the package ships no client code. A package may declare terminal kinds too; the program of a kind a package declares is your setting `panes.programs` (`kind=command arguments`, separated by `;`), and a kind you did not list runs nothing.
- The panes package's actions (`panes.*`, `pane.escape`, `split.*`) are now part of the package: they appear in the palette, slash line and keymap editor only while it is enabled, and your own keymap overrides still apply. The key chords stay compiled into the keymap for the session, so a chord of a package that is off does nothing. Enabled packages no longer import their client code at startup; it loads the first time a page or action of theirs runs.
- `/stats` is now the official `stats` package, and lazygit, Neovim panes and split view are the official `panes` package (both in the Coding bundle). This is a change for existing setups: until the packages are installed, `/stats`, the lazygit and Neovim panes and split view are gone, and "open in Neovim" (review, explorer, context menu, a package's Open button) says to turn on the panes package. The first start after an upgrade shows a one-time notice that offers to review and install `stats` and `panes` (the normal review sheet; nothing installs without it) or dismiss it; the setting `extensions.upgradeNoticeDone` remembers the answer. Settings and keys you set keep applying once the packages are on.
- Package fixes: turning the panes package off now removes split view (an open split closes; turning it on again gives one split), a package only ends and restarts its own terminals, and only the official panes package gets the built-in lazygit and Neovim programs. Rebinding `pane.escape`, `split.toggle` or another package action now shows your chord in the palette, the tour and the pane.

### Plugin SDK: drawing entry and frame ids

- `sypi/sdk/draw` exports the raster `Canvas`, built-in font and PNG encoder; the git graph and usage charts import it instead of reaching into `packages/plugin-sdk` by path.
- `hostFrameId` in `sypi/sdk/host` reads an incoming frame's id; the plugin host loops use it in place of 62 copies of the same probe. Host reply values in several packages are checked with guards rather than asserted.
- Lint now rejects redundant type assertions and import cycles; the cycles in the runtime (application types, file turns, journal queries) and the code-mode plugin are broken.

### Visual leftovers: toasts, notification center, docks, command output

- Stacked toasts keep a row between them (each reads as its own card, also on a cells route where they have no shadow), and the notification center leaves a row between entries.
- The question and permission cards keep the page margin the composer and the approval card keep instead of touching the window's edge; a change review's worded action buttons wrap instead of running off the card's left edge.
- A command's output and a tool's code text are drawn in the monospace face on a graphics route too (the face was lost on a wrapping paragraph); the full-screen diff has its own title (`diff.modalTitle`, "Diff") instead of the open button's lowercase label.
- Known engine limit: one very long inline code span in a reply (a path with no spaces) cannot wrap and runs off the right edge.

### Discord is a two-way channel

- The Discord package now receives over the Gateway (outbound `wss:` only): direct messages and mentions from the user ids in `discordSenders` become turns of the open session, answers come back over REST, and file or command approvals can be answered from Discord with buttons or `approve <code>` replies (`discordApprovers`). It identifies with a new package secret (the bot token), heartbeats while the link lives, and resumes after a drop. New settings: `discordSenders`, `discordApprovers`, `discordChannels`, `discordMentionReply`, `gateway`. The scheduler README gains a "Daily briefing" recipe.

### Repository cleanup leftovers

- A damaged state file is set aside by an atomic rename to a unique name first, then linked to its `.bad-<time>` name without replacing an earlier copy, so a good file another process wrote meanwhile is never deleted.
- The root `package.json` is the only place declaring the client's dependencies; `csstype` (no importer) is gone; the capability inventory no longer carries a baseline commit and lists only claims checkable against the source.

### Landing moon

- The landing's mountains show a pale crescent moon instead of the sun at night, by your local time (`hero.celestial` auto, sun or moon; `hero.nightStartHour` 19 and `hero.nightEndHour` 6; `hero.timeZone` an IANA name, else this machine's zone, else America/New_York). It is decided as the landing draws and when a setting changes; nothing ticks.

### Responsive audit 2: narrow settings, empty states and fields

- Empty states (Extensions, MCP, permissions, destinations, package secrets and tokens) put their action under the words
  when beside them the words would be squeezed to a sliver, as in the two-pane settings page at 60 columns; the secrets
  and tokens headers no longer repeat the Refresh button the empty state already shows.
- Text fields cut their placeholder with an ellipsis to the width the box really has (the Extensions path field cut
  "Path to an extension folde" in a sheet and in settings); a setting's long value no longer shrinks its label to a letter.
- The settings page list scrolls to the open tab on a window too short to list every tab; the goal card keeps its card
  padding on a phone.

### Connect state of service panels, and no false "failed" while a plugin starts

- A panel button `client:connect:api` opens the guided "Connect an HTTP API" form. Slack, Notion, GitLab and Confluence
  show one card (what it does, **Connect**, Refresh) until a destination exists, instead of the setup paragraph above a
  working-looking search form; the command's status line still carries the full instructions.
- A package that is enabled and still starting (after install, enable or a settings refresh) is reported as active, not
  as `failed: no active host`, which made the extensions list and its toast claim a start failure that a refresh cleared.

### Plugin tabs

- Buttons may carry `selected` (true/false on every button of a run): the host draws such a run as one compact
  segmented control (tabs, roots, workspaces, connections, sort orders) or, for long runs and labels, a pick list.
  GitLab, containers, coverage, database, logs search and terraform use it instead of `●`/`○` labels
  ([docs/plugin-sdk.md](docs/plugin-sdk.md#tabs-and-pick-rows-selected-on-buttons)).

### Continuation allowance asks you first (`run.continue`)

- A package can no longer arm its own continuation allowance. A command may only _request_ turns and tokens; the host
  asks you ("Allow <package> to keep working up to N turns / M tokens in this session?", Allow or Deny) and arms only on
  Allow. Requests from the runtime's wake service or from commands the client ran on its own are refused, a request is
  refused while one waits or while a turn is using an allowance (no replacing or refilling), and packages need the new
  `run.continue` capability, shown in one sentence at installation. The allowance now counts every input token (cached
  included) plus output, and ends with a visible note if a model call reports no usage. The goal package requests it and
  pauses with a note when it is denied or the turn limit is reached.

### Tools from inside a tool (`tool.catalog`, `tool.nested`)

- Two new plugin capabilities: a package's own tool (or request hook) can read the run's tool list, and its tool
  can call other tools of the run, each through the same preparation, approval, hooks and recording as a call the
  model makes. Nested calls end with the parent, are capped (128 per call, 8 at once), cannot target the package's
  own tools and are recorded as `<parentCallId>::<n>`. Plugin-provided loops get the same surface. Request hooks may
  now also read the tool list. The installation review explains both capabilities in a sentence
  ([docs/plugin-sdk.md](docs/plugin-sdk.md#tools-from-inside-a-tool-toolcatalog-and-toolnested)).
- New `plugins/codemode` package (not in the catalog): one `run` tool takes a small JavaScript program (acorn parser,
  owned interpreter on its own thread with a memory ceiling and hard time limit, no eval, imports, timers or globals)
  that calls the session's other tools and returns only what it needs; failures come back as diagnostics.

### Modals

- Every modal (palette, pickers, cheatsheet, projects, quit, review, theme studio, status and the rest) is a centred dialog
  card on a desktop window with a dimmed scrim and a margin, and fullscreen on a phone or narrow window (full width and
  height, title bar with the close icon, scrolling content). No bottom sheets. Content scrolls inside the window.

### Chat polish

- Tool calls named `<parentCallId>::<n>` draw nested under their parent tool card as compact rows (status, name,
  short argument summary, each expandable) and never at the top level of the transcript; they update live while
  they run, and a nested call whose parent is unknown stays a normal card.
- Code blocks fold long lines by default (`chat.codeWrap`), the language label is a pill, and a message's time
  and model line has room under its last block. The composer's Send is a one-row button on a desktop (three rows
  on a touch screen).
- Tool, approval, todo and goal cards use pill status badges and icon tiles; Deny in the approval dock is a quiet
  button.

### Phone layout fixes (40-45 columns)

- Theme studio keeps its button rows in balanced pairs on a narrow window instead of leaving one button alone.
- The profile editor's label column is at most 55% of a narrow window and `profileEditor.labelWidth` now counts
  columns as documented (default 32, the width the editor always had on a desktop), so values are no longer cut to
  "n…" beside long labels.
- Settings names a model role's default as "Same as default" instead of printing its empty JSON binding.
- The diagram block's "show source" / "show diagram" button is a three-row tap target on a phone.
- The header chip cuts a long model name with an ellipsis and keeps the reasoning effort visible.

### Added directories

- `/add-dir <path>` adds an existing directory to this workspace, `/dirs` lists the workspace's
  directories and removes added ones ([docs/directories.md](docs/directories.md)). The agent's read, search, edit
  and write tools take an absolute path inside an added root and apply the same checks as in the workspace (no
  symlink in the way, the workspace's root-wide grants, revision and identity guards); `@` mentions and the file
  explorer list the added roots, and a file approval names its root. Added directories belong to the workspace: the
  runtime keeps them by workspace in its private state (not in the profile or the repository, so no repository can
  add folders to itself and another workspace never sees them), every session there (new, forked, handed off,
  restarted, any profile, subagents) uses them, and they are re-checked each time a run is admitted (a root that
  became a symlink, or fell into the workspace or SyPi's state, is dropped). The runtime refuses the workspace and
  SyPi's state (state directory, `SYPI_HOME`, `~/.sypi`); broad roots (`/`, your home, system folders, a parent of the
  workspace) are allowed with a warning in the `/add-dir` result and beside the root in `/dirs`. Calls in
  an added root always ask: persistent "always allow" patterns are by workspace-relative path and are not offered
  for them. `/wt` (a session-level worktree) is not added; see the doc for why.

### OpenTelemetry export

- New plugin `otel`: exports each run as an OpenTelemetry trace (a `sypi.run` root with child spans for model requests,
  tool calls, approvals, compactions and subagents) and cumulative token, cost, model-request and tool-call counters
  over OTLP/HTTP JSON to a collector connected with "Connect an HTTP API" (the host stores and adds the API key; plain
  http only for loopback). Never exports message text, tool arguments, outputs or paths; tool kinds are named only
  when `includeToolNames` is on. Spans are sent when a run ends (no idle timers) from a bounded queue; a down collector
  is left alone for 30 s, the oldest spans are dropped and counted. The panel shows the last export, the queue,
  failures and drops and has Test connection. Settings: service name, resource attributes, traces and metrics paths,
  sampling percent, metrics on/off, tool and model names, queue size, timeout.

### Model roles and reasoning effort

- Bind a model and account to a job in Settings > Models: `fast` (side questions, commit drafts), `slow` (for packages
  that ask for it), `plan` (plan review), `vision` (any turn with images) and `task` (sub-agents still on their
  suggested model). Enter on a
  role opens the model picker; an unset role uses the profile's own model, and so does a role whose account is gone.
  Roles are `[modelRoles]` settings (any layer, including a profile's). They belong to a profile: the window writes
  the roles its settings bind into the draft of the profile it is attached to (the profile's Context setting
  `modelRoles`), and the runtime reads them only from the profile snapshot a run, `/side`, handoff or sub-agent is
  admitted with. They are no longer part of `client.runtime.policy.set`, so one window's roles cannot steer another
  profile, a channel run or a background wake, and a queued message keeps the roles it was admitted with. A profile
  with no usable model of its own gets no role route either, and an image turn whose bound `vision` model is gone
  is refused with a message instead of going to a model that cannot read images. Roles name this machine's
  accounts, so profile export leaves them out and import refuses them. Package `model.submit` effects may carry a
  `role` hint.
- `/effort <low|medium|high|max|default>` sets the session model's reasoning effort, `/effort <level> next` only
  until the next prompt is admitted (`/think` is the same command). `max` is the highest level the model lists; the
  header and the status line's model segment show the effort (`[effort] format`).

### Handoff

- `/handoff [focus]` has the runtime's model write a short summary of the session (goal, decisions, files touched,
  open to-dos, next steps), shows it in a sheet to read and edit, then starts a fresh session in the same workspace
  and profile whose first message is that summary. The original session is untouched and the library lists the new
  one as "handed off from" it. The compaction states offer "Hand off instead". Settings (Behaviour, Handoff): summary
  model role, prompt, to-dos, changed files, conversation limit and every piece of text.

### Startup

- A repeat start remembers the native engine's verified digest at `<home>/cache/native-trust.json` instead of hashing
  the 24 MB binary again, and the settings registry resolves each layer's entries once rather than every setting
  against every layer (about 5 ms off the warm start to the composer; the first frame is unchanged).
- The tooltip library (react-stately, about 50 ms to load) is loaded in a task of its own right after the first screen and the late features, so the first hover or keystroke no longer stalls on it; the settings registry no longer re-checks every definition's id and default at startup (a test does).

### Removed

- The `forgejo`, `plane`, `error-tracker` and `mcp-market` plugins are removed from the catalog, the bundles and the source tree. Diagrams, the file explorer and revert leave the catalog and bundles: they are part of the core app now.

### Diagrams in core

- A fenced `mermaid`, `dot`/`graphviz` or `plantuml` block in a reply is drawn as a picture where the terminal draws
  images, with a button that swaps it for its source; anywhere else (cell route, renderer missing, bad source, over
  the limits) it stays a code block with the reason above it. Mermaid flowcharts, state and sequence diagrams use a
  built-in renderer; other Mermaid kinds need your `mmdc`, dot needs `dot`, PlantUML needs `plantuml` (nothing is
  downloaded). Pictures use the active theme's colours and are cached under `~/.sypi/cache/diagrams` by a digest of
  the source and look. The renderer loads only when a diagram block first appears. Settings: `[diagrams]` (per
  language, renderer paths, size, time and cache limits) in Settings > Interface.
- The `diagrams` plugin and its `diagram.render` model tool are gone: the tool existed only because a chat reply could
  not draw a block, which the client now does itself. The picture canvas moved to the client; the git-graph and
  usage-insights plugins draw with it from there.

### Headless

- `sypi -p "prompt"` runs one prompt in a new session and streams the answer to stdout; piped stdin
  is appended (`git diff | sypi -p "review this"`). `--json`, `--model`, `--profile` and
  `--continue <sessionId|last>` are supported. It exits 0 on success and non-zero with a one-line
  reason otherwise.
- A headless run never approves for you: an approval fails the run and names the tool; `--allow
<tool>` allows that tool's approvals once, for this run only (security trade-off in the docs).
- `sypi --mode ndjson` speaks line-delimited JSON over stdio: prompts in, text deltas, tool calls,
  approval requests (answered with an `approval_answer` message) and `done` out.
- Neither mode loads SyTUI or React (`createStore` moved to a React-free module for this).
  See [headless](docs/headless.md).

### Panels, approvals and slash commands

- The file explorer is part of the client: `/files [filter]` (settings `explorer.*`) shows the workspace tree with git
  markers and the agent's edits, optionally in the left sidebar, with attach `@path`, open in the editor, reveal in
  review and copy. The `file-explorer` package is removed.

- A card a package adds to its panel (a staged request to approve, a reply) is scrolled into view when you pressed
  something in the panel, even when it lands above the part you were looking at.
- On the empty home screen the plugin panel may use `pluginViews.homeShare` (default 80 %) of the window's rows,
  since no conversation needs the room; Settings > Plugins has it with the other panel height shares.
- A tool call's elapsed time no longer counts the time the run waited for you to answer an approval.
- A package settings change made while the connection holds an unsaved profile edit no longer drops the plugin
  registry ("profile changed"): commands and panels read the saved profile until the edit is resolved.

### Bundles and package size

- New quick-start bundles: Assistant (always-on: scheduler, notifications, memory, goals, sub-agents, voice,
  browser, Slack), On-call (errors, logs, clusters, containers, cloud, hosts, alerts, Slack, GitHub) and Team
  (Linear, Jira, Confluence, Notion, Slack, GitHub, plans). Agent now means autonomous coding only.
- The package ships one precompiled stylesheet (the default theme's) instead of 50: the tarball drops from
  34.2 MB to 30.5 MB. Another theme compiles once at its first start and is cached at `<home>/cache/tailwind.json`.

### Scheduled work while closed

- Plugin wakes (the scheduler's reminders, cron and `run:` jobs) now live in the headless runtime: one timer for the
  earliest due wake, none while no wake exists, persisted in `wakes.json`. They fire with no client attached, and a wake
  due while the runtime was down runs once on the next start, logged as late. `sypi-runtime --background` keeps the
  runtime alive with no client until it is signalled. The client no longer keeps a wake timer.

### Channels

- Plugins can declare a messaging **channel**: the host holds one outbound `wss:` link for them (no listening socket), routes
  messages from the listed senders of the profile into the open session under its normal approval policy, and sends the
  answer back through the same package. Unlisted senders are dropped and reported.
- Approvals can be answered from a channel only for senders enabled for it, with the exact approval id and a single-use,
  5-minute code; every remote answer is recorded and shown in the Jobs tray. Allow-once or deny only.
- Slack: receive direct messages and mentions and answer them over Socket Mode, with Approve and Deny buttons. See
  [Channels](docs/plugin-sdk.md#channels-inbound-messages-and-remote-approvals).

### Merge conflicts

- New official `merge-conflicts` package: after a merge, rebase, cherry-pick or revert stops on conflicts, `/conflicts`
  lists the conflicted files (from `git status`) and shows each conflict side by side (ours, theirs and the diff3 base,
  with the marker labels; the columns stack on a phone). Per conflict: take ours, theirs or both, edit the result in a
  text area, then mark the file resolved (`git add`). The model has `conflicts_list`, `conflicts_show` and
  `conflicts_resolve` (consent every call). Every file change is a host `workspace.write` shown as a diff and written
  only on approval; binary files are refused, CRLF is kept, and a result that still has markers is refused unless asked.

### Status line

- The status line is customizable in core Settings > Status line with a live wide and phone preview: presets
  (Minimal, Developer, Full, Chips), a centre group, per-segment colour and icon, density, separate narrow
  layouts below a column width, plus new `clock` and `focus` segments and `/focus-timer`. The `status-styles`
  package is removed; its segments are core again: `git` (branch, `±n`, `↑n`, `↓n`), `cost` (session spend from
  receipts), `load`, `battery` (macOS and Linux; hidden without one) and `versions` (node, python, go, rust). They
  read only while shown: git and cost on run end and workspace change, load and battery on the shared minute tick,
  versions once; no timers otherwise. The centre group is centred on the bar when both sides leave room.

### Skills

- The Skills package browses the public skills index that `npx skills` uses: `/skills market` (search as you type,
  popular, trending), a detail with publisher, installs, source and a `SKILL.md` preview, and install through the same
  review sheet with its digest. The index is read through a consented `GET` destination (the guided "Connect an HTTP API"
  form); a panel with no buttons no longer breaks the host's frame contract.

### Chat, composer and header customisation

- Settings has Chat, Composer and Header tabs right after Appearance, each with a live preview drawn from the
  values you have staged (the real message, tool card, composer and header views over a small sample).
- New Chat settings: `chat.userAlign` (your bubbles right or left), `chat.avatar` (theme mark, initial or none),
  `chat.timestampWhen` (always or on hover) and `chat.timestampFormat` (time or date and time),
  `chat.markdownSpacing` and `chat.headingStyle`, `chat.codeBorder`, `chat.codeBackground` and `chat.codeWrap`,
  `chat.toolDensity` and `chat.toolsOpen` (per tool, all open or all folded).
- New `composer.border` (none, line, accent) and `header.showTitle` / `header.showMark`. The composer hint and
  placeholder and the header size moved into the Composer and Header tabs; the transcript, turn header and tool card
  settings moved into Chat. No key changed name.

### Usage insights

- New official plugin `usage-insights` (`/insights`): records, locally and in one bounded file, every model request
  (provider, model, input, output, cache read and written, cost, time to answer, failed and cancelled), every tool
  call (kind, time, outcome, files and lines written), approvals (asked, allowed, denied, time to answer),
  compactions, subagent runs, turns, sessions, hours of the day and day streaks. The panel has summary cards, four
  chart pictures (tokens and cost per day, model mix, time in tools, approval wait), period / model / project
  filters and Export CSV / JSON through an approved workspace write. Retention is a setting; nothing is timed at idle.
- Observer events: `model.usage` also carries `provider` and `cacheWriteTokens`; the new `tool.finished` phase reports
  every tool call's kind, duration, outcome, whether it named a file and how many lines it wrote (never arguments).

### Themes are core

- 50 built-in themes (25 dark, 25 light) ship with the client, every one meeting the contrast audit, and the three extra
  icon packs (outline, heavy, tags) join the base five. The theme pack plugin is removed: its themes and icon packs are
  built in, and the catalog no longer lists it. A theme file the pack installed keeps working.
- Settings > Appearance lists themes in Dark and Light groups with search and a live preview. Any theme, built-in or
  yours, edits in place in the theme studio (Ctrl+E on the list): a built-in is saved as your copy under the same id
  and "Reset to built-in" deletes it. "Duplicate" in the studio and "New theme" start a theme of your own.
- The palettes are parsed on first use, so a start that never lists themes does not build them.

### Removed plugins

- Removed the skill-like and niche official plugins env-doctor, output-styles, release-notes, env-files, a11y-audit, benchmarks, bundle-size, code-metrics, data-explorer, dep-graph, deploy, experiments, graphql, i18n, licenses, prose-lint, scratchpad, search-replace, snippets, todo-scan, profiler, image-gen, local-models, log-tail, secrets-scan and regex-lab.

### Plugin settings

- A manifest can declare `settings` (text, url, integer with min and max, boolean and choice fields, each with a label,
  help and default). The host validates the declaration; Settings > Plugins draws a form per installed, enabled package
  and saves it into the package's settings in the active profile, keeping every other key. A package that is removed or
  switched off loses its form. Notion, Jira and GitHub declare theirs and read their bounds and defaults from it.

### Plugin panels

- A one-line field may send as you type (`live: true` on an `input` node): the client sends the text a moment after the
  last edit and keeps the keyboard in the field when the panel answers.
- A panel the keyboard is in grows to a larger share of the window (Settings: Focused panel max height, and the phone
  one), so a form can be filled in without scrolling; it returns to its resting height when the keyboard leaves.
- The landing's artwork and the suggestions under the composer step aside while a plugin panel is open above the composer,
  so the panel gets those rows.
- A field that is only partly in view is scrolled whole into view when it takes the keyboard.
- A press that makes new content (a form opening, a card waiting for approval) moves the keyboard to its first field or
  button and scrolls it into view, instead of leaving the keyboard on the button that was pressed.
- The consent card's "more answers" menu rows are as tall as a tap target wherever targets are enlarged (a phone, or
  Settings: Minimum tap target), not only below the narrow width.

### Network destinations and consent

- A request under a folder destination may carry an encoded slash inside a path segment (`/projects/group%2Fname`);
  the prefix is checked on the decoded path too, and dot segments (including `..;`), encoded backslashes, control
  characters and any `%25` (double encoding) are refused. The GitLab package uses GitLab's own project route instead of a project search.
- "Allow for session" on a package's consent now clears every waiting request for the same destination and method from
  the dock; before, the twins ran but stayed on screen and could not be answered.

### Motion polish

- The "Jump to live" pill floats above the composer, shows how many messages arrived while you were scrolled up, and
  glides to the end (Settings: Smooth jump to live).
- A streaming reply's small mark breathes on the live pulse (Typing mark); a message that arrives while you watch fades
  in on cell terminals (Fade in new messages; pixel text cannot be dimmed, so it appears at once there).
- Tool cards open and close with a short height animation and a turning marker (Animate tool cards).
- Suggestion cards on the landing are raised under the pointer and tinted while pressed.
- Toasts slide in from the edge they are stacked against and show a thin countdown bar (Slide in, Countdown bar).
- Reduce motion makes all of these instant.

### Phone width (40 columns)

- Onboarding's theme step lists the themes one per row on a narrow window instead of wrapping chips with one left alone.
- A chip (the header's model name) is cut with an ellipsis when it does not fit, instead of being clipped.
- Settings rows stack the label above its value and badges on a narrow window; the stats figures sit two to a row.
- The quit dialog's "remember" mark no longer turns its label monospace; the pages' hidden key field no longer shows a
  caret box on light themes.
- A theme's derived success, warning, danger and info colours now read (AA) on their own tinted chips too.

### Plugin panels

- A plugin panel keeps the keyboard on the button you pressed when it republishes (the same button, else the nearest one)
  instead of handing it to the composer.
- The panel is capped at half the window (`pluginViews.maxShare`, default 50; was 75) and 40% on a phone
  (`pluginViews.maxSharePhone`) and scrolls inside; a chevron on its header folds it to the header (a tap; not a Tab stop,
  and absent in a sidebar).
- A destructive button (delete, remove, discard...) asks for a second tap, saying `pluginViews.confirmText` in words even
  when its button is an icon; leaving it disarms it. `pluginViews.confirmDestructive` turns this off.
- A plugin table starts from the window's width, so it never flashes too wide before it stacks into cards.

### Host polish (plugins)

- Palette: a plugin command is listed by its title ("Memory list") with its description as the line under it.
- A plugin panel no longer repeats its title (the provenance chip, the view title and a same-named group collapse to one).
- Extensions: Enter in the path field starts the review; a plugin table that does not fit the width shows each row as
  `label value` lines instead of cutting columns off.
- Tour: keys typed during the tour no longer appear in its hidden key field.

### Scheduled prompts and reminders

- New official package `@sypi/scheduler`: `/schedule` (`/cron`, `/remind`) adds `every weekday 9:00 run: summarize open
PRs`, `in 20m remind me to check the deploy`, `at 5pm ...`, `every 2h ...` or a cron expression; the panel lists,
  pauses, resumes and deletes schedules with their next run and last result. A due prompt runs read-only as a job in the
  Jobs tray; a reminder is a notification. Schedules are kept in the package's data folder.
- New client "wake at" for plugins (`wake:<ms>:<command>` text node, docs/plugin-sdk.md): one shared timer for the earliest
  wake, none while nothing is scheduled, kept in `<state>/wakes.json` across restarts.

### Phone polish

- Edit sits on the footnote row beside the timestamp, so your bubble hugs its text. The fork icon is `Ψ` (it renders
  in every terminal font). New setting `ui.iconSize` (compact, regular, large; default regular) sizes icon-only buttons.
- Settings at 80x24 puts the hint and compact Reset/Revert/Save on one row. Close buttons of skills, profiles and panes
  are the kit's close icon.
- A possible MCP prompt command (`/extensions`) typed while the prompt mappings load now waits for them and then runs,
  instead of being refused with "MCP prompt mappings loading"; a second Enter while it waits does nothing.

### Projects switcher

- `/projects` (`/p`, `/open`, Alt+P, palette) lists the folders SyPi has been opened in: pinned first, then newest, with git
  branch, session count and age. Search, Enter opens one with `/cd`, a new-tab button starts a session first, pin and
  remove from the list. On a phone each row has one `more` button that opens the three as large targets. A compact
  projects card on the home dashboard lists the next few. Settings `projects.listSize`, `projects.card`,
  `projects.cardSize`, `projects.width` and the words; the list is `<home>/projects.json`.

### Message actions as icons

- The bar under a message is compact icon buttons (copy, markdown, retry, fork, quote, pin; tooltip and accessible name
  are the words). It shows on hover, keyboard focus, or a tap of the bubble (the next tap closes it); on a phone it is
  not reserved a row. New setting `messageActions.latest` keeps the newest reply's bar showing (default off).
- The Edit button in your own bubble is a quiet icon button. Every built-in context-menu item has an icon (new icon ids
  `markdown`, `open`, `save` in every pack). New core command `/vim` switches the vim key preset on and off.

### Start-up and first-open speed

- Icon-only buttons wear their tooltip once the first screen is drawn (loading the tooltip machinery cost about 45 ms
  on the way to the composer). Shortcut hints share one action catalog instead of building one per button.
- Stats, the session timeline, split view, stored originals, panes, multiplexers and the guided tour install the first
  time one of their actions runs (`features/lazy.ts`), so their code, stores and subscriptions are not part of the
  start. The tour's tip and its open-after-onboarding cue, and the multiplexer title inside tmux or zellij, stay
  immediate. Stats counts runs from its first open and then reads the saved requests the ledger missed.
- `pnpm run perf` measures a home whose one-time first-launch intro has already played (the intro dims the first
  frame for 1.6 s on the first launch only).

### Command icons, aliases and familiar commands

- Every action has a semantic icon (`ACTION_ICONS`, new ids in every icon pack: unicode, nerd-font, emoji, ascii) and the
  slash popover leads each row with it, in an aligned column. `useActionIcon()` / `actionGlyph()` give palettes, the
  cheat sheet and menus the same glyph; an unknown id draws the generic `command` glyph.
- A plugin manifest command may declare `icon` (a semantic id) and `aliases` (slash names; at most 8, never repeating a
  name or alias of the package). The client takes them from the installed extensions; an alias another command, or a
  familiar core alias, already answers to stays with that command. Every official command has an icon; `/memory` and
  `/subagents` are aliases. Packed archives and the catalog still need repinning.
- New core commands: `/logout` (asks, then signs out of the account of the model in use), `/copy`, `/permissions`,
  `/mcp`, `/bug` (fills the prompt with version and environment, sends nothing) and `/status`. Their wording is the
  `slashCommands.*` settings. There is no vim mode in the client, so no `/vim`.

### Plugin panels and trays look native

- Plugin panels, notices and sidebar modules are drawn with the design kit: buttons are kit buttons, choices a
  segmented control (or rows with a selected mark when long), groups cards with a section heading, notices tinted
  cards with a severity icon. `button` nodes and `choice` options take an optional `icon` (see the plugin SDK).
- Session tabs, the jobs and agents trays, the split view header, panes tabs, memory and goal use the kit's buttons,
  rows and cards, with tap targets of at least the minimum size on touch. The split view covers a window narrower than
  `split.minColumns` as a drawer with a close icon.

### Pages on the design kit

- Settings, onboarding, the extension manager (Extensions and Bundles tabs), the session library, the profile editor, the
  theme studio, usage, the home dashboard and the first-run tour use the kit: sections are headers over raised cards, tabs
  are a segmented control, row actions are icon buttons, primary actions are regular three-row buttons and sheets get a
  title with a close icon. Settings keeps its tabs in a sidebar on a wide window and steps through them on a narrow one;
  onboarding is one centred card with the mark and title together, a short step counter, a single footnote hint line
  instead of keycap chips, and regular buttons.
- A page's hint line (`ui.pageHints`, `ui.hintSeparator`) is one quiet footnote that keeps Esc and Enter when it is short
  of room and never shows on a phone-sized window; `layout.hintsOneRow` off lets it wrap.

### Plugin bundles

- `catalog/bundles.json` groups official packages into quick-start bundles (Coding, Agent, Web, DevOps and cloud, Data,
  Writing and docs, Git hosting, Minimal), each with a description and an icon. Every member must be an official
  catalog package; `scripts/catalog.mjs` and the runtime both refuse a bundle that is not.
- Onboarding has a Bundles step of large icon cards (tap or Space to pick several; one column on a narrow screen, two on
  a wide one, one row per card on a short one). Next opens ONE combined review listing every plugin's permissions,
  tools and files; Install goes through the same installer and consent review as any package, one plugin after the
  other. A plugin that cannot be read or installed is listed by name with the runtime's reason and does not stop the
  rest. Skip installs nothing.
- The extension manager has a Bundles tab to install a bundle later (same combined review) and to remove one after a
  yes; a plugin another fully installed bundle lists stays. Wording, icons and layout are `onboarding.bundle*` settings
  (icons also in every icon pack); the `bundles` step is in `onboarding.steps`.

### A design kit, a symmetric header, a roomy composer and an intro

- `apps/sypi/src/ui` holds the shared kit the screens adopt: Button and IconButton (primary, secondary, destructive, quiet;
  regular is three rows, compact one; icon-only buttons keep their label as accessible name and tooltip), Chip, Card,
  SectionHeader, Toolbar, ListRow, SearchField, Segmented, SheetFrame, Appear, the spacing scale and frame-paced motion
  helpers (`ui.buttonSize`, `ui.headerSize`, `ui.minTarget`, `ui.minTargetRows`, `ui.minTargetColumns`, `ui.labels`,
  `ui.motionScale`). Theme files can set the type roles (`headline`, `callout`, `footnote`, `caption`) and the motion sizes
  (`micro`, `standard`, `large`); the icon packs draw the new `send`, `stop`, `menu`, `panels`, `settings`, `close`,
  `search`, `attach`, `mode` and `more` icons.
- The header centres the mark, the title, the session and model chips and the menu, panels and settings icon buttons on one
  line (`header.showSettings`, `header.settingsLabel`; the menu button now shows by default). The composer is a padded card
  with attach and model icon buttons, the field and a large Send button, stacked on a narrow window, with one quiet hint
  line (`ui.hints`, `ui.hintText`, `ui.attachLabel`, `ui.modelLabel`).
- The brand mark is a setting everywhere it shows: `gem.mark` is `gem`, `none`, `glyph` (your text) or `image` (your PNG or
  JPEG, `gem.image`). It replaces `gem.enabled`.
- A short intro (the app dims, the mark springs in, the title rises, both leave) plays after the first frame on the first
  launch, or every launch (`launch.mode`, `launch.durationMs`); it takes no input and reduced motion skips it.

### Terminal multiplexers

- Inside tmux, zellij, herdr, cmux or rex, lazygit, Neovim, a shell, a background job's output and a child agent's
  transcript can open as native panes or tabs; the pane or tab carries the session title and state and gets its old
  name back on exit; notices can use tmux, herdr and cmux's own message. `/workspace-layout` opens editor and git
  beside the agent. Every part is `multiplexers.*` (auto, on, off), falling back to the embedded pane.

### An empty session opens on a landing

- The mountain artwork sits above a centred composer, with the home dashboard under it. On a graphics terminal the
  artwork is a picture recoloured from the theme (sun in the accent, lines in the text colours); on other terminals it
  is braille cells scaled to the room, and it is left out where there is too little (`hero.*`: `enabled`, `art`, `file`
  for your own picture or text art, `render`, `tint`, `fill`, `maxColumns`, `maxRows`, `minRows`, `detail`, `composerWidth`,
  `below`, `belowShare`).
- Sending the first message is one motion: the artwork fades out, the composer glides to its place at the bottom and
  widens, and the conversation comes in above it (`hero.transition`, `hero.durationMs`, `hero.easing`, `hero.reverse`
  for the way back to a new session). Reduced motion and `hero.transition = false` switch at once.

### Original outputs page reads like a page

- "Show original" opens a header (tool, file, status, partial/pinned/retention chips, Pin, Raw), the request as
  labelled rows with the runtime's ids behind Details, and the result as the transcript's own cards (diff for an
  edit, command card, structured rows). `r` / the Raw button show the stored JSON, `i` toggles Details
  (`originals.keyRaw`, `originals.keyDetails`, `originals.valueChars`, plus the new labels).
- An edit card above the approval panel says it is waiting even when its row reaches the transcript after the
  approval (a read approved earlier in the same turn); the approval is linked to the call once it appears.

### Approvals preview the change from the runtime

- A file edit or write approval carries a bounded, masked diff the runtime works out from the file it will change
  (`preview`: unified hunk, `added`/`removed` counts, `truncated`). The client draws it and no longer reads the
  workspace itself, so it works for a remote runtime.
- The panel gives the diff the room: the file name sits in the title row, no scope line, hunk or padding rows.
  `Alt+Up`/`Alt+Down` scroll a row and `Alt+PageUp`/`Alt+PageDown` a page (`approval.scrollUp` and friends,
  `approvals.smoothScroll`).
- An edit card whose approval is still open reads `Waiting for your approval` (`approvals.waiting`) instead of
  `Tool result · outcome unknown`, then shows its diff.

### Four new official packages

Optional, separately installed and listed in the catalog (see [extensions](docs/extensions.md#official-packages)):

- `eval-kernel`: `eval.run` and `eval.reset` keep a Python and a JavaScript kernel per session between cells, like
  a notebook. Tables, JSON and PNG figures come back as typed results (figures are saved under the workspace and
  drawn inline); `/eval` shows kernels, recent cells and a Reset button. Not a sandbox: each `eval.run` asks for its
  own consent and shows the code.
- `security-scan`: `security.scan` and `/security` scan the workspace offline for secrets (masked in every
  snippet), risky code patterns and, with an advisory file you supply, known-vulnerable pinned dependencies.
- `debugger`: `debug.*` tools and a `/debug` panel drive a program through the Debug Adapter Protocol (a built-in
  Node adapter, and Python through `debugpy`): breakpoints, run to a stop, step, stack, variables and evaluate.
  `debug.launch` and `debug.evaluate` ask on every call.
- `stream-rules`: declarative rules that watch the model's replies and tool calls and `remind` the model, `hold` a
  call until you answered, or `stop` the turn; `/rules` shows each rule and how often it fired. The stop reads
  `Stopped by Stream rules: <message>`.
- `checkpoints`: the bytes of every file the agent is about to edit or write are kept per turn in the package's own
  data folder (no git needed). `/rewind` lists turns with their files and diffs and restores a turn, a file, or
  everything from a turn on; `/undo` and `/redo` move the last turn back and forth. A file you changed since the
  agent left it is never overwritten silently: the panel names it and waits for "Overwrite anyway". Retention (turns,
  days, bytes per file and per session) and the panel's size are settings.

### Packages can ask for a private data folder

- `hostValues` gains `dataDirectory`: the host creates `<state>/data/<package id>` and hands its path to the package
  as `SYPI_PLUGIN_DATA_DIR`. Install review lists it ("A private folder for its own files"); the host never reads or
  prunes it.

### Plan mode, ranked memory and structural code search

- `plan`: `/plan` turns on plan mode. The agent may read and search; every edit, write, command and MCP or package
  tool that is not read-only is refused until you approve a plan it submits with `plan__submit` (**Approve**,
  **Revise**, **Cancel**). The approved plan is added to every later request, so compaction cannot lose it. The old
  checklist moved to `/plan checklist`. Not a sandbox: the hold is a request hook and the host's permission checks
  still apply.
- `memory`: `memory.recall` ranks memories locally (BM25 scaled by recency and pins), `memory.pin` pins one, and
  `memory.reflect` asks a bound `reflect` child role to consolidate memories into a proposal that is saved only
  when you run `/memory-reflect-apply`. Optional auto-recall (`autoRecall`, off by default) adds the best matches to
  the request within a token budget; the memory panel shows a chip saying what was added. Memory approval has
  buttons.
- `code-intelligence`: `code.ast-search` finds code by shape (`$NAME`, `$$$NAME` metavariables, TypeScript and
  JavaScript, no server). Every code tool now returns a typed result drawn as a card (diagnostics table,
  match lists, symbol tree, diffs with the exact edits) instead of a JSON string.

### Hooks see MCP and package calls; tools can insist on asking

- `tool.before_effect` hooks now receive MCP and package tool calls (`mcp-tool`: source, owner, alias, redacted
  arguments, `readOnly`) and may refuse them, never rewrite them. Every request and tool hook input carries the run
  scope (`root`, or the `child` role that owns the run).
- A package tool may declare `consent.readOnly` (it changes nothing outside its own state; plan mode lets it run)
  and `consent.everyCall` (each call is approved on its own: the approval offers no session or saved grant).
  `debug.launch`, `debug.evaluate` and `eval.run` use the second.
- A manifest may carry `displayName` and `toolTitles`: tool cards read `<display name> · <tool title>`, panels
  and the extension manager use the display name, and a card that already draws its arguments in words folds the
  raw JSON behind a **Show arguments** button (`tools.pluginToolTitle`, `tools.argumentsShow`,
  `tools.argumentsHide`). A package's panel is capped at `pluginViews.maxShare` percent of the window, and a view
  draws one panel. Model aliases of package tools are now the readable `<package>__<tool>`.
- `trackEffects` in `sypi/sdk/host` lets a plugin report whether a failed invocation ran an effect. See the
  [plugin SDK](docs/plugin-sdk.md).

### MCP OAuth, and importing other tools' setup

- A remote MCP server that requires OAuth gets a **Sign in** button on the MCP page: the runtime discovers the
  authorization server, registers a client when it offers to (or uses a configured client id) and completes the PKCE
  code flow, on a loopback redirect or, over SSH, by pasting the address the browser ended on. Tokens stay in the
  runtime's private credential store per profile and server (`mcp.signInPollMs`, `mcp.showScopes`, `mcp.newScope`).
- In Profiles, **Find other tools** (`o`) scans fixed paths of VS Code, Cursor, Windsurf, Claude Code and Desktop,
  Gemini CLI, OpenCode, Codex CLI and GitHub Copilot for MCP servers, rules, instructions and skills, and creates a
  profile from the items you check. A bare command such as `npx` or `uvx` is resolved on the `PATH` of the process
  that opens the sheet and stored as an absolute path; a name found nowhere stays listed as blocked. Servers arrive
  disabled. See [importing settings](docs/import-settings.md#find-other-tools). Codex `config.toml` servers are now
  read; the file's other settings are not.

### One bubble per assistant turn

- An assistant turn's text, thinking and tool calls draw in one bubble under a single label
  (`transcript.groupReplies`, default on; off restores a bubble each). Queue rows show the state as a badge beside
  the message text. Approval and question docks fit an 80x30 terminal; `/help` lists the commands.
- A finished tool call replaces its placeholder result instead of leaving both.
- Startup verifies the native SyTUI binding on every start instead of trusting a cached digest; the active theme
  alone is resolved at start and settings reload does less work.

### A plugin's refusal reads as one, and no longer blocks the session

- A request hook that refuses a request (stream rules `stop`, plan mode, an advisor hold) can say why: the refused
  output takes an optional `message`. The failed turn's card reads `Stopped by <package display name>: <message>`
  (bounded to 200 characters, redacted) under a `Request stopped` title (`transcript.refusedTitle`) instead of
  "This session can't continue"; a hook that crashed is named the same way. The refusal is saved as the turn's
  `request-refused` failure, which keeps Retry and does not offer a new session: the next message goes on.

### The transcript keeps what the model said between tool calls

- Text the model writes before a tool call is saved with the turn and shown where it was written: text, tool, text,
  tool, reply, while the turn runs and after a reload or reattach (it used to be shown live and then dropped, leaving
  only the closing reply). Each round's text is bounded and redacted like the rest of the transcript. What the model
  is sent is unchanged.
- `scripts/qualify` runs its fake model on a free port of its own instead of a built-in local provider's fixed one
  (another run may hold those), and its submission ids are unique per run (a repeated id is replayed, not run).

### Sheets are pages; empty states, the question card and key hints

- Extensions, MCP, Permissions, Destinations, Plugin tokens and Git host open as pages like Usage and Settings: the
  shell header and status line, a title row with a close button, a padded scrolling body and key hints
  (`sheets.hints`). Their empty lists show a card with an icon, a title, one line of explanation and the action
  that fills them.
- The question card is bounded to `ask.maxHeightPercent` of the screen (never below `ask.minRows`): the options
  scroll inside it and follow the cursor, so the question, the key hints and Submit/Skip stay in view.
- "Open in Jobs" on a background command's card is a button.
- Key hints stay on one row (`layout.hintsOneRow`); when they do not fit, the least important are left out and Esc
  and Enter stay. Off: they wrap as before.

### `/stats`: tokens, cost, models, tools and activity by day

- `/stats` opens a page with a bar chart of tokens, cost, sessions or messages per day, over the last 7, 30 or 90 days
  (`1`/`2`/`3`, `m` switches the chart), the cache hit share, a by-model-and-provider table and the top tools by
  calls and failures. Totals live in a ledger of daily figures (`stats-ledger.json` in the SyPi home) that
  is updated incrementally: opening the page reads at most `stats.readBudget` older saved requests (`r` reads
  more) and repainting reads none. A request is dated by the finish time the runtime now records on its usage
  receipt (`finishedAtMs`); receipts saved before that was recorded are counted as undated and left off the chart.
  An older ledger is migrated: its request tallies are dropped and read again under the runtime's own finish times.
  Currency, symbol, rate, decimals, token format, ranges, chart style and day boundary are settings.

### Packages declare what the host gives them

- A manifest's `hostValues` names, from a closed list (`userThemesDirectory`, `sshAgentSocket`,
  `packageSettings`), the values the host hands the package at start. Install review lists them; a
  package that does not declare a value never receives it. The runtime no longer names any package
  to provide them. `guidedSetup: "git-host"` likewise replaces the guided Git host setup's
  package origin and id settings: the setup writes into the installed package that declares it.
  The code-intelligence package now reads `SYPI_PLUGIN_SETTINGS`. Plugins need a repin.

### The runtime stops on SIGTERM

- SIGTERM or SIGINT on a runtime with an unanswered approval (or running work) now cancels that work,
  records the approval as cancelled (it is never replayed), and releases `runtime.sock` within seconds;
  before, the runtime kept the socket and only `kill -9` freed it. A shutdown that has not finished in
  15 s exits anyway.

### Failed plugin calls say why

- A plugin tool call that fails no longer shows as a bare "tool" card or "Operation outcome unknown".
  A call that provably never ran (the plugin refused it, or it failed before being handed over) is
  a failed card with the tool's name and the reason, and the model is told the same reason; only a call
  that may have run stays unknown, now with its reason (redacted) shown.
- `ssh-hosts` reports failures before anything ran (unreadable settings, ssh cannot be started) as
  refusals, not unknown outcomes. A new **Use my SSH agent** button in `/ssh` (setting `useAgent`, off by
  default) lets ssh use the agent socket SyPi was started with; the runtime offers it to that plugin only.

### Subagents work out of the box

- Enabling the subagents package in a profile with none of its roles now binds two default roles
  (`general`, `reviewer`) to the profile's own model; explicit `hostChildWork` bindings are never
  replaced. With no roles at all, the delegate tool says what to configure instead of a bare
  "Role not offered".

### Tool cards and panels

- File searches, workspace searches, writes and todo updates now arrive with their name and
  arguments (the runtime keeps them with the call's original), so they draw as a card with the
  query and the matches (`path:line`, or `path @offset` while only the byte position is known)
  instead of a bare "tool" row. A call that failed before its original was stored is still unnamed.
- Drawn images carry a caption under the picture (`images.caption`, empty hides it).
- Plugin panels pad sideways only and sit tight on their titles, so an advisor panel needs about
  half the rows and fits next to the composer on a short screen; it still scrolls inside
  `pluginViews.maxRows` when it does not.
- The profile editor shows every row when the screen has room (`profileEditor.visibleRows`
  default 40) and scrolls only when the selected row leaves the list.
- The interrupted-work card uses the standard buttons.

### Long turns keep going

- A turn no longer stops after three model requests. Each profile has a per-turn request budget
  (Context settings `maxModelRequestsPerTurn`, default 100, `0` = unbounded; `maxModelRequestsPerChild`,
  default 30, for subagent turns); the turn keeps calling tools until the model is done, a stop, the
  usage limits or the budget ends it. Every request is rebuilt from the stored conversation, so
  compaction still happens mid-turn when the window fills.
- A turn that uses its budget closes cleanly (all tool results stored) and shows a "Paused at the
  request limit" card with a `Continue` button (`transcript.limitTitle`, `transcript.continueLabel`)
  that sends `runtime.continueText`. Continue now works in the same session; before, it was refused
  until the runtime restarted. A runtime killed mid-request is still never resumed automatically.
- Contributor fixture: `--fixture-provider --fixture-scenario chain`, then `chain <steps>`.

### Forking sessions

- `/fork` copies the conversation up to the last finished reply into a new session (same profile
  and model selection) and switches to it; `/fork pick` (or `/fork-from`, or the palette entry)
  lists the messages and forks from the one you choose. The original session is untouched, and
  nothing the original did is replayed: the copy holds the conversation text, attachments included,
  not the tool receipts, so a fork shows its messages but not the original's tool cards.
- The library lists a fork under the session it was forked from, with a `forked from "<excerpt>"`
  line (`fork.nest`, `fork.forkedFrom`, `fork.excerptChars`); `/tree` draws the session family of the
  current session and opens the one you pick.
- The card of a session that cannot continue has a `Fork from last good message` button
  (`fork.blockedLabel`) beside `Start new session`.
- Runtime: `client.session.fork` and `client.session.forks.list` (user only); the fork link is kept
  in the journal's metadata table, so no schema upgrade is needed.

### Background commands

- The model can start a long command in the background: `command` with `background: true` goes
  through the same grant and approval as a foreground command and answers at once with a job id.
  The new `wait` tool waits for one, several or all jobs (`until: any|all`, timeout up to ten
  minutes; jobs keep running when it times out) and returns each job's status, exit code and the end
  of its output; a job that ended before the call is reported once, by the next wait. Jobs belong to a session, are capped (8 running, 32 finished kept, 1 MiB of output
  each, one hour), stop when the session stops or a grant is revoked, and their output only ever
  leaves redacted. The runtime reports them as `job.updated` activity events and answers
  `client.job.output` (a range of a job's output) and `client.job.cancel`.
- The client lists background jobs in a Jobs tray (state glyph, command, running time, exit
  chip, the newest output lines, Cancel), opens one in a viewer above the composer (`/jobs`, action
  `jobs.open`), shows a `jobs` status segment counting what still runs, and sends a notification
  when a job ends (`notifications.onJobFinished`). Every glyph, chip, colour, size and text is a
  `jobs.*` setting. `sypi --fixture-provider --fixture-scenario jobs` runs the real runtime with a
  scripted model that starts a build and a watcher in the background; `--fixture jobs` is the
  scripted client-only version.

### Questions from the agent

- A run waiting for an approval no longer keeps a runtime alive for ever, nor loses the approval
  after the 30 s idle timeout: with no window attached it still counts as live work for
  `approvals.unattendedMinutes` (default 60; `0` waits until a window returns), then the approval
  is cancelled durably (never replayed) and the runtime exits. The quit dialog says how long a
  pending approval will wait (`quit.approvalWait`, `quit.approvalForever`).

- The core `ask` tool lets the model stop mid-turn and ask a single choice, a multiple choice or
  free text, with optional per-option descriptions, a recommended option and a timeout (up to an
  hour). The question shows as a card above the composer (arrows, Enter, Space, Tab for your own
  answer, Esc to skip); several queue. `ask.timeoutSeconds` (default 0, wait for you) makes a
  question without its own timeout answer itself with the recommendation, and
  `ask.unattendedMinutes` (default 10) skips a question nobody can see, so an unattended run does
  not hang. A question that was waiting is shown again when a client reconnects. `ask.enabled` off
  stops offering the tool; sizes, markers, hints and every text are `ask.*` settings.
  `sypi --fixture-provider --fixture-scenario ask` runs it against the real runtime.

### Official packages

Nine new optional packages are listed in the catalog (see [extensions](docs/extensions.md#official-packages)):
`export` (`/export`, HTML or Markdown), `theme-pack` (`/themes`, eight themes), `git` (read-only
`git.*` tools and `/commit`), `reader-formats` (`pdf.read`, `archive.*`, `sqlite.query`,
`json.query`), `ssh-hosts` (`ssh.*` tools and `/ssh`, approved per host), `forgejo` (pull
requests, issues and Actions; `/pr`, `/runs`), `image-gen` (`image.generate`), `advisor` (a second
opinion from a separately bound model) and `skills-registry` (`/skills`, `skill.create`). Each has
a README under `plugins/`.

- `search-fetch` searches through several engines in a fallback order (DuckDuckGo, SearXNG,
  Tavily, Exa) and `web.fetch` returns pages as Markdown in `maxBytes` pages with `offset`.
- Package tool output saved in the transcript draws as a named result card, and a package's
  form, table and choice views draw natively in its panel (`plugin.views`).

### Plugin tokens, tools and large bodies

- **Plugin tokens** (`plugin-credentials.open`, Destinations tab): a destination that names a
  credential gets a token you save, replace or clear, sent as `token` or `Bearer` by the runtime
  at send time; no package sees it and nothing reads it back (`pluginCredentials.*`).
- **Tool toggles:** the extension manager lists a package's model tools with **Offer** and
  **Withdraw** buttons. Enabling a package offers its tools (up to 32 per profile); offering
  never grants, each call still asks. A profile may hold 16 package instances.
- **File-backed network bodies:** a trusted destination with `maxFileBytes` lets a package save a
  response to a new workspace file (`saveTo`) or send a workspace file as a POST body
  (`bodyFile`), so megabyte bodies such as generated images need not fit a 64 KiB host frame
  ([plugin SDK](docs/plugin-sdk.md#large-bodies-through-workspace-files)).
- Closing a session no longer leaves an orphan package host process behind.

### Interrupted work and upgrades

- At start the runtime sweeps isolated subagent worktrees an earlier runtime left behind: empty
  ones are removed, ones with unsettled changes appear as a card (`branch · N files`) with
  **Apply** and **Discard** (`leftovers.*`).
- Processes a killed runtime left running (command process groups, the browser package's engine)
  are reaped at the next start.
- A runtime started before an upgrade is asked to leave when the client attaches and finds a
  different build, and a runtime of the current build starts instead. It refuses while a run is
  active or queued or another client is attached, so admitted work is never killed.

### Panes and subagents

- A pane whose program ended no longer leaves a blank tab holding the keyboard: with
  `panes.onExit` at its default (`closeOnSuccess`) a clean exit closes the tab, and any exit
  returns focus to the composer so shortcuts work again. `keep` shows the exit state with
  restart and close buttons (`panes.restartLabel`, action `panes.restart`); `close` always closes.
- A subagent can be stopped from the keyboard (`keys.agentsStop`, default `alt+x`).
- Installing, enabling, disabling or removing an extension refreshes the profile's selection
  revision; the next message was refused with `conflict` until the client restarted.
- `sypi --fixture-provider --fixture-scenario subagents` starts the runtime with a scripted model
  that calls the subagents package's delegate tool once with three parallel tasks (the package is
  installed from the checkout's built archive, the profile is seeded with three roles), so the
  agent tray and the live child view show real runtime children. Contributor-only; the delegate
  tool's consent is answered in the approval dock like any other.
- Parallel subagents: `delegate-tool` takes `tasks` (up to 16 `{role, task, isolate}`) and runs them
  through a bounded pool, at most `subagents.parallel` at once (default 4, 1 to 16; the client
  tells the runtime, which uses it in place of the profile's `active` limit and raises the provider
  request bound to match). Each child is summarised in the tool result; Stop cancels all of them
  and starts no more, and nothing completed is replayed.
- `isolate: true` gives a child its own git worktree and branch under `<state>/worktrees`, branched
  from HEAD, with file tools only (no commands). The result carries its diff; the model then calls
  `delegate-apply` with `apply` (merges the patch into the workspace files, uncommitted, refused on
  a conflict) or `discard`, each approved by the person. A worktree nobody settled is removed when
  the turn ends. The tray tags such agents (`subagents.isolatedLabel`). Runtime: `child.start`
  takes `isolation: "worktree"`, new `child.worktree` effect (`diff`, `apply`, `discard`).
- A package tool's consent request now shows in the approval dock with the package, tool and
  arguments, and answers Allow once, Allow for session (in memory, the same tool in the same
  session), Always allow or Deny.
- The agent line names a package tool by package, tool, role and task instead of its alias
  (`Call subagents delegate (scout): ...`); `intent.hiddenTools` lists generic tool names it omits.
- Package output saved in the transcript is a `plugin` tool card (`tools.titlePlugin`,
  `tools.collapsedPlugin`, `tools.iconPlugin`) headed by the package and what it said first; JSON
  a package wrote inside its text reads as words. The package content frame is a bordered box
  (`pluginViews.frameStart` labels it; `pluginViews.frameEnd` is gone).
- A subagent's view follows the child's latest message to the end, and a call the runtime could
  not read back shows no call id.

### Looks

- Text holding a status mark, fold triangle or rule (status line, todo headings) is drawn in the
  proportional face like the rest; only the glyph itself stays in the cell font.
- Diff rows use the theme's success and danger colours instead of the focus colour.

### Faster start

- The client ships as one bundled entry plus lazy chunks (about 40 files instead of about 600) and
  keeps V8's compile cache under `<SYPI_HOME>/cache/compile`, so a repeat launch skips recompiling
  the client and SyTUI.
- The client draws its screen and takes typing before the runtime has attached: the prompt typed
  and sent in that moment waits for the runtime and then goes to it, the status line shows the
  runtime as connecting until it is attached, and a failed attach ends the run with the reason as
  before. Settings, library, models, extensions and the other off-screen features load after the
  first frame, and React runs its production build.
- The runtime no longer probes the OS secret store (several `security` or `secret-tool` runs, once
  per credential store) at start; it probes once, on the first use of a secret.
- `pnpm run perf` and `scripts/perf/inproc.mjs` measure the built client in `dist` (they read a
  stale copy before).

### SSH

- Over SSH, an image file dragged onto the composer is fetched from the terminal's machine with
  the Kitty clipboard protocol (OSC 5522) and attached; a terminal that cannot send it leaves the
  path in the draft with the copy-it-over hint. The status line ranks the host segment right
  after the run state, so a narrow window still names the machine SyPi runs on.

### The new client is the only client

- `apps/sypi` is now SyPi's one interface, a web-like terminal client on the single `sytui`
  package: chat bubbles with rendered Markdown, a virtualised transcript with paged saved history,
  tool cards with diffs, HAR and web cards, inline images, phased todos, a goal card, a queue, a
  command palette (`@commands`, `@sessions`, `@settings`, `@profiles`, `@messages`), a
  full-screen settings page with theme, key map and status line editors, and lazygit and Neovim
  panes. The previous client (`apps/tui`) and the `--next` launch flag are removed; `sypi`,
  `bin/sypi` and `node scripts/start.mjs` start the new client.
- Customization is the product: every label, glyph, size, colour, threshold, timing, status
  segment and key is a setting in TOML layers (defaults, global `<home>/config/*.toml`, project
  `.sypi/*.toml`, profile, live) that hot-reload, and every surface is a slot a package can add
  to, replace, hide or move. Seven built-in themes (Synthryn Dark by default, Synthryn Paper,
  Midnight, Monochrome, Forest, Ember, Slate), user themes in `<home>/themes`, token overrides,
  ASCII and high-contrast modes, command renames, aliases and hiding, key rebinding.
- One home for everything: `~/.sypi` or `SYPI_HOME`, with an explicit one-time copy of the old
  XDG state (`--migrate-state`).
- Providers: 38 Chat Completions descriptors plus the Responses, Messages and Google families and
  gateways, API-key, subscription OAuth, device-code and browser sign-in, and subscriptions that
  pause when a usage window is used up and resume by themselves.
- Subagent tray and live child view with per-role fallback chains, notifications over the
  terminal, the operating system or ntfy, copy on select, environment detection (SSH, mosh,
  multiplexers), redaction in three places, approvals with session and lasting grants, and a
  grants page.
- Documentation is rewritten around this client: `README.md` and `docs/` (configuration, themes,
  keyboard, commands, composer, status line, slots, providers, agents, environment, extensions,
  security).

### Plugin views, MCP context and extension manager (sypi-next)

- Packages' forms, choices, tables and notices draw natively in slot `plugin.views` inside a frame the
  host owns (`pluginViews.*` wording): a control without a live handle is inert, each handle is good
  once, and equal labels stay distinct choices. A package's layouts are sidebar modules with a fold
  of their own that survives the package being turned off and on (`pluginViews.sidebar`,
  `defaultSide`, `defaultExpanded`). Package commands (such as `/plan <text>`) are slash commands.
- MCP servers get a Browse view: advertised resources and prompts are listed without reading
  anything, each read asks for an exact consent of its own and the output is stored (never sent to
  the model). Mapped prompts become slash commands whose result lands in the composer; an unknown
  slash message is held while mappings load or failed (`mcpContext.*`).
- The extension manager shows update progress with drain and cancel, removes a package with or
  without its data (namespaces disclosed, explicit confirmation), discloses live command collisions
  in the review, and edits plugin execution order and sidebar layout in the profile draft
  (`extensionOps.*`).

### Edit formats and HAR captures

- The edit tool takes the change in the format that suits the model: `whole` (the new file),
  `patch` (unified diff), `hashline` (line-anchored edits; reads show `NUMBER#HASH|text` and an
  edit whose anchor no longer matches is refused) or `replace` (SEARCH/REPLACE blocks). A stale or
  ambiguous change is refused with the reason. The built-in table picks a format by model family;
  `edits.profileFormats` and `edits.modelFormats` (settings, pushed in `client.runtime.policy.set`
  as `editFormats`) override it, the model entry first. Without a table entry a model gets `whole`.
- Dropping, pasting or `@`-mentioning a `.har` file attaches it as a capture, not as text. The new
  `har` tool lists entries (URL/method/status/type filters), reads one request and response (text
  bodies, base64 decoded, size-limited) and summarises timings; Authorization, cookies, token-named
  headers and secrets in URLs and bodies are masked. `sypi-next` draws a HAR card and an attach chip
  (`[har]` settings).

### Search, saved history and long sessions in the next client

- The palette takes scope words (`@commands`, `@sessions`, `@settings`, `@profiles`, `@messages`, all
  `palette.scope*` settings): a query starting with one searches that group alone. `@messages` finds
  the assistant's messages of the open session and scrolls the transcript to the chosen one; nothing
  is replayed. `palette.profiles`, `palette.messages` and `palette.messageExcerpt` switch and size it.
- The session library marks several sessions (`library.keyMark`, `library.keyMarkAll`) and pins,
  archives or names them together; each session is its own update, a refusal is reported with the
  counts and only the refused ones stay marked. It also browses a session's saved admissions
  (`keyAdmissions`, with a metadata preview on `keyPreview`), searches saved messages across sessions
  (`keySearch`) and filters by `profile:`, `state:` and `is:pinned` words, all read-only and spelled
  by `library.*` settings.
- Scrolling to the top of a long session loads older saved messages page by page
  (`history.pageSize`, `history.maxPages`, `history.trigger`); pages far from the reader are dropped
  and fetched again by cursor, and the reader keeps their place. `/older` loads a page on request.

### Tooling and the next client

- The repository uses pnpm (`packageManager` pin, `pnpm-workspace.yaml`, `pnpm-lock.yaml`);
  `package-lock.json` is gone. Setup, build, CI and the docs use `pnpm run ...`.
- `pnpm run setup` accepts a second SyTUI bundle: the single `sytui` package from source
  revision `36ffca6e5d8d772bdfca3be8cd1cd40efe255b9f`, cached under `.cache/sytui/<commit>/`.
- `apps/sypi` (`sypi-next`) is the new SyTUI client: Full shell with
  gem header, seven design-system themes (extendable, loadable from a directory, switchable
  at run time) and configuration for theme, density, gem and labels.
- Session commands in `sypi-next`: `/cd` (`/move`) moves the session to another directory after
  a confirmation (the runtime serves one directory, so it exits and a runtime for the new one
  attaches; refused while a run is active or another client is attached), `/compact [instructions]`
  compacts before the next message and shows a marker with the summary in the transcript,
  auto-compaction at a configurable context share, context use in the status line, and
  `/side <question>` (`/btw`) asks the selected model on a side thread that never enters the
  conversation. New runtime requests: `client.context.compact.request`, `client.side.ask`,
  `client.side.cancel`, `client.runtime.retire`; the context readback gains an optional
  `summary`. Settings live under `session.*`.
- Optional `plugins/browser` package: `browser.open`, `browser.read` (Markdown plus links),
  `browser.screenshot` (inline image), `browser.har` (`.sypi/har/*.har`, credential headers
  redacted) and `browser.close`, driving a locally installed Chromium-family browser over the
  DevTools protocol. The install review states the engine; nothing is ever downloaded and it
  refuses when none is installed. Every destination host (redirects and frames included) needs
  its own network-destination approval. Plugin processes now receive `SYPI_PLUGIN_WORKSPACE`.
  Browser tool results draw as Markdown or inline images in `sypi-next`.
- Images in `sypi-next`: image tool results (MCP image content, `data:image/...` addresses, a `read`
  of an image file) draw inline on a graphics terminal and as a placeholder card (name, size,
  open) elsewhere; a pasted or dropped path to an image, or an `@path` mention of one, attaches
  it with a thumbnail chip and sends it as an image part (all five provider families). A model
  that reports no vision refuses the prompt. A path that does not exist on the host reached over
  SSH says so and explains why. Settings live under `images.*`. The submit request gains an
  optional `images` payload list (PNG, JPEG, GIF, WebP as base64; all images of a prompt together
  stay under one control frame).

### Provider routes

- Anthropic subscription, ChatGPT (Codex) subscription and OpenRouter report usage and
  rate-limit windows (`5h`, `7d`, per-model weekly, monthly/credit cycle) with the provider's own
  reset times as a typed `ProviderLimits` record (`packages/protocol/src/provider-limits.ts`),
  read from response headers, 429 `retry-after`, and each provider's usage/key endpoint.
  `ProviderAccounts.onLimits` emits a `provider.limits` event on change; `blockedUntil` is the
  time the runtime can auto-resume. Route labels: offline-tested (synthetic fixtures); not
  live-verified.
- `ProviderAccounts.models(id)` lists models with capabilities (tools, vision, context, effort and
  thinking levels, prices where published); OpenRouter accounts get privacy, fallback and
  tool-parameter routing defaults, with `only` and `sort` optional, so no provider-options JSON
  is hand-written.
- Native-wire providers are accounts too, each described under `packages/runtime/src/providers/<id>/`
  and registered in `RESPONSES_PROVIDERS`, `MESSAGES_PROVIDERS` and `GOOGLE_PROVIDERS`:
  OpenAI API, xAI, Azure OpenAI, Meta and Sakana (Responses); Anthropic API, MiniMax, Z.AI Coding
  Plan, Vercel AI Gateway and Cloudflare AI Gateway (Messages); Gemini API and Vertex AI
  (GenerateContent). Hosts that only differ by address are rerouted by the account transport
  (`route` namespace in the account options, e.g. the Cloudflare account and gateway) so the one
  dialect and its validation serve them. Kilo, OpenCode Zen, OpenCode Go and a loopback LiteLLM
  proxy join the Chat Completions list; Meta and Sakana are routable now. The login catalogue
  (`providerCatalogue`) gains `auth: "cloud"` and `requires`. All routes are offline-tested
  (synthetic fixtures), not live-verified.
- Hosts with their own wire are accounts too, through a host transport
  (`providers/_shared/host-transport.ts`) the account transport hands the dialect's request to:
  Gemini CLI and Antigravity (Google Cloud Code Assist: project envelope, response unwrapping,
  project discovery and free-tier onboarding at sign-in), GitLab Duo (Claude and OpenAI models
  behind a cached direct-access token, Duo aliases mapped to upstream ids), Devin (Cascade:
  protobuf over Connect, JWT exchange) and Cursor (agent service over RunSSE and BidiAppend:
  blob store, request context, tools handed back to the runtime). Devin and Cursor are
  translated to the Chat Completions dialect (`_shared/chat-sse.ts`), so text, reasoning, tool
  calls and usage use the one validated path; the minimal protobuf and Connect codecs are in
  `_shared/protobuf.ts` and `_shared/connect.ts` (no new dependency).
- Browser sign-ins (`_shared/browser-login.ts`, `ProviderAuth.begin/finish/credential`): a
  loopback or pasted authorization code (Google with client secret and PKCE, GitLab, Devin), a
  poll for the grant (Cursor), and Z.AI's coding-plan grant, whose custom-scheme callback a
  terminal cannot register, so the person pastes the address the browser fails to open (or the
  bare code) and the sign-in mints the durable key. The catalogue gains `login: "browser-code"`
  and `"browser-poll"` and `auth: "login"` (no pasted key). Redaction covers the new token shapes.
- GitHub Copilot Enterprise (`route.domain` account setting: `copilot-api.<domain>`, device login
  against the instance with the Copilot CLI client) and the Alibaba plans' `enable_thinking`
  switch (`thinking.enabled` in the account's chat options).

### Run activity

- A core `todo` tool keeps a phased todo list per session (operations `init`, `start`, `done`,
  `drop`, `append`; states pending, in progress, done, dropped). Each accepted operation is
  journaled under `todos/` in the state directory, survives reload and emits `todo.updated`;
  an invalid operation is refused whole with a clear error.
- Built-in tools accept an optional `intent` sentence. The loop emits `run.intent` for every
  call, falling back to a verb and target ("Read note.txt") when the model gives none.
- Tool calls emit `tool.started` (start time and the command deadline), periodic `tool.elapsed`
  heartbeats and `tool.finished` with the final duration and outcome. The heartbeat interval
  is the `toolHeartbeatMs` runtime option (default 2000 ms, 0 disables).
- These events are additive replay-neutral frames; `packages/client` folds them into
  `session.activity`.

### Prompt input and tool details

- Saved tool entries in the runtime transcript carry `tool`, `input` (the call's JSON arguments)
  and, for commands, `exitCode`, read from the retained original (commands, edits and reads);
  a command's captured output replaces the "Tool result" placeholder. Entries also have an
  optional `durationMs` (set for the user's shell commands; saved results have no timing). The
  client snapshot (`RuntimeTranscriptEntry`), the `sypi-next` adapter and its tool cards use them.
- `client.session.shell` runs the user's own `!` line through the model's command path (grants,
  approval mode and consent decide; `/bin/sh -c`, empty environment) and streams its output into
  the transcript as a `running` tool entry (`tool: "shell"`) until it ends;
  `client.session.shell.stop` cancels it. `runtime.shell.updated` tells clients to re-read.
  Output reaches the model on the next prompt only when `addToContext` was set (the
  `composer.shellAddToContext` setting; a doubled prefix flips it for one command), once.
- `client.session.submit` accepts `payload.attachments`: `{ path, from?, to? }` references the
  runtime reads inside the workspace (regular UTF-8 files, not git-ignored, 64 KiB each, 256 KiB
  total) and attaches to the prompt; any refused reference refuses the whole prompt. The
  transcript shows only what was typed. Composer `@path`, `@path:10-20` and `@"a b.ts":3-9`
  mentions of listed files become these references. Skills (`$name`) are not attached per prompt:
  the runtime selects skills per profile.

### Launch

- `pnpm run start` runs the built TUI in the current directory with a private
  per-user state directory; options after `--` pass through.
- Relaunching after the TUI was killed (kill -9, SIGHUP on window close) attaches to the
  runtime that outlived it, including one still starting, instead of failing with
  "private runtime credentials already exist".
- Interactive clients no longer load the headless runtime and history migration
  modules before attaching; plugin contribution negotiation shares its protocol
  declaration without importing the runtime implementation.
- The `sypi` command starts through `dist/apps/tui/src/bin.js`, which starts the runtime
  while the client's modules load (about 0.5 s sooner to the first frame). The client
  parses the arguments first with the client's own parser (never for `import-history`,
  attach mode or rejected arguments), claims that runtime launch, and stops it if the client
  then rejects the command line (such as a conflicting shortcut).
- `pnpm run start` keeps all state in one private home, `~/.sypi/` (`SYPI_HOME` overrides),
  and offers an explicit, verified, non-destructive migration from the old XDG state directory
  (`--migrate-state`, `--dry-run` previews).

### Unit test reliability

- Synchronize language-server readiness and plugin fixture registration before
  consuming their results; test process exits against the actual logical deadline.
- Memory lifecycle tests await terminal events within the test's overall deadline
  rather than imposing a separate four-second host-scheduling deadline.

### SYPI-504: React presentation and the SyTUI kit

- Full and Minimal render every workspace destination as a React view on one
  application root, built from the `@sytui/react` kit
  (Chip, NavItem, SearchField, Steps, ActionBar, RadioCard, StatusLine).
- Core actions are owned by the React views that draw them; stale or foreign
  action ids are refused with the same effect probes as before. Command ids and
  key bindings are unchanged.
- Settings opens as a navigation shell (General, Appearance, Layout, Profiles,
  Models & accounts, Tools & MCP, Keybindings, Privacy) at 100 columns or wider,
  with theme cards, a temporary theme preview and Ctrl+S to save. Narrower
  terminals keep the stacked editor.
- Search doubles as the command palette (Ctrl+P, `@commands`, `@settings`); Full
  also draws a top-bar Search field, Settings, Session and Inspect.
- Full uses kit navigation, rounded pager controls and a status line; the Inspector
  shows the profile and run state, with identity ids available through details.
- Minimal draws a single status line (context, queue, Stop) without a toolbar.
- Removed unused helpers left by the migration: `isContributionIdentity`,
  `serializeFileToolResult`, `isCommandReviewFailure`, `reviewFailureReason`,
  `contextCapacityText`, `prependCheckpoint`, `CommandUserApprovalResponse` and
  `McpContextViewAction`.
- Documentation (`README.md`, `docs/actions.md`, `docs/keyboard.md`) describes the
  Settings shell, palette navigation, Minimal status line and kit components.
