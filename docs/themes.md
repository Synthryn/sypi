# Themes

A theme is a set of design tokens: colour roles, type, spacing, radius, elevation, motion and
icons. The interface draws colour only through token classes (`bg-canvas`, `bg-surface`,
`text-ink`, `text-subtle`, `text-accent`, `border-border`...) and takes spacing, radius, type and
icons from the active theme, so a theme changes the whole interface at once.

## Built-in themes

| Id         | Name           | Scheme | Notes                     |
| ---------- | -------------- | ------ | ------------------------- |
| `synthryn` | Synthryn Dark  | dark   | The default               |
| `paper`    | Synthryn Paper | light  | Extends `synthryn`        |
| `midnight` | Midnight       | dark   | Blue-violet accent        |
| `mono`     | Monochrome     | dark   | Grey accent               |
| `forest`   | Forest         | dark   | Green canvas, warm accent |
| `ember`    | Ember          | dark   | Warm canvas               |
| `slate`    | Slate          | dark   | Blue-grey canvas          |

Switch with Ctrl+T (`keys.themeNext`, next theme in the list), the `/theme <id>` command, the
palette entry **Switch theme**, the theme editor on the settings page, `theme.id` in a settings
file, or `--theme <id>` for one launch. The status line shows the active theme name (segment
`theme`).

## Your own themes

Put one JSON file per theme in `<home>/themes/` (`theme.directory` moves the folder; it is read at
start). A theme that states only what differs can `extends` another theme; a user theme with a
built-in id replaces that built-in.

```json
{
  "id": "dusk",
  "name": "Dusk",
  "extends": "midnight",
  "colors": { "accent": "#e0a458", "canvas": "#14151b" },
  "icons": { "prompt": ">" },
  "motion": { "message": 0 }
}
```

Fields (anything else is refused, with the file name in the message):

| Field        | Content                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------- |
| `id`         | Lowercase letters, digits and dashes                                                                    |
| `name`       | Display name                                                                                            |
| `extends`    | Id of the theme to start from                                                                           |
| `scheme`     | `"dark"` or `"light"`; guessed from the canvas when omitted                                             |
| `colors`     | `#rrggbb` or `#rrggbbaa` per role (below)                                                               |
| `typography` | Class names: `chrome`, `body`, `title`, `strong`, `mono`                                                |
| `spacing`    | `comfortable` and `compact`, each with `gap`, `pad`, `padCard`                                          |
| `radius`     | `control`, `card`, `dialog`                                                                             |
| `elevation`  | `card`, `popover`, `modal`                                                                              |
| `motion`     | Milliseconds (0 turns a transition off): `message`, `card`, `popover`, `drawer`                         |
| `icons`      | Glyphs: `gem`, `session`, `user`, `assistant`, `tool`, `success`, `warning`, `danger`, `info`, `prompt` |

Colour roles: `canvas`, `surface`, `raised`, `ink`, `subtle`, `border`, `accent`, `onAccent`,
`focus`, `mist`, `success`, `warning`, `danger`, `info`, `successSoft`, `warningSoft`,
`dangerSoft`, `infoSoft`. A theme (or its `extends` chain) must author `canvas`, `surface` and
`accent`; every other role is derived so that role pairs keep their contrast, and an authored
role is never altered. Text roles are audited against WCAG AA (4.5:1); a theme that misses is
still loaded and the finding is reported at start (`theme <id>: ...`) on stderr. A file that
cannot be parsed is skipped and reported the same way; the other themes keep working.

## Overrides without a file

`theme.overrides` lays tokens over the active theme from any settings layer, with the same fields
as a theme minus `id` and `name`:

```toml
[theme.overrides.colors]
accent = "#ff8800"

[theme.overrides.icons]
prompt = ">"
```

`layout.density` (`comfortable` or `compact`) picks which spacing set applies. The theme editor on
the settings page previews a theme before you keep it.

## Accessibility modes

| Setting                    | Effect                                                                             |
| -------------------------- | ---------------------------------------------------------------------------------- |
| `appearance.ascii`         | Every glyph (icons, markers, separators, spinners) is drawn in plain ASCII         |
| `appearance.asciiMap`      | The ASCII replacement per character                                                |
| `appearance.asciiFallback` | What a character without a replacement becomes (default `?`)                       |
| `appearance.highContrast`  | Text, accent and status colours reach `appearance.contrastRatio` (WCAG, default 7) |

## Brand gem

The header shows the brand gem: drawn as a picture where the terminal supports graphics, and as
the theme's `gem` icon elsewhere. `gem.enabled`, `gem.rows`, `gem.glyph` (the cell-route glyph,
empty uses the theme icon) and `gem.seam` (facet seam colour) control it.
