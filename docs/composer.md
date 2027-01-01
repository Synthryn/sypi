# The composer

The composer is the message box above the status line. It grows with its text (`composer.minRows`
3 to `composer.maxRows` 8 rows, then scrolls) and has the cursor when SyPi starts
(`composer.autoFocus`).

| Key                                            | Does                                                                                                                                                                             |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Enter                                          | Send. The button reads `composer.sendLabel`, and `composer.stopLabel` while a run is active                                                                                      |
| Shift+Enter, `composer.newlineKey` (Alt+Enter) | New line                                                                                                                                                                         |
| Up / Down                                      | Recall sent prompts of this session (`composer.historySize`, 0 turns it off); Up first restores a draft one edit cleared (`composer.keepClearedDraft`)                           |
| Esc                                            | Stop the running task                                                                                                                                                            |
| Esc Esc                                        | With `composer.doubleEscape` set to `rewind` or `tree`, on an empty composer while idle: open `/rewind` or the session tree (`composer.doubleEscapeMs`, 500, is the longest gap) |

Each session keeps its own draft, and a long paste never sends itself.

A message that was on its way when SyPi ended is put back in the message box at the next start in
the same folder, unless it reached its session. SyPi does not send it by itself, and pictures have to
be attached again. When the session holds no messages any more, SyPi says that the message may have
been sent. A private run (`--private` or `session.private`) keeps no copy, so there such a message is
lost; an ordinary window keeps one of what you send in a private session that an earlier run left.

With `composer.bareExit` on (the default), a session's very first message `exit`, `quit` or `q`
quits SyPi like `/quit` instead of going to the model. Anything longer, or any message after the
first, is sent as usual.

## Prefixes

Each prefix is a character you can change or switch off (`composer.slashPrefix`,
`filePrefix`, `skillPrefix`, `shellPrefix`, and `slashEnabled`, `fileEnabled`, `skillEnabled`,
`shellEnabled`). Completion matches fuzzily or by prefix (`completionMatch`, `fileMatch`,
`skillMatch`), shows `composer.completionRows` rows at once and collects at most
`slashMaxResults`, `fileMaxResults` and `skillMaxResults` entries.

### `/` commands

At the start of a prompt, `/` lists the [commands](actions.md); an unknown slash message is held
while MCP prompt mappings load rather than reaching the model (`mcpContext.hold`).

### Command arguments

After a command that takes a value, the popover lists the real values and narrows as you type;
Tab or Enter completes, and Enter on a complete value sends:

| Command   | Values                                                                     |
| --------- | -------------------------------------------------------------------------- |
| `/model`  | The models the runtime lists, by name (the provider narrows too)           |
| `/theme`  | The installed themes, by id                                                |
| `/cd`     | The workspace's folders; a query ending in `/` lists that folder's entries |
| `/effort` | `low`, `medium`, `high`, `max`, `default`                                  |
| `/mcp`    | The configured servers; `/mcp <id>` opens that server's form               |

`composer.argEnabled` turns it off; `composer.argMaxResults` (50) caps the rows. Other commands get
no popover for their text.

### `#` issues and pull requests

A number after the reference prefix (`composer.refPrefix`, `#`; `composer.refEnabled`) lists the
repository's open issues and pull requests, `#12 issue · Fix the bug`. Choosing one puts its
address (for example `@<kind>/issues/12`) in the draft, and sending attaches the text the runtime
reads from that address after your prompt (at most five references, each cut at 16,000
characters). A reference that cannot be read stays plain text. A `#` heading or `#word` completes
nothing.

SyPi names no package for this: it asks the runtime's address router which enabled address kind
lists both `issues` and `pulls`, or uses the kind named in `composer.refAddress`. With no such
package enabled, `#` completes nothing. The lists are asked for once and kept for 30 seconds
(`composer.refMaxResults`, 30, per list).

### `@` files and folders

