# Themes

A theme is a JSON file. Every colour the interface paints is a **semantic
role** - `accent`, `error`, `toolDiffAdded`, `syntaxKeyword`, and so on - and a
theme answers each one. Nothing in the interface names a colour, so adding a
theme is authoring, not programming.

## Picking one

```
/theme            # picker, previewing live as you move
/theme synthryn   # apply by name
```

With nothing pinned, the theme is chosen from what your terminal reports: 24-bit
colour when `COLORTERM` says `truecolor` or `24bit`, the 256-colour palette when
`TERM` names it, and the sixteen basic colours otherwise. An unset `COLORTERM`
is treated as "not 24-bit" on purpose - SSH drops it, and a terminal that claims
24-bit and then quantizes it renders a derived palette as something else. The
background family comes from `COLORFGBG`, defaulting to dark.

Set `theme` in your profile to pin one and skip detection entirely.

## What ships

| Theme                                           | For                                                         |
| ----------------------------------------------- | ----------------------------------------------------------- |
| `synthryn`                                      | the default: brand indigo and terracotta on a dark terminal |
| `synthryn-light`                                | the same palette re-solved for a light terminal             |
| `synthryn-contrast` / `synthryn-light-contrast` | wider contrast margins                                      |
| `synthryn-256` / `synthryn-light-256`           | palette indices, for terminals that mangle 24-bit           |
| `synthryn-16` / `synthryn-light-16`             | the sixteen colours a basic terminal owns                   |
| `slate`                                         | cool and low-chroma, dark                                   |
| `parchment`                                     | warm and soft, light                                        |
| `maple` / `maple-256`                           | deep warm ambers on near-black                              |

## Writing your own

Drop a `.json` file into `~/.pi/agent/sypi/themes/`. It is picked up on the next
session and appears in `/theme`. A file you edit there is never overwritten -
bundled themes are seeded only when absent.

```json
{
  "$schema": "https://json-schema.org/draft-07/schema#",
  "name": "midnight",
  "vars": { "ink": "#e6dfd0", "edge": "#49475b" },
  "colors": {
    "text": "ink",
    "border": "edge",
    "accent": "#ff8b68"
  }
}
```

- `vars` is optional: a named colour the roles reference, so a palette is
  written once.
- A colour is a hex value (`#rrggbb`), a palette index (`0`-`255`; `0`-`15` are
  the sixteen your terminal itself defines), a `vars` name, or `""` to leave the
  terminal's own colour alone.
- Every role must be answered. `thinkingMax` is the one exception - it falls
  back to `thinkingXhigh`.

**A theme missing a role does not load.** You get one message naming every role
you left out, and the theme you were using stays. There is no per-role fallback,
because a role that silently defaults renders a warning as ordinary text.

The full role list, with a line describing what each one paints, is in
`extensions/sypi-theme/theme.schema.json`. Point your editor's `$schema` at it
for completion and validation while you write.

## What a shipped theme is held to

Every theme in the shipped set declares the darkest and lightest terminal
background it promises to be readable on, and the test suite holds it to that:

- **Contrast** against both ends of that range - 4.5:1 for text you have to
  read, 3:1 for deliberately quiet text and for glyphs whose colour carries the
  meaning.
- **Colour-blind separation** for the pairs you must tell apart - added versus
  removed, attention versus danger - simulated under protanopia, deuteranopia
  and tritanopia, and required to differ in brightness as well, so the
  distinction survives a monochrome terminal. Hue alone never carries it.
- **Honest degradation** - the pairs are re-checked after the 256-colour
  quantization a terminal will apply, so a palette that only works at 24-bit
  does not ship.

Your own themes are not held to any of this. If you want the same guarantees,
the checks live in `extensions/sypi-theme/audit.ts`.
