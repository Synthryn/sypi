# Keybinding actions

Every action id SyPi can bind a key to, with the key it ships with, for `~/.sypi/keybindings.json`.

```json
{
  "app.tools.expand": ["ctrl+o", "alt+o"]
}
```

Seventy actions take a binding. The 32 ids beginning `tui.` belong to the composer and to any
list. The 38 beginning `app.` belong to the session. An id not on this page is ignored.

## Composer: move the cursor

| Action id                    | Default keys                       | What it does                                |
| ---------------------------- | ---------------------------------- | ------------------------------------------- |
| `tui.editor.cursorUp`        | `up`                               | Moves the cursor up                         |
| `tui.editor.cursorDown`      | `down`                             | Moves the cursor down                       |
| `tui.editor.cursorLeft`      | `left`, `ctrl+b`                   | Moves the cursor left                       |
| `tui.editor.cursorRight`     | `right`, `ctrl+f`                  | Moves the cursor right                      |
| `tui.editor.cursorWordLeft`  | `alt+left`, `ctrl+left`, `alt+b`   | Moves one word left                         |
| `tui.editor.cursorWordRight` | `alt+right`, `ctrl+right`, `alt+f` | Moves one word right                        |
| `tui.editor.cursorLineStart` | `home`, `ctrl+a`                   | Moves to the line start                     |
| `tui.editor.cursorLineEnd`   | `end`, `ctrl+e`                    | Moves to the line end                       |
| `tui.editor.jumpForward`     | `ctrl+]`                           | Jumps forward to a character you type next  |
| `tui.editor.jumpBackward`    | `ctrl+alt+]`                       | Jumps backward to a character you type next |
| `tui.editor.pageUp`          | `pageUp`                           | Moves the cursor a page up                  |
| `tui.editor.pageDown`        | `pageDown`                         | Moves the cursor a page down                |

## Composer: delete and undo

| Action id                       | Default keys              | What it does                            |
| ------------------------------- | ------------------------- | --------------------------------------- |
| `tui.editor.deleteCharBackward` | `backspace`               | Deletes the character before the cursor |
| `tui.editor.deleteCharForward`  | `delete`, `ctrl+d`        | Deletes the character after the cursor  |
| `tui.editor.deleteWordBackward` | `ctrl+w`, `alt+backspace` | Deletes the word before the cursor      |
| `tui.editor.deleteWordForward`  | `alt+d`, `alt+delete`     | Deletes the word after the cursor       |
| `tui.editor.deleteToLineStart`  | `ctrl+u`                  | Deletes to the line start               |
| `tui.editor.deleteToLineEnd`    | `ctrl+k`                  | Deletes to the line end                 |
| `tui.editor.yank`               | `ctrl+y`                  | Pastes the text deleted last            |
| `tui.editor.yankPop`            | `alt+y`                   | Steps back through earlier deleted text |
| `tui.editor.undo`               | `ctrl+-`                  | Undoes the last edit                    |

## Composer: send and complete

| Action id           | Default keys            | What it does                                          |
| ------------------- | ----------------------- | ----------------------------------------------------- |
| `tui.input.submit`  | `enter`                 | Sends the message                                     |
| `tui.input.newLine` | `shift+enter`, `ctrl+j` | Inserts a new line                                    |
| `tui.input.tab`     | `tab`                   | Completes, or accepts the highlighted match           |
| `tui.input.copy`    | `ctrl+c`                | Reserved. The composer passes this key to `app.clear` |

## Lists and pickers

| Action id             | Default keys       | What it does                    |
| --------------------- | ------------------ | ------------------------------- |
| `tui.select.up`       | `up`               | Moves the highlight up          |
| `tui.select.down`     | `down`             | Moves the highlight down        |
| `tui.select.pageUp`   | `pageUp`           | Moves the highlight a page up   |
| `tui.select.pageDown` | `pageDown`         | Moves the highlight a page down |
| `tui.select.confirm`  | `enter`            | Confirms the highlighted row    |
| `tui.select.cancel`   | `escape`, `ctrl+c` | Closes the list                 |

## The mouse

| Action id                   | Default keys         | What it does                                                |
| --------------------------- | -------------------- | ----------------------------------------------------------- |
| `tui.pointer.textSelection` | `f2`, `shift+ctrl+s` | Gives the mouse back to the terminal, and pauses the screen |

`shift+ctrl+s` is the alternate for keyboards whose function row the operating system takes.
`escape` also leaves the mode, and that key is fixed.

## Stop, exit, suspend

| Action id       | Default keys              | What it does                                             |
| --------------- | ------------------------- | -------------------------------------------------------- |
| `app.interrupt` | `escape`                  | Stops the turn, the shell command, or shell-command mode |
| `app.clear`     | `ctrl+c`                  | Empties the composer; twice inside 500 ms exits          |
| `app.exit`      | `ctrl+d`                  | Exits, only when the composer is empty                   |
| `app.suspend`   | `ctrl+z`, none on Windows | Suspends SyPi to the background                          |

## Model, effort, and plan mode

| Action id                 | Default keys   | What it does                   |
| ------------------------- | -------------- | ------------------------------ |
| `app.model.select`        | `ctrl+l`       | Opens the model picker         |
| `app.model.cycleForward`  | `ctrl+p`       | Switches to the next model     |
| `app.model.cycleBackward` | `shift+ctrl+p` | Switches to the previous model |
| `app.planMode`            | `shift+tab`    | Turns plan mode on and off     |
| `app.thinking.cycle`      | none           | Cycles the effort level        |
| `app.thinking.toggle`     | `ctrl+t`       | Shows or hides thinking blocks |

