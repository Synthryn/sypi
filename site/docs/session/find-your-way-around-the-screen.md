# Find your way around the screen

A session fills the terminal with four bands, top to bottom.

| Band        | What it holds                                                                      |
| ----------- | ---------------------------------------------------------------------------------- |
| idle screen | the wordmark, the version, the profile, the model, the skill count, and hints      |
| transcript  | your messages, the agent's replies, and tool output                                |
| composer    | the framed box you type into, with queued messages and extension widgets around it |
| statusline  | two lines of readouts, and a third line when a session-wide warning is on          |

The transcript takes the rows the other three leave. It follows the newest line, and it keeps at
least two rows once it holds a message.

## The composer

The composer is the framed box above the statusline. Its top edge names the state:

```
╭─ sypi input active ──────────────────────────────╮
```

`input active` means the composer holds the keyboard. `input inactive` means a modal holds it. On
a tight row the top edge drops the word `sypi` and keeps the state, because the state is the part
that changes.

The bottom edge is the legend, and it changes with what the composer is doing:

| Bottom edge                                           | When                        |
| ----------------------------------------------------- | --------------------------- |
| `enter send  / palette  tab complete  shift+tab plan` | nothing else is happening   |
| `tab choose  enter select  esc close`                 | the command palette is open |
| `enter steer  alt+enter follow-up`                    | the agent is working        |
| `plan: read-only  shift+tab normal`                   | plan mode is on             |

The border colour tracks the effort level. A draft that starts with `!` is a shell command, and the
border changes colour again to say so.

The composer keeps its box down to 5 columns. Below 5 columns it drops the box and draws plain
rules instead, because a box that narrow would have corners and no side walls.

[Keyboard shortcuts](keyboard-shortcuts.md) lists every key the composer takes.

## The command palette

Type `/` as the first character of a message. The palette opens under the composer, indented two
columns, and filters as you type.

The palette shows five rows at a time. Set `autocompleteMaxVisible` in `settings.json` to change
that. SyPi accepts 3 to 20.

`escape` closes the palette and keeps what you typed. `ctrl+c` empties the composer instead. A
right-click closes the palette as well.

Type `@` at the start of a word to complete a file path. Press `tab` with no palette open to
complete the word in front of the cursor.

## Modals

A picker, a board, or the Settings screen opens as a modal over the session. The composer's top
edge reads `input inactive` while the modal holds the keyboard.

Modals come in three sizes.

| Size        | Width                                            | Height              |
| ----------- | ------------------------------------------------ | ------------------- |
| normal      | 70% of the terminal, at least 40 and at most 90  | at most 80% of rows |
| large       | 90% of the terminal, at least 60 and at most 120 | at most 90% of rows |
| full screen | every column                                     | every row           |

Under 60 columns a normal or large modal takes the full width. Under 20 rows it takes the full
height.

`escape` closes a modal. Inside a picker, `ctrl+c` closes it too, and so does a right-click.
[Keys inside a picker](keyboard-shortcuts.md#keys-inside-a-picker) lists the keys each picker adds.

Text selection works inside a modal. Press `f2` to turn it on, and `escape` to turn it off again —
that `escape` leaves the modal open. See [Select and copy text](select-and-copy-text.md).

## Use the mouse

| Gesture      | What it does                                                      |
| ------------ | ----------------------------------------------------------------- |
| wheel        | scrolls the transcript one row per notch, wherever the pointer is |
| click        | activates the hint, list row, or transcript row under it          |
| drag         | selects transcript text and copies it when you release            |
| right-click  | dismisses what is under it: closes a picker, clears a selection   |
| hover        | moves the highlight in a list                                     |
| `shift`+drag | goes to your terminal, not to SyPi                                |

No keybinding scrolls the transcript. The wheel is the only way.

## Narrow terminals

SyPi drops chrome as the terminal narrows, and it drops the least useful part first.

| Width            | What changes                                                                       |
| ---------------- | ---------------------------------------------------------------------------------- |
| under 60 columns | a modal takes the full width                                                       |
| under 40 columns | the idle screen goes to four left-aligned lines: no logo, no version, no `/resume` |
| under 32 columns | a board's list drops its card frame and its rows go flat                           |
| under 5 columns  | the composer drops its box                                                         |

The `ui.density` profile field sets the frame level by hand: `carded` is the default, and `compact`
and `dense` spend less. See [Profile fields](../reference/profile-fields.md).

Widen the terminal to get the dropped rows back. Nothing is hidden behind a setting.

## Suspend SyPi and come back

Press `ctrl+z`. SyPi restores your terminal and stops the process group, so you land back in your
shell. Type `fg` to resume. SyPi repaints the whole screen, text selection mode included.

While SyPi is suspended it ignores `ctrl+c` in that shell, so an interrupt meant for another
command cannot kill it.

Windows has no key for this. `app.suspend` ships unbound there, and a key you bind to it answers:

```
suspend to background is not supported on Windows
```

## If your terminal's scrollback is gone

SyPi runs in the alternate screen, which has no scrollback of its own. Press `f2` to pause the
screen and select with your terminal, or set `SYPI_TUI_SAFE_MODE=1` to keep SyPi out of the
alternate screen for that run.

## If a transcript row fills the screen

A click on a transcript row that does not become a drag opens that row full screen, and no key
leaves that view. End the session if you land in it.

Two ways to avoid it: drag three cells or more when you want to select text, or press `f2` first so
your clicks go to the terminal rather than to SyPi.

## Next

- [Select and copy text](select-and-copy-text.md) — the three ways to get text out of a session
- [Keyboard shortcuts](keyboard-shortcuts.md) — every key SyPi listens for, grouped by task
- [The terminal looks wrong](../fix/the-terminal-looks-wrong.md) — flat colours, missing images, dead keys
