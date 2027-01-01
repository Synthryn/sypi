# Commands and actions

Everything the client can do is an _action_ with an id, a title, optional keys and optional slash
names. The same action is reachable by key, by slash command (`/name` in the composer), by the
command palette (Ctrl+K) and by pointer; the settings page, the key map editor and
`actions.commands` all edit this one table.

Package commands (for example `/goal`, `/plan <text>`) and MCP prompts mapped to commands join the
table when their package is enabled and leave it when it is turned off. `/stats`, the pane actions
(`panes.*`, `pane.escape`) and `split.*` belong to the official `usage-insights` and `panes` packages. The
palette, the tour and the pane's own hint show the chord you set for them, like any other action.
After an upgrade from a build that had them built in, a one-time notice offers to review and install
them (`extensions.upgradeNoticeDone` remembers the answer); other places that open a file in Neovim
say to turn on the panes package while it is off.

## Slash commands

Familiar names work too: `/exit` and `/q` quit; `/reset` starts a new session (`/clear` empties the context of this one, below); `/?`
opens help; `/config` and `/preferences` open settings; `/continue` and `/sessions` open the session
library (`/resume`); `/m` picks the model; `/summarize` compacts; `/cost` shows usage; `/plugins` and `/marketplace` open the extension manager. Typing an
alias lists the command under that name with its other names beside it. The table is
`apps/sypi/src/actions/aliases.ts`; an alias never takes a name a command declares, and
`actions.commands` adds your own.

