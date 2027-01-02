# Changelog

All notable changes to SyPi are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/),
and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Security

- Approvals, tool rows, review and MCP questions write out hidden characters as ⟨U+...⟩ and count
  long runs of spaces. Invisible characters in tool output, files and pasted text are marked, and the
  model is told about them.
- A masked value shows its length, a value that runs a command is not masked, and a request with a
  masked or cut part must be opened with "Show all" before it can be allowed.
- An approval's card wraps long lines, draws every row it was sent and says what of a change it
  cannot show. A request can be allowed only once its details are there and every row of it was on
  screen, and again from the start when they change or the card shows them another way (change by
  change, as a whole): a jump to the end does not count for the rows it skips. The card then says how
  many rows were not shown yet and which key leads to them. A press on that line, or on Allow while rows
  are left, goes to the first of them and allows nothing. Screen-reader mode offers Allow after the last
  part. What `approvals.showDiff` or `approvals.showArguments` leaves off has to be opened first. This
  does not cover `approvals.enabled` switched off, and linear mode only advises to hear the rest first.
- The same holds for a package's permission, a settings change and any question of a package, an MCP
  server or SyPi itself: while part of it was not shown, the button says "Show rest" and shows it.
- SyPi shows the whole request before it can be allowed, also in everything you open yourself:
  installing or updating a plugin or bundle, plugin permissions, catalog sources, MCP servers, provider
  agents, model hosts, plans, memory reflections, unattended permissions, interrupted work, rule files,
  project prompts and profile imports. Reviews now list every file, server variable and command, an
  update marks new permissions, and a value that looks secret is masked and said to be.
- Questions name every folder and the whole path of a secret file; a very long one comes in parts.
- `/plan approve` brings up the plan instead of approving it, `/apply-leftovers` lists every changed
  file and asks first, and `u` in `/instructions` shows what the rule files say before turning them on.
- A project's settings file can no longer reword these questions.
- Heartbeat checklists, SSH hosts, remembered facts and skills from a registry show everything you
  approve first and refuse when it changed meanwhile.
- A long question of an MCP server is no longer cut: it comes in parts, refusing any part refuses all of
  it, and a form of more than 16,384 characters is refused. Its defaults and options write out hidden
  characters.
- Approvals offered in a messaging channel show the whole command; a file change, or a command that is
  too long, cut or holds a masked secret, is answered in SyPi only, and the channel says so.
- Plugins: a button may carry `approves: true`; it takes the press once all of its view was shown.
- Plugins other than the official ones run in an operating-system sandbox on macOS and Linux
  (`plugins.sandbox`, now on). One that does not declare network, files or programs gets none, and
  such a plugin does not start where the sandbox cannot.
- The cloud plugin also hides environment variables in the build specification of a CodeBuild build, in
  the settings of EMR and Dataproc clusters and in the app settings of Azure web and function apps.
- More files have every value masked: `redaction.secretFiles` now also covers `.netrc`, `_netrc`,
  `.npmrc`, `.pypirc`, `.docker/config.json` and `.kube/config`.
- The guided Git host and work tracker setups no longer allow private or loopback addresses for a host
  name that only starts like one, such as `10.example.com`. Destinations saved before are unchanged.
- **Enable…** in the plugin list opens the plugin's details instead of turning it on unreviewed.
- Holding a function key bound to Allow no longer answers a request: like the other answer keys it has
  to rest first.

### Added

- Inline mode (`ui.mode` set to `inline`, or `/ui`): SyPi runs under the shell prompt and finished
  conversation goes into the terminal's scrollback. It is early: find, outline, sidebars and split
  view are off in it.
- `sypi --screen-reader`: a conversation in plain lines, with approvals and questions as numbered
  choices.
- `sypi --linear` (`appearance.linear`): the app itself for a screen reader, with the same keys and
  commands.
- `/scrollback` writes the conversation to the terminal's normal screen, and `/open-in-editor` opens it
  in your editor.
- The theme Terminal is made from your terminal's own colours, and `theme.auto` follows the terminal
  when it turns light or dark.
- The message box's menu has "Select all".
- `/export` writes the open session to one HTML page with secrets masked.
- `sypi --connect <dir>` attaches to a runtime that is already running and never starts or replaces
  one.
