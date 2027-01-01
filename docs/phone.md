# Phone and tablet over SSH

Run SyPi on your computer or server, connect to it with an SSH app on the phone, and start `sypi`
there. SyPi has no phone app and opens nothing to the network for this.

## What has been checked

**No phone or tablet has been used.** The notes below come from reading the source and documents of
the SSH apps and, for Termux, from running its terminal emulator code on a computer.

| App                    | What is known                                                                                                                            |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Termux (Android)       | Taps and swipes do not reach this version of SyPi: a tap does nothing, and a swipe types Up or Down, which can bring an old prompt back. |
| a-Shell (iOS)          | Source reading: a tap is a click and a one-finger swipe scrolls. Its key row has Ctrl, but no Alt or Shift was found.                    |
| Blink (iOS)            | Source reading: a tap is a click and a two-finger swipe scrolls.                                                                         |
| Termius (iOS, Android) | Documents only: mouse clicks are supported, but that a finger tap sends one is a guess. Two quick taps send Tab, so do not rely on them. |

## Keys that help

- **New line:** Ctrl+J. Shift+Enter needs a Shift key and a terminal that reports it.
- **Permission requests:** Alt+O allows once, Ctrl+G always allows, Ctrl+X denies. Without an Alt
  key, use the buttons.
- **Context menu:** Shift+F10.

## A key row for Termux

Termux has no Shift or function keys in its key row by default. Put this in
`~/.termux/termux.properties`, then run `termux-reload-settings`
([Termux's page on the key row](https://wiki.termux.com/wiki/Touch_Keyboard)):

```properties
extra-keys = [ \
  ['ESC','TAB','CTRL','ALT','SHIFT','UP','PGUP','PGDN'], \
  ['F1','F6','F8','F10','ENTER','LEFT','DOWN','RIGHT'] \
]
```

F1 lists the hotkeys, F6 moves to the next region, F8 reconnects to a lost runtime and Shift+F10 opens
the context menu.

## Tapping

Turn on **Touch** in Settings (`ui.touch`) where taps do reach SyPi. It makes tap targets large,
keeps the newest reply's action bar in view, and puts a button on each tool card (each tool line in
Minimal mode) that opens its
context menu. The command palette and the attachment menu have a close button. See
[small screens](responsive.md) for the rest.