`app.thinking.cycle` ships without a key on purpose. A stray keystroke that changed effort would
cost you a model cache hit. Bind it yourself, or use `/effort`.

## Transcript and clipboard

| Action id                  | Default keys                 | What it does                                                   |
| -------------------------- | ---------------------------- | -------------------------------------------------------------- |
| `app.tools.expand`         | `ctrl+o`                     | Expands or collapses tool output                               |
| `app.message.copy`         | `ctrl+x`                     | Copies the agent's last message, or the highlighted tree entry |
| `app.clipboard.pasteImage` | `ctrl+v`, `alt+v` on Windows | Pastes an image, or text when there is no image                |
| `app.editor.external`      | `ctrl+g`                     | Opens the draft in your external editor                        |

## Message queue

| Action id                   | Default keys | What it does                                           |
| --------------------------- | ------------ | ------------------------------------------------------ |
| `app.message.followUp`      | `alt+enter`  | Queues the message for after the turn                  |
| `app.message.dequeue`       | `alt+up`     | Moves the newest queued message back into the composer |
| `app.message.discardQueued` | `alt+down`   | Deletes the newest queued message                      |

## Session navigation

These four ship with no key. Use the slash command, or bind them.

| Action id            | Default keys | Slash command |
| -------------------- | ------------ | ------------- |
| `app.session.new`    | none         | `/new`        |
| `app.session.tree`   | none         | `/tree`       |
| `app.session.fork`   | none         | `/fork`       |
| `app.session.resume` | none         | `/resume`     |

## Inside the session picker

| Action id                       | Default keys     | What it does                            |
| ------------------------------- | ---------------- | --------------------------------------- |
| `app.session.toggleSort`        | `ctrl+s`         | Changes the sort order                  |
| `app.session.toggleNamedFilter` | `ctrl+n`         | Shows named sessions only               |
| `app.session.togglePath`        | `ctrl+p`         | Shows or hides the project path         |
| `app.session.rename`            | `ctrl+r`         | Renames the highlighted session         |
| `app.session.delete`            | `ctrl+d`         | Deletes the highlighted session         |
| `app.session.deleteNoninvasive` | `ctrl+backspace` | Deletes it when the search box is empty |

## Inside the session tree

| Action id                       | Default keys              | What it does                                       |
| ------------------------------- | ------------------------- | -------------------------------------------------- |
| `app.tree.foldOrUp`             | `ctrl+left`, `alt+left`   | Folds the branch, or moves to the previous segment |
| `app.tree.unfoldOrDown`         | `ctrl+right`, `alt+right` | Unfolds the branch, or moves to the next segment   |
| `app.tree.editLabel`            | `shift+l`                 | Edits the label on the highlighted entry           |
| `app.tree.toggleLabelTimestamp` | `shift+t`                 | Shows or hides label timestamps                    |
| `app.tree.filter.default`       | `ctrl+d`                  | Filter: the default view                           |
| `app.tree.filter.noTools`       | `ctrl+t`                  | Filter: hide tool results                          |
| `app.tree.filter.userOnly`      | `ctrl+u`                  | Filter: user messages only                         |
| `app.tree.filter.labeledOnly`   | `ctrl+l`                  | Filter: labelled entries only                      |
| `app.tree.filter.all`           | `ctrl+a`                  | Filter: everything                                 |
| `app.tree.filter.cycleForward`  | `ctrl+o`                  | Cycles the filter forward                          |
| `app.tree.filter.cycleBackward` | `shift+ctrl+o`            | Cycles the filter backward                         |

On macOS `app.tree.foldOrUp` and `app.tree.unfoldOrDown` list `alt+left` and `alt+right` first, so
the tree legend prints `option+left` and `option+right`. Elsewhere it prints `ctrl+left` and
`ctrl+right`. Both keys work on every platform.

## Keys that are not rebindable

Three keys are written into the code and take no entry in `keybindings.json`.

| Key            | What it does                                                                        |
| -------------- | ----------------------------------------------------------------------------------- |
| `shift+ctrl+d` | Writes a debug log to `~/.sypi/sypi-debug.log` and names the path in the transcript |
| `shift+space`  | Inserts a plain space in the composer                                               |
| `escape`       | Leaves text selection mode, on top of the `app.interrupt` binding                   |

## Keys an extension cannot take

An extension may register its own key. SyPi refuses the registration when the key already belongs
to one of these actions, and writes a warning naming the extension.

`app.interrupt`, `app.clear`, `app.exit`, `app.suspend`, `app.thinking.cycle`,
`app.model.cycleForward`, `app.model.cycleBackward`, `app.model.select`, `app.tools.expand`,
`app.thinking.toggle`, `app.editor.external`, `app.message.copy`, `app.message.followUp`,
`app.message.dequeue`, `app.message.discardQueued`, `tui.input.submit`, `tui.select.confirm`,
`tui.select.cancel`, `tui.input.copy`, `tui.editor.deleteToLineEnd`.

On every other action the extension takes the key, and SyPi warns that it did.

## Next

- [Rebind a key](../configure/rebind-a-key.md) — the file format and how to apply a change
- [Keyboard shortcuts](../session/keyboard-shortcuts.md) — the same keys, grouped by what you are doing
- [Slash commands](slash-commands.md) — the commands behind the unbound session actions
