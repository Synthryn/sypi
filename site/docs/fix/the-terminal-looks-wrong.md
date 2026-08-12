# The terminal looks wrong

Fix flat colours, missing images, dead keys, and spacing you cannot read.

Start with what your terminal advertises about itself. SyPi reads these three variables and nothing else to decide what it may draw.

```bash
printf '%s %s %s\n' "$TERM" "${COLORTERM:-unset}" "${TERM_PROGRAM:-unset}"
```

```
tmux-256color truecolor tmux
```

## Why the colours look flat

SyPi picks a colour depth from the environment:

| What it sees                             | Depth it uses |
| ---------------------------------------- | ------------- |
| `COLORTERM` is `truecolor` or `24bit`    | 24-bit        |
| `TERM` ends in `-direct`                 | 24-bit        |
| `TERM` contains `256color`               | 256 colours   |
| anything else, including an empty `TERM` | 16 colours    |

Nothing else is consulted. SSH drops `COLORTERM`, so a remote shell often falls back a step even when the terminal in front of you can do more.

Export the variable in the remote shell to correct it:

```bash
export COLORTERM=truecolor
```

Without a theme pinned in your profile, SyPi also guesses light or dark from `COLORFGBG`. It guesses dark when the variable is absent. Pin a theme to stop it guessing — see [Change the theme](../configure/change-the-theme.md).

## Why images do not show

SyPi draws inline images only where it recognises a protocol:

| Terminal                                        | Image protocol       |
| ----------------------------------------------- | -------------------- |
| Kitty, Ghostty, WezTerm, Warp                   | Kitty graphics       |
| iTerm2                                          | iTerm2 inline images |
| a terminal whose `TERM` contains `sixel`        | sixel                |
| Windows Terminal, VS Code, Alacritty, JetBrains | none                 |
| anything unrecognised                           | none                 |

Under tmux or screen images are off whatever the outer terminal can do, because the protocols are unreliable there. Detach from the multiplexer to see them.

Two settings control the rest:

| Setting                    | Default | What it does                                 |
| -------------------------- | ------- | -------------------------------------------- |
| `terminal.showImages`      | `true`  | draws images when the terminal supports them |
| `terminal.imageWidthCells` | `60`    | the preferred image width, in terminal cells |

`images.blockImages` is separate. It defaults to `false`; set it to `true` to stop SyPi sending any image to a provider.

## Why links show as plain text

SyPi emits terminal hyperlinks only where it has positively identified a terminal that renders them. An unrecognised terminal gets the plain `text (url)` form instead, because a terminal that swallows the escape would otherwise eat the URL.

Under tmux, SyPi asks tmux whether the attached client forwards hyperlinks, and keeps them only when it says yes. Under screen they are always off.

## Why shift+enter does nothing under tmux

tmux has to be set up for modified keys. SyPi asks tmux at start and raises a startup diagnostic when the answer is wrong.

```
tmux extended-keys is off. Modified Enter keys may not work. Add `set -g extended-keys on` to ~/.tmux.conf and restart tmux.
```

On tmux 3.5 or later, SyPi also recommends CSI-u when the format still uses the xterm fallback:

```
tmux extended-keys-format is xterm. SyPi works best with csi-u on tmux 3.5 or later. Add `set -g extended-keys-format csi-u` to ~/.tmux.conf and restart tmux.
```

Add both lines, then restart the tmux server:

```bash
tmux kill-server
```

With tmux 3.2 through 3.4, set only `extended-keys on`. SyPi supports that version range's xterm `modifyOtherKeys` format and does not recommend an unavailable CSI-u option.

SyPi raises nothing when it cannot reach tmux to ask, so no warning is not proof the setup is right.

## Turn the motion down

Set `ui.motion` in `settings.json` to `full`, `reduced`, or `none`. The default is `full`.

Two environment variables override the setting for one run. `NO_MOTION` set to anything except an empty string or `0` forces `none`. `SYPI_MOTION` takes the same three values as the setting.

```bash
NO_MOTION=1 sypi
```

## Keep the canvas dark

Set `ui.appearance` in `settings.json` to `dark`. SyPi keeps every semantic
surface on the same near-black canvas; choose a different palette identity in
`/settings` instead.

## Change the spacing

| Setting                    | Default    | What it changes                                                           |
| -------------------------- | ---------- | ------------------------------------------------------------------------- |
| `outputPad`                | `1`        | horizontal padding on message output; `0` or `1`                          |
| `editorPaddingX`           | `0`        | horizontal padding inside the input editor                                |
| `autocompleteMaxVisible`   | `5`        | rows the autocomplete list shows                                          |
| `markdown.codeBlockIndent` | two spaces | indent in front of a rendered code block                                  |
| `showHardwareCursor`       | —          | shows the terminal cursor while SyPi still positions it for input methods |

## If old rows stay on screen after the window shrinks

Set `terminal.clearOnShrink` to `true`. It defaults to `false`, which leaves the rows a shrinking view no longer covers.

## If your terminal shows no progress in its tab

Set `terminal.showTerminalProgress` to `true`. SyPi then emits terminal progress reports. It defaults to `false`.

## Next

- [Change the theme](../configure/change-the-theme.md) — pick a theme, or pin one so SyPi stops guessing.
- [Change a setting](../configure/change-a-setting.md) — where the two `settings.json` files are, and what else is in them.
- [Keyboard shortcuts](../session/keyboard-shortcuts.md) — every key SyPi listens for.