Type `/` at the start of a prompt for the command list. Typing narrows it (fuzzy by default,
`composer.completionMatch`), Tab or Enter completes, and an argument follows the name
(`/theme paper`); `/model`, `/theme`, `/cd`, `/effort` and `/mcp` list their real values after the
name (see [composer](composer.md#command-arguments)). `composer.slashPrefix` changes the character.

| Command                    | Action id                   | What it does                                                                                                                                       |
| -------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/model`                   | `model.pick`                | Choose the model (and its effort/thinking where it has them); the page also sets the service tier of providers that have one and lists the presets |
| `/login`                   | `provider.login`            | Sign in to a provider: OAuth, device code or API key                                                                                               |
| `/profile`                 | `profile.pick`              | Choose the profile; the profile editor opens from here                                                                                             |
| `/new`                     | `session.new`               | Start a new session (Ctrl+N)                                                                                                                       |
| `/clear`                   | `session.clear`             | Empty the context of this session: the title, settings, files and earlier messages stay; later requests start fresh                                |
| `/rename [name]`           | `session.rename`            | Rename this session; without a name it is titled again from the conversation                                                                       |
| `/context`                 | `context.open`              | The blocks of the next request with estimated token sizes; drop a whole turn from future requests                                                  |
| `/resume`                  | `session.switch`            | Session library: find, resume, pin, archive, rename, delete (Ctrl+O)                                                                               |
| `/fork`, `/fork pick`      | `session.fork`              | Copy the conversation up to the last finished reply (or a picked message) into a new session and switch to it                                      |
| `/fork-from`               | `session.fork.pick`         | Pick the message to fork from                                                                                                                      |
| `/tree`                    | `session.tree`              | The session family of the current session as a tree; Enter opens one                                                                               |
| `/fork-summary`            | `session.fork.summary`      | Summarize the conversation the last fork from an earlier message left behind, and send it to this session                                          |
| `/settings`                | `settings.open`             | The settings page (Ctrl+,)                                                                                                                         |
| `/cd <dir>`, `/move <dir>` | `workspace.cd`              | Move the session to another working directory                                                                                                      |
| `/add-dir <path>`          | `session.dirs.add`          | Add a directory to this session's workspace (multi-repo work; see [added directories](directories.md))                                             |
| `/dirs`                    | `session.dirs`              | List the session's directories and remove added ones                                                                                               |
| `/projects`, `/p`, `/open` | `projects.open`             | Projects switcher: recent folders, pin, search, open here or in a new tab (Alt+P)                                                                  |
| `/side <q>`, `/btw <q>`    | `session.side`              | Ask a side question without disturbing the conversation                                                                                            |
| `/compact`                 | `session.compact`           | Compact the conversation context                                                                                                                   |
| `/help`                    | `help.open`                 | Help                                                                                                                                               |
| `/stop`                    | `run.stop`                  | Stop the current task (Esc)                                                                                                                        |
| `/theme <id>`              | `theme.set`                 | Switch theme                                                                                                                                       |
| `/theme studio`, `/studio` | `theme.studio`              | The theme studio: edit design tokens with a live preview and save a user theme                                                                     |
| `/usage`                   | `usage.open`                | Token, cost and context-window use of the session, and the estimated token cost of each tool definition                                            |
| `/receipts`                | `usage.receipts.open`       | Saved requests and their receipts                                                                                                                  |
| `/stats`                   | `page.usage-insights.stats` | Tokens, cost, models, tools and activity by day (a page with a chart and tables); added by the `usage-insights` package                            |
| `/instructions`            | `instructions.preview`      | Preview the instructions of the next request                                                                                                       |
| `/reload`, `/refresh`      | `reload.run`                | Reads rule files, skills, saved prompts, commands and plugins again; offered only while `reload.auto` is off ([configuration](configuration.md))   |
| `/prompts`                 | `prompts.open`              | Saved prompts: search, preview, new, edit, duplicate, delete; each prompt is also a `/name` command ([prompts](prompts.md))                        |
| `/older`                   | `transcript.older`          | Load older saved messages                                                                                                                          |
| `/outline`                 | `outline.open`              | Search the turns of the conversation and jump to one                                                                                               |
| `/files [filter]`          | `explorer.open`             | The workspace file tree with git markers: attach `@path`, open in the editor, reveal in review (`explorer.*`)                                      |
| `/timeline`                | `session.timeline`          | Timeline of the session: turns, tool calls with durations, approvals, edits and failures; scrub, filter, jump (`replay.*`)                         |
| `/find`                    | `find.open`                 | Find in the conversation: highlights every match, Enter steps, Esc closes (`find.*` settings, Ctrl+F)                                              |
| `/continue-queue`          | `queue.continue`            | Resume the paused queue of this session                                                                                                            |
| `/reconnect`               | `app.reconnect`             | Try now to reach a lost runtime again, also after SyPi gave up (Alt+Shift+R)                                                                       |
| `/quit-settings`           | `quit.settings`             | What quitting does with work still running                                                                                                         |
| `/resume-waiting`          | `subscription.resume`       | Resume a paused subscription now                                                                                                                   |
| `/stop-waiting`            | `subscription.cancel`       | Cancel the requests waiting on a paused subscription                                                                                               |
| `/onboarding`              | `onboarding.run`            | Run the first-run flow again                                                                                                                       |
| `/goal ...`                | `goal.run`                  | Set, resume, stop or show the session goal (needs the goal package)                                                                                |

`/clear` asks first when the session has messages (`contextView.confirmClear`) and is refused while
a run is active. Nothing is deleted: the conversation stays stored and visible, and the next request
is built without the cleared turns and without any compaction summary of them (the session
records a single "cleared through" point). `/rename name` and a bare `/rename` post a short note in the
transcript saying what happened.

`/context` (`contextView.*` settings) opens a sheet that lists the system instructions and each
block of the conversation that would be sent, with its size. Sizes are estimates (about three
bytes per token); the provider counts exactly. **Drop** on a finished turn leaves that whole
turn out of later requests after a confirm; a compaction summary is its own block and can be
dropped the same way (the turns it replaced stay out) (`contextView.confirmDrop`); it is shown as dropped, and
the original stays on disk. Dropping is refused while a run is active. The texts are the
`contextView` words in settings.

The same sheet has an **Old tool results** part that leaves old tool results out of the model's
requests (the saved conversation and the stored originals are untouched). **Preview keep last N**
(`contextView.pruneKeepLast`, default 20) reports what would be dropped, what would be skipped and
why (too small to save anything, original no longer stored, not part of the last request), the
bytes before and after and the estimated tokens saved, and changes nothing. **Apply** then drops
exactly the results the preview listed, even if the context changed in between. Each previewed result shows its operation and the last characters of its effect id, and has a **Select** button; **Preview selected** previews
only the ticked ones, and Apply drops them. **Restore all** sends every left-out result again.
Nothing is pruned while a run is active or before the session has made a request. The sheet
refreshes when the runtime reports a context change. To prune before every request, turn on
`autoPrune` and `autoPruneKeepLast` in the profile's context settings; the sheet says so.

### Deleting and pinning in the session library

The library (`/resume`) has visible **Pin / Unpin**, **Delete** and **Delete all** buttons. Ctrl+X
deletes the selected session (or every marked one) and Alt+X deletes all listed sessions; both ask
first (`library.confirmDelete`; delete all always asks). Pinned sessions and the open session are
never deleted by delete all, and the open session is refused by delete. Deleting removes the
session's own messages, metadata and helper-agent records, and erases its approvals, helper
conversations and `!` history. Permissions that are still active stay, stored originals (such as
saved tool results) stay until they expire, and usage receipts stay. A session with queued,
running or paused work, an action without a result, an unfinished turn or a running helper agent
is refused with the reason.
`library.allowDelete` turns the buttons and keys off; the keys are `library.keyDelete` and
`library.keyDeleteAll`.

`/cd` asks before moving according to `session.cdConfirm` (`always`, `dirty` or `never`). `/compact`
also runs by itself before a message according to the profile's `compaction` setting and its
thresholds (see the [Context keys](configuration.md#context-keys) table). See
[agents and work](agent-work.md) for `/goal` and the queue.

## Actions without a slash command

These have no slash name. Most appear in the palette (Ctrl+K, then type the title) and can be
bound to a key; a few only make sense inside the surface that owns them (`session.resume`,
`transcript.reveal`, `agents.close`, `agents.stop`, `panes.next`, `panes.close`) and are not
palette entries:

| Action id                                                                                               | Title                                                                             |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `palette.open`                                                                                          | Command palette                                                                   |
| `memory.open`                                                                                           | Memory                                                                            |
| `grants.open`                                                                                           | Permissions                                                                       |
| `extensions.open`                                                                                       | Extensions                                                                        |
| `mcp.open`                                                                                              | MCP servers                                                                       |
| `skills.open`                                                                                           | Skills                                                                            |
| `destinations.open`                                                                                     | Network destinations                                                              |
| `plugin-credentials.open`                                                                               | Plugin tokens                                                                     |
| `jobs.open`, `jobs.close`, `jobs.cancel`                                                                | Open a background job (`/jobs`), close its viewer, cancel it (`/canceljob`)       |
| `originals.open`                                                                                        | Original output                                                                   |
| `theme.next`                                                                                            | Next theme (Ctrl+T)                                                               |
| `app.quit`                                                                                              | Quit (Ctrl+Q)                                                                     |
| `session.resume`                                                                                        | Continue the session named by its argument (the palette's session entries run it) |
| `transcript.reveal`                                                                                     | Show the message named by its argument (the palette's message entries run it)     |
| `tool.expandLast`                                                                                       | Expand last tool card                                                             |
| `todos.toggle`, `todos.togglePhase`                                                                     | Collapse or expand the todo list, the current phase                               |
| `sidebar.left.toggle`, `sidebar.right.toggle`                                                           | Toggle the sidebars                                                               |
| `focus.next`, `focus.previous`                                                                          | Focus next, previous region                                                       |
| `panes.lazygit.open`, `panes.nvim.open`, `panes.fullscreen`, `panes.next`, `panes.close`, `pane.escape` | Pane actions                                                                      |
| `agents.open`, `agents.close`, `agents.stop`                                                            | Open, close, stop a subagent view                                                 |
| `approval.allowOnce`, `approval.allowSession`, `approval.allowAlways`, `approval.deny`                  | Answer an approval                                                                |
| `run.stopContinue`                                                                                      | Stop and continue the queue                                                       |
| `transcript.jumpTail`                                                                                   | Jump to live tail                                                                 |
| `transcript.previousTurn`, `transcript.nextTurn`                                                        | Scroll to the previous or next request (Ctrl+PageUp / Ctrl+PageDown)              |

The palette searches commands, sessions, settings, profiles and messages. Start the query with a
scope word to search one group (`@commands`, `@sessions`, `@settings`, `@profiles`,
`@messages`; the words are `palette.scope*` settings). `@messages` finds assistant messages of the
open session and scrolls the transcript to the one you pick.

## Renaming, aliasing and hiding

`actions.commands` edits how an action is presented. Each entry is keyed by the action id:

```toml
[actions.commands."session.new"]
rename = "fresh" # canonical name becomes /fresh; /new stays as an alias

[actions.commands."workspace.cd"]
aliases = ["go", "dir"] # extra names

[actions.commands."help.open"]
hidden = true # out of the list and the palette; still works when typed

[actions.commands."session.compact"]
title = "Shrink context" # its name in the palette, shortcut sheet, keymap and hints
priority = 5 # ordering, and wins a name conflict
```

Fields: `title`, `rename`, `aliases`, `hidden`, `priority`. A wrong type is reported with the
setting and skipped. Names are lower-case; a leading `/` is ignored. Two actions claiming one name
are settled like keys (see [keyboard](keyboard.md#conflicts)); the loser does not get the name.
Key rebinding is `actions.keymap`.

Where a surface draws a command's name (the completion list shows `/<canonical name>`), the
renamed name is what shows. This is the one place to rename a command: the palette, the shortcut
sheet, the keymap panel and tour hints all show your `title`, and none of them list a `hidden` one.