- A window that loses its runtime, for example while the laptop slept or the line of `--connect` broke,
  comes back to its session by itself. It tries for about ten minutes, and the status line says when the
  next try is. F8 or `/reconnect` tries now. What you typed stays, and "restart SyPi" appears only
  when it has given up. Where trying again is no use, it says why at once.
- A key sequence waits `keys.chordTimeoutMs` for its next key.
- Rules files in a subfolder are used once files there are.
- The first run's permissions step has a switch for the question about folders SyPi has not opened
  before (`workspace.requireTrust`). It stays off until you choose it.

### Changed

- The message box is much lower: attachment icon, text and button stand on one line, and it grows with
  the text. Where a narrow window leaves the text too little room, a longer text takes the whole width
  and the icon and the button move below it.
- One button instead of Stop and Queue: while a reply runs it is Stop as long as nothing is typed,
  and Send once there is a draft or an image; that message waits for the reply as before. Esc stops
  the reply with a draft too. An image can be sent without text by the button, not only by Enter.
- The message box is quieter: the newline hint beside Send is gone (`ui.hintText` set to
  `{newline} newline` brings it back, now above the text), and the context use with its bar moved to the status line, next
  to the model. The attachment icon is drawn as large as the icons in the header.
- The terminal window or tab is named after the session (`multiplexers.terminalTitle`, now on).
- The header no longer shows a gear button; `header.showGear` brings it back.
- Code blocks are filled with the card colour; `chat.codeBackground` set to `sunk` is the old look.
- One event raises one notification: the system and multiplexer messages stay quiet when the
  terminal raised one, unless `notifications.nativeAlways` is on, and the terminal raises none while
  it has the focus, unless `notifications.whileFocused` is on.
- A skill folder ticked in `skills.sources` reaches the model with the next message, without a
  restart.
- Built-in diagrams draw accented, Greek and Cyrillic labels, and a long left-to-right flow wraps into
  rows instead of being refused as too large.
- Workspace search can be limited to one folder, and a search cut short by its file or byte limit
  says where to continue from. Folders and skipped files no longer count against the file limit,
  and a binary file is left after its first 8 KiB.
- A long session answers faster: the runtime no longer reads every earlier reply again, several
  times, on each turn.

### Fixed

- The mouse also selects and copies your requests, coloured command output and tool results in the
  conversation. What a closed card hides is not copied.
- A paste longer than the message box holds is sent whole; its end was lost.
- Ctrl and Alt shortcuts work while the keyboard types Cyrillic, Greek or another script, in terminals
  that report the key as well as the letter (the Kitty keyboard protocol).
- A sign-in picked in the model list opens its own form. Codex by device code, an Anthropic long-lived
  token and the Kiro sign-ins opened the provider list instead.
- After a reconnect, messages could go to another window's conversation, private ones too: a window that
  lost the runtime, or failed to move to another folder, landed in the folder's newest session. It now
  goes on in its own. When its session was deleted it starts a new one and says so; when it cannot get
  back a session that is still saved, nothing is sent and your draft stays.
- Starting SyPi while 0.1.0-alpha.1 still runs in the background replaces that one when nothing uses it.
  While a window or a run does, the start ends and says to close it first; nothing you typed is sent.
  `sypi --uninstall` stops that version in the same way.
- A message on its way when the connection breaks can be sent again without the agent getting it twice,
  and it leaves the message box by itself when it did arrive; what you typed behind it stays there.
- A message on its way when SyPi ends is no longer lost: the next start in the folder puts it in the
  message box of one window, unless it reached its session. It is never sent by itself. A private run
  (`--private` or `session.private`) keeps no such copy, so there it is lost.
- `/restart` returns to the session while another window's run goes on, and `/restart` in a private
  session, which is erased, starts a new one instead of reporting that the old one is missing. After
  `/cd` it starts in the folder the session works in now, and the printed resume command names it.
- After a restart the newest turns show their tool calls with name, file and changes again, as the
  older ones do, instead of as a closed card called "tool".
- `sypi --continue` and `launch.resumeLast` find a session that `sypi --print` started in the folder,
  instead of saying there is none.