`@path` mentions a file or folder of the workspace; the popover completes it. A mention takes an
optional line range, `@src/app.ts:4-9`, and a path with spaces is quoted, `@"my file.ts":3-9`.
Only words that name a real file count; anything else starting with `@` stays plain text. A prompt
takes at most 16 files. While the workspace files cannot be listed, a prompt with `@` mentions is
not sent.

An `@path` to an image attaches the image when the prompt is sent (`images.attachMentions`); an
`@path` to a `.har` file attaches a HAR capture.

The answer field of a question the model asks (the `ask` tool) completes `@` files the same way:
Up and Down pick, Tab or Enter completes, Esc hides the list.

Wide characters (Chinese, Japanese, Korean, emoji) take two cells: the composer's row count and the
Up/Down history edge count cells, not characters. The caret itself is drawn by the text field, so
an input method's in-progress text stays where it is typed.

### `$` skills

`$` completes the names of the skills found under `composer.skillRoots` (comma-separated folders,
each holding one folder per skill with a `SKILL.md`; relative paths start at the workspace; default
`.agents/skills`). `skills.sources` adds the folders you tick from a fixed list: `.claude/skills`,
`.codex/skills`, `.opencode/skills` (this workspace), `~/.claude/skills` and `~/.agents/skills` (your home folder); all are off until
chosen, and a chosen folder comes after `composer.skillRoots`. It is one table setting on the
**Skills** page, edited as `{".claude/skills": true}`; other names are refused. Which skills a session may use is chosen per profile on the **Skills** page of
the settings, not per prompt.

Two roots that hold a skill of the same name list both, as `<root>/<name>` (`agents/lint`,
`claude/lint`, the root named by its folder above `skills`); a name held once stays plain.

`/skill:<name>` invokes a skill, at the start of a prompt or after any space inside one. The prompt
is sent with that skill's whole `SKILL.md` body and its folder (so relative paths resolve), and the
rest of what you typed follows as your words; an unknown name is refused, nothing is sent. `$name`
only completes the name. A session's selected skills (chosen per profile) are already part of every
request. The model is also given the names and file places (not the descriptions) of the other skills
in `.agents/skills` and the workspace folders ticked in `skills.sources`, and reads a `SKILL.md` itself when a task matches; the profile setting
`skillList` turns this off.

### `!` shell

A prompt that starts with `!` runs the rest as a shell command _you_ run, not the model, in the
session's workspace; the output streams into the transcript. The runtime applies the same grants
and approvals as for the agent's commands. By default the output is shared with the model on the
next prompt (`composer.shellAddToContext`); double the prefix (`!!`) to keep one command's output
to yourself.

## Pasting and dropping

A paste of at least `composer.pasteLines` lines (10) or `composer.pasteChars` characters (2000)
collapses into a chip above the input worded by `composer.pasteLabel` (`Pasted {lines} lines`); the input line holds only a short `[▣1]` mark for it. The chip is sent in
full. The message box itself holds 16 KB of text, so a longer paste always stays a chip. A SyTUI that
hands SyPi only the beginning of such a paste makes the chip say `(cut at 16 KB)`. Slash-looking lines inside a paste never run as commands.

In Kitty 0.32.2 the question that asks you to confirm a paste can be answered by your next paste.

A paste of at least `composer.pasteMenuLines` lines (10; `0` turns the menu off) also opens a small
menu over the composer, before the paste is put in the draft: nothing is inserted until you
choose, and the choice goes in once. Enter takes the highlighted row (Keep as chip at first), Esc
keeps the chip. Use the arrow keys then Enter, an Alt chord, or a tap to choose another:

| Choice         | Chord | Result                                                                                                                                                                          |
| -------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep as chip   | Alt+C | The collapsed chip (also what Esc does).                                                                                                                                        |
| Code block     | Alt+F | A fenced block, the language guessed when it is obvious.                                                                                                                        |
| Quoted block   | Alt+Q | The text in a `<pasted-text lines="N">` tag, one attachment to the model.                                                                                                       |
| Save to a file | Alt+S | The text is written to `scratch/<session>/` under the SyPi home and an `@` reference to it is inserted. Nothing is written until you choose this, and never into the workspace. |
| Insert as text | Alt+R | The text itself, no collapse.                                                                                                                                                   |

