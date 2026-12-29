# Themes

A theme is a set of design tokens: colour roles, type, spacing, radius, elevation, motion and
icons. The interface draws colour only through token classes (`bg-canvas`, `bg-surface`,
`text-ink`, `text-subtle`, `text-primary`, `border-border`...) and takes spacing, radius, type and
icons from the active theme, so a theme changes the whole interface at once.

## Built-in themes

Sixty-nine themes ship with the client, 37 dark, 31 light and `terminal`, which follows your
terminal. Every one passes the contrast audit
(text roles at WCAG AA on canvas, surface and raised; layers at least a visible step apart; the
focus ring at 3:1). `synthryn` (Synthryn Dark) is the default.

**Dark:** Synthryn Dark (`synthryn`), Midnight (`midnight`), Monochrome (`mono`), Forest (`forest`), Ember (`ember`), Slate (`slate`), GitHub Dark (`github-dark`), Nord (`nord`), Catppuccin Mocha (`catppuccin-mocha`), Tokyo Night (`tokyo-night`), Gruvbox Dark (`gruvbox-dark`), Rosé Pine (`rose-pine`), Dracula (`dracula`), Solarized Dark (`solarized-dark`), One Dark (`one-dark`), Kanagawa Wave (`kanagawa-wave`), Everforest Dark (`everforest-dark`), Ayu Mirage (`ayu-mirage`), Monokai (`monokai`), Nightfox (`nightfox`), Material Palenight (`material-palenight`), Obsidian (`obsidian`), Plum Dusk (`plum-dusk`), Catppuccin Macchiato (`catppuccin-macchiato`), Catppuccin Frappé (`catppuccin-frappe`), Tokyo Night Storm (`tokyo-night-storm`), Rosé Pine Moon (`rose-pine-moon`), Kanagawa Dragon (`kanagawa-dragon`), GitHub Dark Dimmed (`github-dark-dimmed`), Monokai Pro (`monokai-pro`), Ayu Dark (`ayu-dark`), Material (`material`), Night Owl (`night-owl`), Poimandres (`poimandres`), Synthwave '84 (`synthwave-84`), High Contrast Dark (`high-contrast-dark`), Colorblind Safe Dark (`colorblind-safe-dark`).

**Light:** Synthryn Paper (`paper`), GitHub Light (`github-light`), Catppuccin Latte (`catppuccin-latte`), Tokyo Night Day (`tokyo-night-day`), Gruvbox Light (`gruvbox-light`), Rosé Pine Dawn (`rose-pine-dawn`), Solarized Light (`solarized-light`), One Light (`one-light`), Kanagawa Lotus (`kanagawa-lotus`), Everforest Light (`everforest-light`), Monochrome Light (`mono-light`), Harbor (`harbor`), Indigo Paper (`indigo-paper`), High Contrast Light (`high-contrast-light`), Daylight (`daylight`), Sand Dune (`sand-dune`), Mint Cream (`mint-cream`), Lavender Mist (`lavender-mist`), Rose Quartz (`rose-quartz`), Sky Glass (`sky-glass`), Lagoon (`lagoon`), Citrus (`citrus`), High Contrast Cream (`high-contrast-cream`), Colorblind Safe Light (`colorblind-safe-light`), Apricot (`apricot`), Dayfox (`dayfox`), Ayu Light (`ayu-light`), Material Lighter (`material-lighter`), Light Owl (`light-owl`), Monokai Pro Light (`monokai-pro-light`), Dracula Alucard (`dracula-alucard`).

**Terminal** (`terminal`) is made from your terminal's own background, text and ANSI colours, each
moved only as far as it takes to stay readable. It looks like Synthryn Dark until the terminal
answers, and stays so where the terminal does not tell its background. It needs a SyTUI that can ask
the terminal for its colours. Where the installed one cannot, as with the one SyPi pins today, the
theme always looks like Synthryn Dark, the picker says so, and `theme.auto` cannot follow the
terminal (the system appearance below still works).

The palettes beyond the first seven are parsed the first time a list of themes is needed, so a
start does not pay for them. Colour palettes that recreate another project's are written from
that project's published colour values.

Switch with Ctrl+T (`keys.themeNext`, next theme in the list), the `/theme <id>` command, the
palette entry **Switch theme**, the theme picker on the settings page, `theme.id` in a settings
file, or `--theme <id>` for one launch. The status line shows the active theme name (segment
`theme`).

## Your own themes

