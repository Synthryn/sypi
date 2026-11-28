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

## Theme studio

`/theme studio` (also `/studio`, the palette entry **Theme studio**, and the button on Settings >
Appearance) edits the design tokens of the current theme with a live preview: a sample
conversation, a tool card, a diff, highlighted code, buttons and the whole palette drawn in the
colours being edited.

- **Tokens** are grouped as Surface, Text, Accent, Status, Syntax and Diff. Syntax and Diff list
  the roles code highlighting and changed rows are drawn with, so their entries edit the same
  tokens (`accent` paints keywords, `focus` strings, `danger` numbers, `subtle` comments;
  `successSoft` and `dangerSoft` tint added and removed rows). Each row says whether the token is
  derived from the others or set by the theme (`•`) and flags a token in a pair below AA (`!`).
- **Colours** are typed as `#rrggbb` (or `#rrggbbaa`; applies as you type) or the `#rgb` shorthand
  (applies on Enter), or nudged: Page Up / Page Down lighten and darken by `studio.nudge`
  percent, Ctrl+Left / Ctrl+Right turn the hue by `studio.hueStep` degrees. Ctrl+R returns a token
  to what its base gives; a token left alone keeps following the others.
- **Contrast** of the selected token against every text pair it sits in is listed with its ratio;
  the header counts the pairs below AA (the same audit as the start-up check above).
- **From accent** derives backgrounds, text, borders and focus from the accent colour; **Scheme**
  flips between a dark and a light palette and derives again.
- **Save** (Ctrl+S) writes `<themes folder>/<id>.json` with `extends` set to the theme you began
  from and only the tokens you set. The live catalog reloads the file and the app switches to the
  saved theme without a restart; reopening the studio on a saved theme edits it in place. A
  built-in id, or the id of another saved theme, is refused. **Delete** removes the saved file
  (press twice).
- **Export** writes a self-contained theme file (all colour roles, no `extends`) to the path in the
  File field (default `<home>/theme-exports/<id>.json`, `studio.exportDirectory`); **Import** loads
  such a file into the editor, and Save keeps it.
- With `studio.applyLive` on, the whole app is drawn in the colours as they change; closing the
  studio without saving puts them back. Off (the default) shows edits in the preview only.

Every label, the sample content, the sizes and the stacking width are `studio.*` settings.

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

## Icon packs

`appearance.icons` picks the pack every glyph is drawn from: `unicode` (default), `nerd-font`
(needs a patched font), `ascii`, `emoji`, `minimal`, or a pack a package adds as
`<themes folder>/icons/<id>.json` (`{ "id", "name", "icons": { ... } }`; the optional theme pack
ships three). A pack covers theme icons (`success`), glyph settings by path (`todos.glyphs.done`,
`jobs.glyphs.running`, `tools.icons.bash`, `center.iconRun`...) and file glyphs for `@` mentions
(`file`, `folder`, `skill`, `fileCode`, `fileImage`...). A glyph the pack lacks is drawn in unicode;
a glyph you set in its own setting is kept; `appearance.iconOverrides` sets single glyphs by name
over any pack.

```toml
[appearance]
icons = "nerd-font"

[appearance.iconOverrides]
"todos.glyphs.done" = "ok"
folder = "/"
```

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
