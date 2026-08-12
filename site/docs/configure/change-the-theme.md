# Change the theme

Pick the colours SyPi paints with, pin one so it stops guessing, or write your own.

```
/settings appearance
```

Press `enter` on the theme row and pick a theme.

Apply one directly by name:

```
/theme slate
```

```
theme: applied slate
```

## Dark catalog

The dark catalog keeps `synthryn` as the default and gives each identity a recognizable palette
voice. All of them stay on the shared dark canvas; the editor, messages, tools, diffs, markdown, and
syntax change with the identity without ever turning the screen white.

| Identity            | What it looks like                         |
| ------------------- | ------------------------------------------ |
| `synthryn`          | the default Synthryn indigo and terracotta |
| `synthryn-contrast` | a higher-contrast Synthryn palette         |
| `maple`             | deep warm ambers                           |
| `slate`             | cool, low-chroma blue-gray                 |
| `dracula`           | saturated purple, pink, and cyan           |
| `one-dark`          | balanced editor-style blue, gold, and red  |
| `gruvbox-dark`      | earthy ochres, greens, and reds            |
| `nord`              | restrained arctic blue-gray                |
| `tokyo-night`       | electric blue and violet                   |
| `catppuccin-mocha`  | soft pastel accents on espresso            |
| `rose-pine`         | muted pine green, rose, and gold           |
| `solarized-dark`    | classic teal, blue, and yellow             |
| `monokai`           | neon green, pink, and yellow               |
| `github-dark`       | familiar cool blue-gray contrast           |
| `ayu-mirage`        | warm orange against deep blue              |

`synthryn` is the default. 256-colour and 16-colour variants are selected automatically when the
terminal cannot carry the full palette.

## Pin a theme

Set `theme` in `settings.json` to apply it on every session start:

```json
{
  "theme": "slate"
}
```

A profile can pin its own instead:

```json
{
  "theme": "maple"
}
```

Pinning stops the detection below from running.

## How SyPi picks a theme when nothing is pinned

SyPi reads terminal colour capability and keeps the canvas dark regardless of the terminal's own
background hint.

| What it sees                          | What it uses             |
| ------------------------------------- | ------------------------ |
| `COLORTERM` is `truecolor` or `24bit` | the 24-bit rendering     |
| `TERM` contains `256color`            | the 256-colour rendering |
| anything else                         | the 16-colour rendering  |
| `COLORFGBG` reports any background    | the dark rendering       |
| `COLORFGBG` is unset                  | the dark rendering       |

An unset `COLORTERM` is read as "not 24-bit" on purpose. SSH drops the variable, and a terminal that
claims 24-bit and then quantises it renders a derived palette as something else.

## Write your own theme

Every colour SyPi paints is a **role**: `accent`, `error`, `toolDiffAdded`,
`syntaxKeyword`, and 48 more. A theme answers each role. Nothing in the
interface names a colour, so writing a theme is authoring rather than
programming.

Drop a `.json` file into `~/.sypi/themes/`:

```json
{
  "$schema": "https://json-schema.org/draft-07/schema#",
  "name": "midnight",
  "canvas": "dark",
  "vars": { "ink": "#e6dfd0", "edge": "#49475b" },
  "colors": {
    "text": "ink",
    "border": "edge",
    "accent": "#ff8b68"
  }
}
```

The file is picked up on the next session.

A colour takes one of four forms:

| Form          | Example   | Meaning                                                         |
| ------------- | --------- | --------------------------------------------------------------- |
| hex           | `#ff8b68` | that exact colour                                               |
| palette index | `42`      | index `0`–`255`; `0`–`15` are the sixteen your terminal defines |
| `vars` name   | `ink`     | the value you declared under `vars`                             |
| empty string  | `""`      | leave the terminal's own colour alone                           |

`vars` is optional. Use it to write a palette once and reference it from several roles.

**A theme missing a role does not load.** SyPi names every role you left out and keeps the theme you
were using. There is no per-role fallback, because a role that silently defaults renders a
destructive-action warning as ordinary text. `thinkingMax` is the one role with a fallback: it takes
`thinkingXhigh`.

The full role list is in `packages/extensions/core/sypi-theme/theme.schema.json` in the repository.
Point your editor's `$schema` at it for completion while you write.

## What a shipped theme is held to

Every theme in the shipped set declares the single dark canvas it is readable on, and the test suite
holds it to that:

- **Contrast** against both ends of that range: 4.5:1 for readable text, 3:1 for
  deliberately quiet text and for glyphs whose colour carries the meaning.
- **Colour-blind separation** for the pairs you must tell apart, such as added against removed, and
  attention against danger. Each pair is simulated under protanopia, deuteranopia and tritanopia,
  and must differ in brightness as well, so the distinction survives a monochrome terminal.
- **Honest degradation:** each pair is re-checked after the 256-colour quantisation a terminal
  applies, so a palette that only works at 24-bit does not ship.

Your own themes are held to none of this. The checks live in
`packages/extensions/core/sypi-theme/audit.ts`.

## If a theme will not load

```
theme: "midnight" did not load (missing roles: mdCode, syntaxString) - pick another with /theme
```

Answer the named roles and try again. SyPi keeps the theme you were using in the meantime.

A theme that fails while SyPi loads the collection is reported on its own line:

```
theme: "midnight" did not load - unexpected token at line 12
```

## If the colours look flat

Your terminal reported less than it can do. Read what it advertises:

```bash
printf '%s %s\n' "$TERM" "${COLORTERM:-unset}"
```

Export the variable in a remote shell to correct it:

```bash
export COLORTERM=truecolor
```

## If SyPi cannot write the theme files

```
theme: could not seed synthryn, slate - check disk permissions
```

SyPi seeds each theme only when the file is absent, so a theme you edited is never overwritten. A
seeding failure means it could not write `~/.sypi/themes/`.

## Next

- [The terminal looks wrong](../fix/the-terminal-looks-wrong.md): images, links, motion, and spacing
- [Change a setting](change-a-setting.md): the `theme` key and where it lives
- [Settings fields](../reference/settings-fields.md): every key `settings.json` accepts