Put one JSON file per theme in `<home>/themes/` (`theme.directory` moves the folder; it is read at
start). A theme that states only what differs can `extends` another theme; a user theme with a
built-in id replaces that built-in, unless it also `extends` its own id, which lays its tokens over
the built-in instead (what editing a built-in saves).

```json
{
  "id": "dusk",
  "name": "Dusk",
  "extends": "midnight",
  "colors": { "accent": "#e0a458", "canvas": "#14151b" },
  "icons": { "prompt": ">" },
  "motion": { "standard": 0 }
}
```

Fields (anything else is refused, with the file name in the message):

| Field             | Content                                                                                                                                                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`              | Lowercase letters, digits and dashes                                                                                                                                                   |
| `name`            | Display name                                                                                                                                                                           |
| `extends`         | Id of the theme to start from                                                                                                                                                          |
| `scheme`          | `"dark"` or `"light"`; guessed from the canvas when omitted                                                                                                                            |
| `colors`          | `#rrggbb` or `#rrggbbaa` per role (below)                                                                                                                                              |
| `typography`      | Class names: `chrome`, `body`, `title`, `strong`, `mono`, `headline`, `callout`, `footnote`, `caption`                                                                                 |
| `spacing`         | `comfortable`, `default` and `compact`, each with `gap`, `pad`, `padCard` and the row heights `rowNav`, `rowMenu`, `controlRows`                                                       |
| `radius`          | CSS lengths (`0.5rem`, `12px`): `control` (fields, rows, nested blocks), `card`, `dialog`, `pill` (buttons, chips)                                                                     |
| `componentRadius` | Optional CSS lengths that split a kind off its base radius: `button`, `chip`, `tooltip`, `field`, `row`, `block`, `bubble`. Each follows its base radius until stated                  |
| `space`           | CSS lengths of the spacing scale: `col1` to `col4` (a column is `0.5rem`), `row1`, `row2` (a row is `1rem`). Views ask for cells, so changing one step resizes everything that uses it |
| `componentSpace`  | CSS lengths that split a kind off the scale: `buttonX`, `buttonCompactX`, `buttonY`, `chipX`, `fieldX`, `fieldY`. Each follows its step of `space` until stated                        |
| `modal`           | Standard modal widths: `sm`, `md`, `lg`, `xl` in `ch` (columns), and `full` (`100%`, used on phones and narrow windows). A dialog gets the smallest that holds what it asked for       |
| `elevation`       | `card`, `popover`, `modal`                                                                                                                                                             |
| `motion`          | Milliseconds (0 turns a transition off): `micro` (a press), `standard` (a panel), `large` (a page); each is then scaled by `ui.motionScale`                                            |
| `icons`           | Glyphs: `gem`, `session`, `user`, `assistant`, `tool`, `success`, `warning`, `danger`, `info`, `prompt`                                                                                |