`composer.rawPasteKey` (Alt+U) arms the next paste to be inserted as plain text, with no chip and
no menu.

A pasted or dropped path to an image attaches the image instead of inserting the path
(`images.attachOnPaste`); a `.har` path attaches a capture (`har.attachOnPaste`). Chips can be removed
with their button (`images.chipRemove`, `har.chipRemove`).

## Notes

Notes pinned with Annotate (see [context menus](context-menus.md#annotate)) show as a tray over
the prompt: `Notes (n)` and a row for each with an `x` to remove it. They are added after the
prompt text as a block (source, excerpt, note) and cleared once the prompt is sent; a prompt that
fails to send keeps them.

## Images

A prompt takes up to `images.maxPerPrompt` images (4) and `har.maxPerPrompt` HAR files (4). An
image file larger than `images.maxBytes` (600 000 bytes) is refused; all images of a prompt travel
in one message of about 1 MiB, so the runtime refuses more than 675 000 bytes in total. File
extensions that count as images are `images.extensions` (`png jpg jpeg gif webp`). A model that
does not read images refuses them with a message naming `/model`; when the provider does not say,
`images.unknownVision` decides (`send` or `refuse`). `images.block` (off) refuses every prompt
that carries an image. With `images.autoResize` on (default), an image whose
longest side is over `images.resizeMaxDimension` (1568 pixels), or whose file is over
`images.maxBytes`, is shrunk to a JPEG of `images.resizeQuality` (80) with the machine's own
`sips`, `magick` or `convert` before it is attached; an animated GIF keeps its first frame. Image
files are read up to 25 MB; images sent by the terminal up to 8 MiB.

A profile's Context setting `imageInput` decides how attached images reach the model: `inline`
(default) puts the picture in the request, `withhold` sends none and tells the model each was left
out, and `provider-files` uploads each image once to the Anthropic Messages provider, which stores
it with your account, and sends a reference instead, keeping large pictures out of the request. An
image that fails to upload is sent inline, and other providers always send inline. A subscription or
API key account is used as it is; no extra account or credential is needed. Images in tool results draw inline where the
terminal has graphics and as a placeholder card elsewhere. Over SSH, see
[the environment](environment.md#images-over-ssh).

## Suggested message

A package can offer one suggested message for the empty box (the official `prompt-suggest` package
guesses your next message after a reply). It shows dimmed where the placeholder is. Tab puts it in the
box as text you can edit and send; typing anything dismisses it, and the same suggestion does not come
back when you empty the box again. It is static text, so reduced motion changes nothing. Setting
`composer.ghostText` off hides every suggestion. Packages publish it as a `view` on the
`composer-ghost` surface (see the plugin SDK guide).

### Finishing the word you are typing

A package can also offer a vocabulary on the `composer-words` surface (the official `prompt-suggest`
package does, from your own earlier prompts, when its `wordCompletion` setting is on). While you type
a word at the end of the box and it is at least the package's shortest prefix long, the line under the
box reads `Tab: <word>` and Tab replaces what you typed of that word with it. Tab goes to an open
completion, attach or paste menu first, and to nothing when no word matches; any other key just
keeps typing. No model is asked. `composer.ghostText` off hides it too.

## Queue

A message sent while a run is going waits above the composer (`queue.enabled`). The queue shows
each message's state (queued, running, suspended, paused), can be paused and resumed
(`/continue-queue`), lets you remove a message, and below `queue.collapseBelowColumns` (60) shows only its count until
expanded. Shift+Esc stops the task and continues with the queue.

`queue.sendMode` decides what Enter does with a message typed while the model is answering:
`queue` (default) adds it to the queue; `interrupt` stops the answer first and then sends the message
as the next turn. If the answer cannot be stopped the message stays in the composer.

`steer` hands the message to the answer that is running, without stopping or queueing it: the model
reads it at its next step (between tool calls or model steps) as a message from you. If no turn is
running, or the runtime cannot steer, Enter behaves as usual.