- SyPi never opens a private or an archived session by itself: not at a plain start, with
  `launch.resumeLast` or with `--continue` without an id, in `sypi --print` too. A second window used to
  show the private session of the first. When a private run cannot start a session of its own it ends
  instead of going on in a saved one, and beside a running SyPi of an older version, which may still
  pick a private session, a window starts a new one.
- The words after `sypi` go to the session you asked for or to none: when another window is at work or the
  session cannot be opened they wait in the message box. They used to be sent in whatever session was
  open. While another window works, `sypi fix it` now starts its new session.
- A message sent at the very moment the model is switched no longer runs on the new model unnoticed: it
  is refused and stays with you, unless the model is still the one it was written for.
- A private run erases its sessions while another window works, the fork of `--private --fork` too, and
  under another profile it gets a private session of its own instead of the last one saved there. So it
  does when its profile is deleted.
- `sypi --profile` works with a profile that was never used, in `sypi --print` too.
- What you type while a private run is still connecting goes to its private session. It went to the last
  saved session of the folder, which was not erased. A private run that moves to another folder has a
  private session there too, and erases both when it closes.
- Private sessions that a crash left behind are marked in the session library, and the next start says how
  many there are, leaving out those of a window that closed in the last ten minutes and may come back. The
  status line says "not private" in a session that the private run will not erase, and
  SyPi says "nothing from it was recorded" only of a private session that was never used.
- A private session in which you only ran `!` commands is listed and counted after a crash as well, and
  deleting it deletes the commands. A session whose `!` command was running when SyPi was killed can be
  deleted after the next start; it used to be refused for good.
- Other windows no longer see what waits or runs in a private session: not its messages, their number or
  its permission questions, and it is not in their session list while a window has it open. They no
  longer list, read or stop its background commands either, and message search, prompt history and the
  list of forks leave it out. They cannot open it by its id, nor hear how its questions were answered.
- What a plugin asks in a private session, such as opening a page or starting a new session from a
  note, is asked in that window only. Every window used to show the question and could answer it.
- A message from a messaging channel no longer starts a turn in a private session. It goes to an
  ordinary session of the profile that the runtime has open, whether or not a window shows it; with
  none the sender is told to open one in SyPi and send the message again.
- An MCP server that needs your permission asks in the window that wants it. With a private window open
  it could ask there, where no other window saw it and the server never started.
- What a private window leaves waiting for an answer no longer keeps every other window waiting. When the
  window has been gone for ten minutes its requests are denied, what runs in its session ends and its
  waiting messages are not sent; until then the others' queue says that it waits for another window.
  Its session can then be deleted in the library.
- A private session stays private when its import fails half-way, and when a profile is opened in the
  profile editor after SyPi's background process restarted.
- The last session of a folder can be deleted from a private window.
- `--continue` names a newer session it left out because no folder is recorded for it, such as an
  imported one.
- `sypi --print --continue` continues the last session after a helper agent ran, instead of ending with
  "session is unavailable".
- A dialog opened over another one survives a window that becomes narrow or wide.
- On a short window a dialog keeps rows for its text: its buttons become one row tall.
- On a small window a question, a permission and a settings change keep every answer inside their card,
  show the time left whole, and no longer keep a processor core busy while they wait.
- Deleting a session also deletes its checkpoints when it was opened under another profile, and after
  `/undo` the agent is still told that its files were put back when the plugin has restarted.
- An edit in the replace format that would lose a malformed block is refused instead of reported as
  done.
- A custom endpoint that sends empty fields in its stream no longer fails the whole reply.
- A window that connects to a running SyPi is asked about an MCP tool that was already waiting.
- `sypi --connect` keeps its model roles and bundles out of the data of the SyPi it connects to. "Stop
  and quit" there ends only what that window started, and quitting asks about its background work,
  jobs of plugins included.
- With `session.private` on, sessions you fork or import are kept private, and a session you only
  opened is not.
- A plugin built with the SDK's manifest generator installs when it has an observer or a notification.
- A plugin no longer stops answering after some hundred calls in one long session, and a request of a
  plugin that SyPi refuses no longer ends the plugin. A plugin can keep at most 128 `host.keepAlive`
  holds open at once.
