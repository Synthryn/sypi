# Keyboard shortcuts

Every key SyPi listens for in a session, and what each one does.

| Key                       | What it does                                                     |
| ------------------------- | ---------------------------------------------------------------- |
| `escape`                  | Stops the turn, or the running shell command                     |
| `ctrl+c`                  | Clears the composer; press it twice inside half a second to exit |
| `ctrl+d`                  | Exits, but only when the composer is empty                       |
| `ctrl+z`                  | Suspends SyPi to the background; type `fg` to come back          |
| `enter`                   | Sends the message                                                |
| `shift+enter` or `ctrl+j` | Starts a new line in the composer                                |
| `/`                       | Opens the command palette, at the start of a message             |
| `tab`                     | Completes the word in front of the cursor                        |

SyPi has no screen that lists every key. Each surface prints the keys it accepts along its own
edge, so the legend you read is generated from the keys that surface really handles.

## Stop a turn, clear the composer, and exit

Press `escape` to stop work. What it stops depends on what is running:

- The agent is streaming a reply. `escape` aborts the turn. Messages you queued go back into the
  composer.
- A `bash` tool call is running. `escape` aborts the command.
- The composer starts with `!`. `escape` empties the composer and leaves shell-command mode.
- The command palette is open. `escape` closes the palette and keeps your text.

Press `ctrl+c` to empty the composer. Press it a second time within 500 milliseconds to exit.

Press `ctrl+d` on an empty composer to exit. With text in the composer, `ctrl+d` deletes the
character in front of the cursor instead.

Both exits print the command that reopens the session:

```
to resume this session: sypi --session 01JD8Q2W7K3N4P5R6S7T8V9X0Y
```

## Suspend SyPi and come back to it

Press `ctrl+z`. SyPi restores your terminal and stops the process group, so you land back in your
shell. Type `fg` to resume. The terminal interface repaints itself.

While SyPi is suspended it ignores `ctrl+c` in that shell, so an interrupt meant for another
command cannot kill it.

Windows has no default key for this. Windows terminals have no Unix job control, so `app.suspend`
ships unbound there. Under WSL the Linux behaviour applies.

## Composer keys

The composer is the framed box at the bottom of the screen. Its top edge is an unlabelled frame;
the bottom legend shows the actions available while it holds the keyboard.

| Key                                | What it does                                                                            |
| ---------------------------------- | --------------------------------------------------------------------------------------- |
| `enter`                            | Sends the message                                                                       |
| `shift+enter`, `ctrl+j`            | Inserts a new line                                                                      |
| `up`                               | Recalls the previous message, from an empty composer or from column 0 of the first line |
| `down`                             | Moves forward through recalled messages                                                 |
| `left`, `ctrl+b`                   | Moves the cursor one character left                                                     |
| `right`, `ctrl+f`                  | Moves the cursor one character right                                                    |
| `alt+left`, `ctrl+left`, `alt+b`   | Moves one word left                                                                     |
| `alt+right`, `ctrl+right`, `alt+f` | Moves one word right                                                                    |
| `home`, `ctrl+a`                   | Moves to the start of the line                                                          |
| `end`, `ctrl+e`                    | Moves to the end of the line                                                            |
| `pageUp`, `pageDown`               | Moves the cursor a page inside the composer                                             |
| `ctrl+w`, `alt+backspace`          | Deletes the word before the cursor                                                      |
| `alt+d`, `alt+delete`              | Deletes the word after the cursor                                                       |
| `ctrl+u`                           | Deletes to the start of the line                                                        |
| `ctrl+k`                           | Deletes to the end of the line                                                          |
| `ctrl+y`                           | Pastes the text you last deleted                                                        |
| `alt+y`                            | Steps back through earlier deleted text after `ctrl+y`                                  |
| `ctrl+-`                           | Undoes the last edit                                                                    |
| `ctrl+]`                           | Jumps forward to the next character you type                                            |
| `ctrl+alt+]`                       | Jumps backward to the next character you type                                           |
| `ctrl+g`                           | Opens your external editor on the draft                                                 |
| `ctrl+v`                           | Pastes an image from the clipboard, or text when there is no image                      |

`ctrl+g` writes the draft to a temporary file and runs your editor on it. SyPi takes the text back
when the editor exits. It picks the command from the `externalEditor` setting, then `VISUAL`, then
`EDITOR`, then `nano` (`notepad` on Windows).

On Windows the paste key is `alt+v`, not `ctrl+v`.

## Open the command palette

Type `/` as the first character of a message. The palette opens and filters as you type. The
composer's bottom edge changes to:

