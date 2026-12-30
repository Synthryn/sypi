# Terminal and environment

## Environment detection

SyTUI inspects the terminal and the process environment once and the client reads it: whether the
session runs over SSH or mosh, which multiplexer (tmux, zellij, herdr...) holds it, and which route
graphics can take (direct, over SSH, over mosh, through a multiplexer). The result is used in three
places:

- the **host** status segment lists the facts: `ssh <host>`, `mosh`, then the multiplexer, joined
  with `statusline.hostJoin`. `environment.sshLabel` (`ssh {host}`) rewords the SSH part, and the
  segment is empty on a plain local terminal;
- notifications choose a channel that can reach you (below);
- images and the header gem are drawn as pictures only where the terminal can show them, and fall
  back to cells and placeholder cards elsewhere.

`appearance.ascii` and `appearance.highContrast` (see [themes](themes.md#accessibility-modes)) are
the manual overrides for terminals and fonts without symbols or with poor contrast.

## Keys the terminal keeps

Some terminals bind a chord before SyPi sees it. Ghostty and Rex open their own command palettes
on Cmd+Shift+P, and Rex keeps Ctrl+P, so SyPi's palette is Ctrl+K. The full list of chords SyPi
leaves to the terminal is in [keyboard](keyboard.md#keys-the-terminal-keeps). Any SyPi key can be
rebound in Settings -> Keys.

## Notifications

SyPi tells you when something needs you even if the terminal is in the background. Events
(`notifications.onRunFinished`, `onApproval`, `onQuestion`, `onSubscription`, `onError`, `onPaneFinished` for a lazygit or Neovim pane program that exits on its own, `onPlanReady` (off by default) for a plan waiting for your approval; the master switch is
`notifications.enabled`) go out through any of three channels:

| Channel (setting)                | How                                                                                                                                                                                                                                                               |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| terminal (`channelTerminal`, on) | OSC 9, 99 or 777, whichever the terminal reads; works over SSH and tmux                                                                                                                                                                                           |
| native (`channelNative`, on)     | The operating system (`osascript`, `notify-send`); used only when running locally                                                                                                                                                                                 |
| ntfy (`channelNtfy`, off)        | A push message to the topic in `notifications.ntfyUrl`; the access token is read from the environment variable named by `notifications.ntfyTokenEnv` (`SYPI_NTFY_TOKEN`) and never stored in settings; `ntfyPriority` is `min`, `low`, `default`, `high` or `max` |

Runs shorter than `notifications.minRunSeconds` (10) do not notify when they finish. With
`notifications.quietEnabled` on, every notification is held between `quietFrom` (`22:00`) and
`quietTo` (`07:00`, local time; an end earlier than the start means overnight). The title and body
of each event are templates (`notifications.textRunFinishedTitle`, `textRunFinishedBody`, ...).

## Terminal multiplexers

Inside tmux, zellij, herdr, cmux or rex (and with its command installed) SyPi uses the multiplexer's
own panes instead of drawing everything itself. Each part is a setting with `auto` (use the
multiplexer when SyPi runs inside one and its command is installed, else the built-in way), `on`
(never fall back, and say why it cannot) and `off`:

| Setting                | What it does                                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `multiplexers.panes`   | lazygit and Neovim (`panes.*`) and `/shell-pane` open as a native split or tab                                                                                     |
| `multiplexers.jobs`    | `/jobs` shows a background job's live output (`tail -f` on a private mirror file) in a native pane                                                                 |
| `multiplexers.agents`  | the child agent view opens its live transcript in a native pane                                                                                                    |
| `multiplexers.titles`  | this pane (or tab, `titleTarget`) is named `titleFormat` with the session title and `statusRunning`, `statusWaiting` or `statusIdle`; the old name returns on exit |
| `multiplexers.notices` | notices also appear on tmux's message line, herdr's notification or cmux's notification (zellij and rex have none)                                                 |

Outside a multiplexer that takes the title, `multiplexers.terminalTitle` (off) names the terminal
window or tab the same way and gives the old name back on exit, in terminals that keep one.
`multiplexers.titleSpinner` (off) puts a spinner in front of it while the agent works; with
`progress.reduceMotion` it stays still.

`/workspace-layout` opens the editor (`layoutEditor`) and git (`layoutGit`) beside the agent. Also:
`placement` (`split` or `tab`), `direction`, `splitPercent`, `focusNew`, `shellCommand`.

| Multiplexer | Split                     | Tab                       | Title                               | Notice              |
| ----------- | ------------------------- | ------------------------- | ----------------------------------- | ------------------- |
| tmux        | `split-window`            | `new-window`              | `select-pane -T` / `rename-window`  | `display-message`   |
| zellij      | `action new-pane`         | `action new-tab`          | `action rename-pane` / `rename-tab` | none                |
| herdr       | `pane split` + `pane run` | `tab create` + `pane run` | `pane rename` / `tab rename`        | `notification show` |
| cmux        | `new-split`               | `new-surface`             | `rename-tab`                        | `notify`            |
| rex         | `split`                   | `run`                     | `block rename` / `window rename`    | none                |

The copy buttons and `/copy` use the system's own tool when SyPi runs on the machine you sit at
(`pbcopy`, `clip.exe`, `wl-copy` or `xclip`). Over SSH, inside a multiplexer, or without such a tool
they ask the terminal with OSC 52, wrapped for tmux and unchanged through zellij. Most terminals do
not answer, so the toast then says the text was sent, not copied; `toasts.copySent` sets the words.

## Panes

A pane runs a program on a terminal surface beside the conversation, in the session's workspace.

| Key         | Action                                                                                                                             |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Alt+G       | `panes.lazygit.open`: lazygit                                                                                                      |
| Alt+V       | `panes.nvim.open`: Neovim on the latest file the agent read, edited or wrote (the **open** button on an edit card passes its file) |
| Alt+Shift+F | `panes.fullscreen`: the pane covers the conversation, or goes back                                                                 |
| Ctrl+\      | `pane.escape`: give the keyboard back to the composer                                                                              |

Opening the same pane again focuses it. Closing a pane, switching session, `/cd` or quitting ends
the program's whole process group. A missing executable shows `panes.unavailable` with an install
hint (`panes.lazygitInstallHint`, `panes.nvimInstallHint`); a program that ended shows
`panes.exited` with its exit code.

Settings: `panes.placement` (`right` or `bottom`), `rightColumns` (90), `bottomRows` (20),
`minMainColumns` (40) and `minMainRows` (14) (the pane gives way to keep the conversation that
size), `fullscreen` (open full screen), the commands, arguments and working directories
(`lazygitCommand`, `lazygitArgs`, `lazygitCwd`, `nvimCommand`, `nvimArgs`, `nvimCwd`), titles and
button labels. A pane is a slot (`pane.<id>`), so a package can add another.

## Images over SSH

SyPi runs where the runtime runs, so on an SSH session paths mean paths on the remote machine. When
you drag a file from your own computer into the terminal, SyPi asks the terminal for the file's
bytes and attaches them. If the terminal cannot send them, the path does not exist on the remote
machine: SyPi says so (`images.remoteMissing`, with `{path}` and `{host}`) and does not attach it.
Then attach an image that is on the remote machine, or copy the file there first.
With `images.autoResize` on, image files are read up to 25 MB; images sent by the terminal up to
8 MiB.

Inline drawing needs a graphics route through the connection. Where there is none, or for formats
the terminal route cannot draw (only PNG and JPEG are; `images.whyFormat`), the tool card shows a
placeholder with the reason (`images.undrawable`) and an **open** button. Size of a drawn image is
bounded by `images.maxColumns` (48) and `images.maxRows` (16); `images.cellRatio` (2) says how
many times taller than wide a cell is. `images.enabled` off always shows the placeholder.
`images.maxInline` (0, no cap) limits how many pictures of one tool result are drawn; the rest show
the placeholder.

## Text drawn as pixels

Where SyPi draws text as pixels, the terminal's own selection, search and copy cannot read it.
Set `SYTUI_TEXT=terminal` to draw real terminal text instead.

## Copy on select

`environment.copyOnSelect` is `auto`, `on` or `off`. When a mouse selection ends it is copied to
the clipboard with OSC 52, wrapped for tmux and SSH where needed. `auto` leaves the copy to hosts
that do it themselves (tmux, rex, herdr). Changing it remounts the client. Each hunk of an edit
carries a copy button (`copy.hunk`; empty leaves them out), and search results can copy
(`search.copyLabel`).

## Terminal options

These are read once when the client starts, so a change remounts it (the conversation, drafts and
queue carry over):

- `environment.mouse`: `auto`, `capture` (the app takes clicks, wheel and selection) or
  `passthrough` (the terminal keeps the mouse for its own selection).
- `environment.hyperlinks`: `auto`, `on` or `off`; links in replies become clickable OSC 8
  hyperlinks. With them off, `chat.showLinkUrl = "auto"` writes each link's address after it.
- `environment.textSizing` (off): `#` headings in replies draw at twice the size with Kitty's text
  sizing (OSC 66) while `chat.headingStyle` is `sized`. Kitty only, outside tmux and Mosh.
- `environment.frameBudgetMs` (16, 4 to 100): target milliseconds per frame; raise it to repaint less.
- `environment.renderer` (`auto`, `kitty`, `cell`), `environment.colorDepth` (`auto` or a cap from
  `monochrome` to `truecolor`; `NO_COLOR` always wins), `environment.locale` (empty follows the
  terminal), `environment.notificationSequence` (`auto` or `off`) and `environment.copyHosts`
  (the multiplexers that copy a selection themselves).

Each fenced code block in a reply has a header row with its language (`copy.showLanguage`) and,
while the pointer is over the block or it has focus, a toolbar (`copy.toolbar`: `hover`, `focus`,
`always` or `off`; `copy.toolbarItems` picks and orders the buttons, `copy.toolbarAlign` the side,
`copy.toolbarReserveRow` keeps the row free while hidden). Copy copies exactly the block. Run
appears on shell blocks (`copy.shellLanguages`): `copy.runMode` `insert` puts the command behind
the shell prefix in an empty prompt, `run` starts it at once as your own shell command, under the
same approvals as any command. Apply appears on a block that names its file (fence info such as
`path=src/a.ts` or `ts:src/a.ts`, or a line just above such as ``Update `src/a.ts`:``) and puts an
instruction (`copy.applyPrompt`) in the prompt for you to send; the assistant's edit then goes
through the normal approval. Save and Open use the context menu's save sheet and editor pane. Each
button label is a setting (`copy.code`, `copy.codeRun`, `copy.codeApply`, `copy.codeSave`,
`copy.codeOpen`; empty leaves the button out).

## Long sessions

The transcript is a virtualised feed: only the rows near the viewport are drawn, so a long
conversation costs what the screen shows. Older saved messages load as you scroll up in pages of
`history.pageSize` (8, the most the runtime allows); at most `history.maxPages` (4) pages stay in
memory, further ones are dropped and reloaded when you return, and a gap line (`history.gap`) marks
where. A page loads when you are `history.trigger` messages (1) from the edge. `/older` loads one
on demand; End (in the feed) or `transcript.jumpTail` (Ctrl+End, from anywhere) returns to the live end, and scrolling away from it stops
the feed following new output. The session library (`/sessions`) opens stored sessions and searches
the saved messages of all of them. Frame-time budgets for these paths run with
`pnpm --filter sypi-app run test:perf`.

Each message header can show when it was sent (`turns.timestamps`: clock, relative or off), the model
that answered, how long the reply took (counting live while it streams) and the tokens its receipt
reports (`turns.*`). Only messages the client saw happen get a time; saved history has none. `/outline`
(`outline.*`) searches the turns (first line of each request, tool count) and scrolls to one, the same
list can sit in the right sidebar (`outline.sidebar`), and Ctrl+PageUp / Ctrl+PageDown step between
turns. `/files [filter]` (`explorer.*`) opens the workspace file tree in a sheet (a full-width bottom sheet on a phone) and, with
`explorer.sidebar`, in the left sidebar: folders are read when opened, git markers (`M A ? D R U`) and a `◆` on files the agent
edited this session mark the rows, typing filters across every folder (git's own list inside a repository), and a selected file
can be attached to the message as `@path`, opened in the editor pane, shown on the review page or copied. It reads again
when a run starts or ends and when the agent's edits change, only while it is on screen; there is no timer. A long list draws only the rows around the cursor (a line above and below says how many more there are), one file list is kept while you type, a cut walk says so, and a slow `git status` leaves the markers out but keeps the ignore rules. `/timeline` (`replay.*`) opens a read-only page over the open session (or `/timeline <session id>` for
another session the client holds, such as one the library opened): every message, tool call with its measured
duration, approval, file change and failure as a scrubbable list with a strip over it, the selected step's detail
beside the list (the tool card's own body, the diff of an edit), per-kind filters, statistics (time per tool kind,
files touched) and Enter to close and scroll the conversation to the step. Which kinds start shown, the layout
(`auto`, `side`, `stacked`), the strip and bar glyphs, colours and every key are settings; only the rows on screen
are drawn, so a 10,000-step session steps as fast as a short one. The activity line's spinner has styles (`intent.spinnerStyle`: dots, line, pulse, gem); the
streaming reply shimmers or pulses (`progress.livePulse`); `progress.reduceMotion` holds all of it
still. Animations run only while something is running: an idle screen has no timer.

`transcript.smoothStreaming` (off by default) reveals a streaming reply at an even pace (about 90 characters
a second, faster when it falls behind, never more than about a second late) instead of in the bursts it
arrives in. Only the drawing is paced: the saved and copied text is complete as received, and the reply shows
in full the moment the run ends. Reduce motion, and a motion length (`ui.motionScale`) of 0, turn it off.

## Small containers

On one core or a small CPU quota, `UV_THREADPOOL_SIZE=1` and the Node flags `--v8-pool-size=1` and
`--single-threaded-gc` can lower the slowest key-press times. SyPi does not set them: on one core
they make the start slower, one slow file or name lookup then holds up all others, and collecting a
large heap takes longer. Measure before keeping them.

## Agent command environment

Commands the agent runs get SyPi's own `PATH`, without relative entries and directories inside the workspace, so a repository cannot choose which program a name runs (listing `PATH` in `runtime.commandEnvPass` passes it unchanged). The approval names the program alone when that `PATH` leads to it, and shows the full path of one that `PATH` does not find or that lies in the workspace.

Commands the agent runs start with a no-prompt environment so none can stop and wait for a person: `PAGER`, `GIT_PAGER` and similar set to `cat`, editors that fail with a message, `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never`, ssh in batch mode, `DEBIAN_FRONTEND=noninteractive`, `NO_COLOR=1` and `TERM=dumb`. `CI` is not set, because tools change what they run under it. Turn this off with `runtime.commandNonInteractive`; a single call can set `nonInteractive` to `false` (or `true`) to override the setting. A variable you pass through with `runtime.commandEnvPass` always wins over these defaults.

With `runtime.commandDirenv` on (it is off by default), the nearest `.envrc` at or above a command's directory is loaded through `direnv export json` before the agent's command runs. SyPi never evaluates the file itself, so direnv's own trust applies: a file you have not approved with `direnv allow` is reported once and not loaded. You are asked once per `.envrc` in each session before it is first loaded; declining keeps it unloaded for that session only, and approving in one session does not load it in another. Nothing is cached: direnv runs for each command, so a later `direnv deny` or a change to a file the `.envrc` sources applies at once. Every value the `.envrc` adds or changes is masked (values of credential-named variables such as `*KEY*`, `*TOKEN*`, `*SECRET*`, `*PASSWORD*` always; any other value of eight or more characters unless it is a list of directories like `PATH`) in command output, events and stored history. Variables you set yourself and the grant's own environment are never overwritten by the `.envrc`. Only the agent's commands load it, not commands you run yourself.

## Terminal progress and status

`environment.busyIndicator` (off by default) sends OSC 9;4 progress while a turn runs, shows it paused while an approval or question waits, and clears it when the turn ends. It is sent only to terminals known to draw it: Ghostty, iTerm2, Rex, Windows Terminal, WezTerm builds after 20240203, and tmux, which passes it on when the outer terminal supports it. Kitty is left out because versions before 0.38 show every update as a popup. `environment.programStatus` (`auto` by default: on in a terminal that reads it: detected from `REX_BLOCK` or `OSC7577_TOKEN`, or, where the installed SyTUI can ask, a terminal that answers the OSC 7501 query; `on` and `off` force it) reports `working`, `blocked` (an approval or question is waiting), `error`, `done` and `idle` with OSC 7501, with `msg=` (what it is doing or waiting on), `model=` and `tokens=`, and one record per live child agent carrying `id=` and `title=`. `msg=` and `title=` are base64 of the text without control characters; other values are percent-encoded for `%`, `:`, `=`, `;` and control bytes. Both write to the terminal device, also inside tmux, without the passthrough wrapper.

When the terminal gives the process an `OSC7577_TOKEN`, the client takes it out of its environment at start, so the runtime, git and the agent's commands never see it (only `/restart` hands it to the new client). Once the open session has a message of yours (not for a private session) the client sends a signed OSC 7577 resume record (revision 0.6): `pid`, `time`, the command `sypi --resume=<id>` as `argv`, the working folder as `cwd` (both base64) and `mac`, the SHA-256 of the record and the token. The token itself is never written to the terminal. A signed `clear=1` record is sent when you quit; if the client crashes the record stays, so the terminal can offer to bring the session back. A working folder that holds control characters, or a record over 2,048 bytes, sends the clear instead.