Colour roles: `canvas`, `surface`, `raised`, `ink`, `subtle`, `border`, `accent`, `onAccent`,
`focus`, `mist`, `scrim`, `placeholder`, `success`, `warning`, `danger`, `info`, `successSoft`, `warningSoft`,
`dangerSoft`, `infoSoft`. The `accent` role is the brand colour; its classes are named `primary`
(`text-primary`, `bg-primary`), because `accent` in a class is the selected and pressed fill (the
`selected` role). `placeholder` is the hint text of an empty field, dimmer than typed text
(`ink`) and no stronger than it needs to be, kept at 4.5:1 on every surface. `scrim` dims the page behind a modal; its alpha is the dimming
(`#00000047` on a dark theme, the theme's `ink` at 10% on a light one). A theme (or its `extends` chain) must author `canvas`, `surface` and
`accent`; every other role is derived so that role pairs keep their contrast, and an authored
role is never altered. Text roles are audited against WCAG AA (4.5:1); a theme that misses is
still loaded and the finding is reported at start (`theme <id>: ...`) on stderr. A file that
cannot be parsed is skipped and reported the same way; the other themes keep working.

## Picking and editing themes

**Settings > Appearance > Themes and appearance** (Alt+T while Settings is open; in the conversation
Alt+T folds the todo list) lists the themes in a Dark and a Light
group. Type to search by name or id, Up and Down preview the theme under the cursor on the whole
interface (nothing is kept until Enter), and Left and Right change the options below the list
(density, ASCII mode, high contrast). The row says `selected` for the staged theme, `edited` for a
built-in you changed and `yours` for a theme you made.

Any theme edits in the theme studio: **Edit theme** (Alt+Shift+I) opens the theme under the cursor.
Editing a built-in saves your copy as `<themes folder>/<id>.json` with the built-in's own id and
`"extends"` set to that id; the file holds only the tokens you changed, so the rest keeps following
the built-in, and the picker marks the theme `edited`. **Reset to built-in** in the studio (press
twice) deletes the file. **New theme** (Ctrl+N), or **Duplicate** in the studio, starts a theme of
your own from the colours at hand; give it a name and Save. **Delete** removes one of your own.

## Follow light and dark

`theme.auto` (off by default) shows `theme.dark` in dark mode and `theme.light` in light mode and
switches while the app runs; the defaults are Synthryn Dark and GitHub Light. Your chosen
`theme.id` is not changed: turning `theme.auto` off returns to it. A theme you pick by hand
(Ctrl+T, `/theme`) stays until the appearance next changes.

Where the appearance comes from:

- **The terminal,** where it reports its background colour and the installed SyTUI passes that on:
  followed as it changes, on every system, and ahead of the two below.
- **macOS otherwise:** the system appearance, read with `defaults read -g AppleInterfaceStyle` every five
  seconds (no shell, one short process). A terminal that does not report its
  background is assumed to match.
- **Elsewhere otherwise:** the terminal's `COLORFGBG` variable, read once at start; terminals that do not set
  it leave the theme as chosen. The scheme cannot change while the app runs.

A `theme.dark` or `theme.light` that names no theme is reported on stderr and ignored.

## Theme studio

`/theme studio` (also `/studio`, the palette entry **Theme studio**, and the button on Settings >
Appearance) starts a new theme from the current one; the picker above edits a theme in place. The
studio edits the design tokens with a live preview: a sample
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
  saved theme without a restart; reopening the studio on a saved theme edits it in place. A new
  theme with a built-in id, or the id of another saved theme, is refused. **Delete** removes the
  saved file (press twice); on an edited built-in it reads **Reset to built-in**.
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

`layout.density` (`comfortable`, `compact` or `default`) picks which spacing set applies; a touch
window keeps the comfortable row heights. The theme editor on
the settings page previews a theme before you keep it.

## Icon packs

`appearance.icons` picks the pack every glyph is drawn from: `unicode` (default), `nerd-font`
(needs a patched font), `ascii`, `emoji`, `minimal`, `outline`, `heavy`, `tags`, or a pack you add as
`<themes folder>/icons/<id>.json` (`{ "id", "name", "icons": { ... } }`). `outline` (open shapes
for unfinished states), `heavy` (solid marks for small or low-resolution displays) and `tags`
(letters in brackets for tools and files, no symbol font) ship with the client. A pack covers theme icons (`success`), glyph settings by path (`todos.glyphs.done`,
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

| Setting                    | Effect                                                                                                                       |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `appearance.ascii`         | Every glyph (icons, markers, separators, spinners) is drawn in plain ASCII                                                   |
| `appearance.asciiMap`      | The ASCII replacement per character                                                                                          |
| `appearance.asciiFallback` | What a character without a replacement becomes (default `?`)                                                                 |
| `appearance.highContrast`  | Text, accent and status colours reach `appearance.contrastRatio` (WCAG, default 7)                                           |
| `appearance.colorVision`   | `deuteranopia`, `protanopia` or `tritanopia` moves success, danger, warning and info to hues that stay apart (default `off`) |

`appearance.colorVision` works on any theme, built-in or your own, and its status colours keep at
least 3:1 against the canvas and surface. For red-green vision (deuteranopia, protanopia) success is
blue and danger orange (dark themes) or deep crimson (light themes), so diff additions and removals
differ in hue and in lightness; tritanopia keeps green and red and moves warning to orange and info
to violet. The shifts are approximate; the Colorblind Safe themes remain available. High contrast
is applied after it.

## Brand gem

The header shows the brand gem: drawn as a picture where the terminal supports graphics, and as
the theme's `gem` icon elsewhere. `gem.mark` (`gem`, `none`, `glyph` or `image`, with `gem.image`), `gem.rows`, `gem.glyph` (the cell-route glyph,
empty uses the theme icon) and `gem.seam` (facet seam colour) control it.

## Diagrams

Diagrams (Mermaid, Graphviz, PlantUML, SVG) are drawn with the theme's colours, moved just far enough that text reaches 4.5:1 contrast on the canvas and fills and lines (`subtle`, `accent`, `border`) reach 3:1. Hex colours a Mermaid `style`, `classDef` or `linkStyle` line sets are held to the same limits. Diagram `%%{ }%%` directives that could recolour or reconfigure the renderer are refused.