```
tab choose  enter select  esc close
```

| Key          | What it does                           |
| ------------ | -------------------------------------- |
| `up`, `down` | Moves through the matches              |
| `tab`        | Completes the highlighted match        |
| `enter`      | Accepts the highlighted match          |
| `escape`     | Closes the palette and keeps your text |

Type `@` at the start of a word to complete a file path from the working directory. Press `tab`
with no palette open to complete the word in front of the cursor. An extension can add a trigger
character of its own.

## Change the model and the mode

| Key            | What it does                                       |
| -------------- | -------------------------------------------------- |
| `ctrl+l`       | Opens the model picker                             |
| `ctrl+p`       | Switches to the next model                         |
| `shift+ctrl+p` | Switches to the previous model                     |
| `shift+tab`    | Turns plan mode on and off                         |
| `ctrl+o`       | Expands or collapses tool output in the transcript |
| `ctrl+t`       | Shows or hides thinking blocks                     |

Each of these adds a line to the transcript saying what changed, for example
`tool output: expanded`, or `plan mode: on - edits and side-effectful commands are blocked`.

Plan mode also changes the composer legend to `plan: read-only  shift+tab normal`.

No key cycles the effort level by default. The `app.thinking.cycle` action exists and takes a
binding, but it ships with none, so a stray keystroke cannot change effort behind your back. Use
`/effort` or bind the action yourself.

## Queue a message while the agent works

While the agent streams a reply, the composer legend reads:

```
enter steer  alt+enter follow-up
```

| Key         | What it does                                           |
| ----------- | ------------------------------------------------------ |
| `enter`     | Steers the turn in progress                            |
| `alt+enter` | Queues the message for after the turn ends             |
| `alt+up`    | Moves the newest queued message back into the composer |
| `alt+down`  | Deletes the newest queued message                      |

Queued messages sit above the composer, one per line, with a hint row under them:

```
steering: run the tests again
follow-up: then open a pull request
Alt+Up edit newest · Alt+Down remove newest
```

Click either hint instead of pressing the key, if you prefer the mouse.

`alt+up` and `alt+down` report what they took: `queue: editing newest follow-up`, or
`queue: nothing to remove` when the queue is empty.

With nothing streaming, `alt+enter` sends the message like `enter`.

## Select and copy text

SyPi draws in the alternate screen and takes mouse reports, so your terminal's own selection does
not reach the screen while a session runs. Two ways around that:

**Give the mouse back to the terminal.** Press `f2` (or `shift+ctrl+s`). SyPi stops repainting and
shows a banner across the top:

```
text selection on · screen paused · drag to select, then copy with your terminal · f2 or esc to exit
```

Drag with the mouse and copy the way you always copy in that terminal. Press `f2` again, press
`escape`, or type any ordinary character to leave the mode.

**Drag inside the transcript.** Without selection mode, a drag of three cells or more selects
transcript text and copies it when you release. The row shows `· copied` or `· copy failed`. A
click that does not become a drag opens that transcript row full screen instead.

Press `ctrl+x` to copy the agent's last message. SyPi writes to the system clipboard, and falls
back to the terminal clipboard over OSC 52 when it cannot reach the system one.

## Keys inside a picker

Every picker accepts the same four keys.

| Key          | What it does                 |
| ------------ | ---------------------------- |
| `up`, `down` | Moves the highlight          |
| `enter`      | Confirms the highlighted row |
| `escape`     | Closes the picker            |
| `ctrl+c`     | Closes the picker            |

`pageUp` and `pageDown` move a page in three lists only: the session picker, the session tree, and
the health check report. Every other picker takes `up` and `down`.

The Settings screen has two panes. Press `enter` or `→` to open a category, `tab` or `←` to go
back to the category list, and `esc` to close. Type at any time to search.

The session picker adds keys of its own:

| Key              | What it does                                                 |
| ---------------- | ------------------------------------------------------------ |
| `tab`            | Changes the scope of the list                                |
| `ctrl+s`         | Changes the sort order                                       |
| `ctrl+n`         | Shows named sessions only                                    |
| `ctrl+p`         | Shows or hides the project path                              |
| `ctrl+r`         | Renames the highlighted session                              |
| `ctrl+d`         | Deletes the highlighted session                              |
| `ctrl+backspace` | Deletes the highlighted session when the search box is empty |

## Keys inside the session tree

`/tree` opens the session tree. It carries its own set.