- An MCP server of the newest protocol that answers a call with an error no longer ends the turn: the
  agent gets the server's message. When such a server changes its tools, SyPi lists them again.
- When a provider cannot be reached or fails itself while a sign-in is renewed, SyPi says to try again
  instead of to log in again.
- A git that hangs while the sandbox prepares a command no longer blocks SyPi: after five seconds the
  command is refused, with the reason.
- Nothing in the conversation moves when a code block closes or the message buttons load, and the
  button that jumps to the live reply no longer covers its last words.
- Hints on every page, in the settings editors, beside a running turn and in the first-run tour name
  the keys that are set, in one spelling, and leave out a key that is switched off.
- `sypi --screen-reader` writes a reply that holds a masked secret once instead of twice when it is
  stopped or ends.
- Revoking a permission while a request waits for your answer also closes its card, in every window.
- Stopping an agent at the moment you answer its request no longer keeps the next message from
  starting.
- A request of a turn that was stopped while the disk was full no longer stays on screen without an
  answer being possible, in front of later ones.
- A conversation goes on after a delegated agent (`/delegate`, `/review` and the like) was stopped,
  failed or was refused, and the row says why the agent failed.
- What subagents spend counts towards the limits of Cost guard: the daily and monthly limits include
  it, and a session limit applies to each subagent's own session.
- A message that was left waiting when SyPi ended can be resumed when it uses an MCP server of another
  folder than the one SyPi was started in.
- A profile's instructions and one-line context settings keep a typed `\n`, as in `C:\new`, when
  their row is opened and confirmed; it no longer becomes a line break. The field writes a backslash
  as `\\`.
- A change to the base prompt or to the background job settings (jobs at once, output kept, time
  limit, stop with the run, result delivery, move to the background and watched lines) reaches the
  running SyPi at once instead of waiting for a restart, as their descriptions say.
- The `handoff` command of `--mode ndjson` starts the new session again instead of answering that
  the runtime cannot hand off sessions.
- A prompt template that cannot run its commands, or whose commands were not allowed, says
  "commands" instead of "found".
- A refused follow of another profile's appearance, such as one that would form a circle, leaves the
  draft as it was.
- On the theme step of the first run, the arrow keys pick only among the themes the scheme choice
  and the search show.
- The cost guard plugin refuses the next model request, and says what to correct, when it cannot read
  its settings or its spend ledger. One wrong setting used to switch the limit off without a word.
- The cost guard plugin keeps its limit after one failed read of its settings or ledger or a refused
  status line. It counted nothing from then on. It also says when SyPi could not report some spending.
- The cost guard plugin says in every open folder when its spend ledger was damaged or removed and the
  count starts from zero, not only in the one that found it.
- The cost guard plugin says in `/budget` when no limit is active and how to set the first one; its README
  has the steps and lists more cases in which it counts too little.
- The cost guard plugin counts the spending of all folders in use together. They overwrote each other's,
  so a daily or monthly limit stopped too late.
- `/insights` keeps what several folders in use at the same time record, instead of the last one's only.
- `/insights` goes on counting after it found its file busy or could not read its settings. One such
  failure used to end the counting until SyPi was restarted.
- A message, comment, page or change that Slack, Discord, Notion, GitLab, Confluence, Jira or Linear
  could not show for approval is dropped. Its card came back in a later panel, where Post still sent it.

### Removed

- The settings `palette.chordFirst`, `grants.toolOffLine`, `grants.toolOffer`, `grants.toolOnLine`
  and `grants.toolWithdraw`. A settings file that still has one is told it is not a setting; delete
  the line.

## [0.1.0-alpha.1](https://github.com/Synthryn/sypi/releases/tag/v0.1.0-alpha.1) - 2026-12-23

Initial public release.

SyPi is a terminal coding agent with chat, rendered Markdown, diffs, tool cards, a command palette
and a settings page, drawn by the SyTUI engine. It is published as `@synthryn/sypi`, and plugins are
built with `@synthryn/sypi-plugin-sdk`. SyPi is in alpha; its permission prompts are not an OS
sandbox. See the [documentation](https://synthryn.com/sypi/docs/).
