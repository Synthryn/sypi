# Select and copy text

Three ways to get text out of a running session: hand the mouse back to your terminal, drag inside
the transcript, or copy the agent's last message with a key.

SyPi draws in the alternate screen and reads mouse reports, so your terminal's own selection does
not reach the screen while a session runs.

## Hand the mouse back to your terminal

Press `f2`. SyPi releases mouse tracking, holds the screen still, and puts a banner on the bottom
row:

```
 text selection on · screen paused · drag to select, then copy with your terminal · f2 or esc to exit
```

Drag with the mouse, then copy the way you always copy in that terminal.

Four things end the mode:

- `f2` again.
- `escape`.
- Any ordinary character you type. The character still reaches the composer.
- A modal that opens and takes the keyboard.

An escape sequence from the terminal does not end the mode. A focus report or a cursor reply
arrives whenever you click into the window, and handing the mouse back mid-drag would lose the
selection.

`shift+ctrl+s` toggles the mode as well, for keyboards whose function row the operating system
takes. Both keys come from `tui.pointer.textSelection`, so a rebind changes the keys and the banner
together.

## What the mode changes

- The screen holds still. A statusline tick would otherwise rewrite the cells under your selection,
  and terminals drop a selection as soon as those cells change.
- A resize still repaints, and so does `ctrl+z` followed by `fg`.
- Selection covers the whole screen: the transcript, the composer, a modal, and the statusline.
- `escape` leaves the mode and does nothing else. A modal under it stays open, and a running turn
  keeps running.

The banner shortens as the terminal narrows. Its shortest form is `select · f2/esc`, which still
names the way out.

## Drag inside the transcript

Without selection mode, drag three cells or more over the transcript. SyPi paints the selection and
copies it when you release. The bottom line of the selection reports the result:

| Tag             | Meaning                            |
| --------------- | ---------------------------------- |
| `· copied`      | a clipboard channel took the text  |
| `· copy failed` | every clipboard channel refused it |

Right-click to clear the selection. A new press clears it too.

Image rows carry no selectable text, so a drag over one copies nothing.

A press that moves less than three cells opens that transcript row full screen instead. See
[If a transcript row fills the screen](find-your-way-around-the-screen.md#if-a-transcript-row-fills-the-screen).

## Copy the agent's last message

Press `ctrl+x`. SyPi copies the last agent message and says what happened:

| Message                                                                                    | Meaning                                       |
| ------------------------------------------------------------------------------------------ | --------------------------------------------- |
| `copied last agent message to clipboard`                                                   | a native clipboard confirmed the write        |
| `sent last agent message to the terminal clipboard; your terminal may need OSC 52 enabled` | only the OSC 52 escape took it                |
| `no agent messages to copy yet`                                                            | the agent has not replied in this session yet |

Inside the session tree, `ctrl+x` copies the highlighted entry instead.

## Where the text goes

SyPi tries the channels in order and stops at the first that works.

1. The native clipboard, on macOS and Windows. Linux skips this step, because the library behind it
   does not keep ownership of the selection.
2. The platform tool: `pbcopy` on macOS, `clip` on Windows, `termux-clipboard-set`, `wl-copy`,
   `xclip`, or `xsel` on Linux.
3. The OSC 52 escape sequence, which asks the terminal to take the text.

Over SSH or mosh SyPi emits OSC 52 as well as the native write, so the clipboard in front of you
gets the text and not only the one on the remote host.

OSC 52 sends no reply, so SyPi cannot confirm it. `ctrl+x` says so in as many words. A transcript
drag reports `· copied` for any channel that took the text, OSC 52 included.

SyPi drops an OSC 52 payload over 100,000 base64 characters rather than send a sequence that long.
A very large selection can leave the terminal clipboard untouched.

## Use your terminal's own selection

Hold `shift` and drag. SyPi ignores a shift-click on purpose, and most terminals read it as a
native selection over whatever is on screen.

## If nothing reaches the clipboard

Work through these in order.

1. **You are on Linux with no clipboard tool.** Install `wl-clipboard` for Wayland, or `xclip` or
   `xsel` for X11.
2. **You are on a remote host.** The remote machine has no clipboard of its own. Turn on OSC 52 in
   your local terminal, or press `f2` and select with the terminal.
3. **Your terminal ignores OSC 52.** Most terminals need it turned on, under a setting of their
   own. SyPi cannot tell: the sequence has no reply.
4. **The selection is very large.** Copy it in parts, or use
   [Save a session as HTML](save-a-session-as-html.md).

## Next

- [Find your way around the screen](find-your-way-around-the-screen.md) — the bands, the modals, and narrow terminals
- [Keyboard shortcuts](keyboard-shortcuts.md) — every key SyPi listens for
- [Save a session as HTML](save-a-session-as-html.md) — take the whole transcript out at once