| Key                       | What it does                                       |
| ------------------------- | -------------------------------------------------- |
| `up`, `down`              | Moves one entry                                    |
| `left`, `right`           | Moves one page                                     |
| `ctrl+left`, `alt+left`   | Folds the branch, or moves to the previous segment |
| `ctrl+right`, `alt+right` | Unfolds the branch, or moves to the next segment   |
| `ctrl+x`                  | Copies the highlighted entry                       |
| `shift+l`                 | Edits the label on the highlighted entry           |
| `shift+t`                 | Shows or hides label timestamps                    |
| `ctrl+d`                  | Filter: the default view                           |
| `ctrl+t`                  | Filter: hide tool results                          |
| `ctrl+u`                  | Filter: user messages only                         |
| `ctrl+l`                  | Filter: labelled entries only                      |
| `ctrl+a`                  | Filter: everything                                 |
| `ctrl+o`                  | Cycles the filter forward                          |
| `shift+ctrl+o`            | Cycles the filter backward                         |

## Where SyPi shows you the keys

Three places, all generated from the live bindings, so a rebind changes what you read:

- The composer's bottom edge: `enter send  / palette  tab complete  shift+tab plan`.
- The line under any picker, the Settings screen, and the session tree.
- The hint row beside a queued message, which repeats the `alt+up` and `alt+down` actions.

The idle screen carries clickable hints of its own: `/ commands` opens the palette and `/settings`
opens the Settings screen. Above 40 columns it also shows `/resume`.

## Keys that differ by platform

| Action                | macOS                       | Linux                     | Windows                   |
| --------------------- | --------------------------- | ------------------------- | ------------------------- |
| Suspend to background | `ctrl+z`                    | `ctrl+z`                  | not bound                 |
| Paste an image        | `ctrl+v`                    | `ctrl+v`                  | `alt+v`                   |
| Fold a tree branch    | legend shows `option+left`  | legend shows `ctrl+left`  | legend shows `ctrl+left`  |
| Unfold a tree branch  | legend shows `option+right` | legend shows `ctrl+right` | legend shows `ctrl+right` |

Both tree keys work on every platform. Only the one SyPi prints in the legend changes.

On macOS every legend prints `option` where the binding says `alt`. `alt+enter` is written
`option+enter` on screen and `alt+enter` in `keybindings.json`.

## If a key does nothing

Check `~/.sypi/keybindings.json` first. A binding in that file replaces the default, and an
action bound to `[]` has no key at all.

Run `/reload` after you edit the file. SyPi rereads the bindings without a restart.

Four actions ship with no key on any platform: `app.session.new`, `app.session.tree`,
`app.session.fork`, and `app.session.resume`. Use `/new`, `/tree`, `/fork`, and `/resume`, or bind
them yourself.

An extension can claim a key. Sixteen keys are reserved and an extension cannot have them:
`escape`, `ctrl+c`, `ctrl+d`, `ctrl+z`, `enter`, `ctrl+l`, `ctrl+p`, `shift+ctrl+p`, `ctrl+o`,
`ctrl+t`, `ctrl+g`, `ctrl+x`, `alt+enter`, `alt+up`, `alt+down`, and `ctrl+k`. SyPi skips the
extension shortcut and warns:

```
Extension shortcut 'ctrl+o' from <path> conflicts with built-in shortcut. Skipping.
```

On any other built-in key the extension wins, and SyPi warns that it did.

## If shift+enter does not insert a line

Your terminal or multiplexer does not send the key. Press `ctrl+j` instead; it is bound to the
same action.

## If the transcript will not scroll

No keybinding scrolls the transcript. Use the mouse wheel, one row per notch.

Your terminal's own scrollback is not available during a session, because SyPi runs in the
alternate screen. Press `f2` to pause the screen and select with the terminal, or set
`SYPI_TUI_SAFE_MODE=1` to keep SyPi out of the alternate screen entirely.

## If the screen looks cramped

SyPi drops chrome as the terminal narrows, and it drops the least useful part first.

Under 40 columns the idle screen switches to a four-line layout aligned left. It drops the logo,
the version, and the `/resume` hint, and keeps the profile, the model, and the skill count.

The composer's top edge stays unlabelled as the row narrows, preserving a clean frame without
truncated status text.

The text selection banner shortens in four steps as the row tightens. Its shortest form is
`select · f2/esc`, which still names the key that gets you out.

Widen the terminal to get the dropped rows back. Nothing is hidden behind a setting.

## Next

- [Keybinding actions](../reference/keybinding-actions.md) — every rebindable action id and its default key
- [Rebind a key](../configure/rebind-a-key.md) — change a shortcut to one you can reach
- [Slash commands](../reference/slash-commands.md) — the commands the `/` palette lists
