> SyPi can create themes for a specific setup.

# Themes

Themes are JSON files that define colors for the TUI.

## Table of Contents

- [Locations](#locations)
- [Installing External Theme Packages](#installing-external-theme-packages)
- [Selecting a Theme](#selecting-a-theme)
- [Creating a Custom Theme](#creating-a-custom-theme)
- [Theme Format](#theme-format)
- [Color Tokens](#color-tokens)
- [Color Values](#color-values)
- [Tips](#tips)

## Locations

SyPi loads themes from:

- Built-in: a dark catalog, with `synthryn` as default
- Global: `~/.sypi/themes/*.json`
- Project: `.sypi/themes/*.json` (only after the project is trusted)
- Packages: declared `themes` entries or extension theme paths
- Settings: `themes` array with files or directories
- CLI: `--theme <path>` (repeatable)

Disable discovery with `--no-themes`.

## Installing External Theme Packages

Install a package from the settings board so the package is persisted and its
themes are available immediately:

1. Open `/settings`.
2. Choose `appearance` and then `theme packages`.
3. Choose `install package`.
4. Enter an `npm:`, `git:`, HTTPS/SSH URL, or local package source.
5. Review the third-party code warning and confirm the install.

Settings installs are user-scoped and reload the resource registry after a
successful install. Remote npm and Git packages may run package installation
scripts and dependencies, even when the theme files themselves are JSON.

Theme packages should declare their theme files in `package.json`:

```json
{
  "name": "@example/sypi-themes",
  "sypi": {
    "themes": ["themes/*.json"]
  }
}
```

The installed themes then appear in the regular theme gallery.

## Selecting a Theme

Select a theme via `/settings` or in `settings.json`:

```json
{
  "theme": "my-theme"
}
```

On first run, SyPi always selects a dark Synthryn palette. Color-depth variants are
selected automatically and are not picker choices.

The dark catalog keeps these identities stable:

`synthryn`, `maple`, `slate`, `dracula`, `one-dark`,
`gruvbox-dark`, `nord`, `tokyo-night`, `catppuccin-mocha`, `rose-pine`,
`solarized-dark`, `monokai`, `github-dark`, and `ayu-mirage`.

## Creating a Custom Theme

1. Create a theme file:

```bash
mkdir -p ~/.sypi/themes
vim ~/.sypi/themes/my-theme.json
```

2. Define the theme with all required colors (see [Color Tokens](#color-tokens)):

```json
{
  "$schema": "./theme-schema.json",
  "name": "my-theme",
  "canvas": "dark",
  "vars": {
    "primary": "#00aaff",
    "secondary": 242
  },
  "colors": {
    "accent": "primary",
    "border": "primary",
    "borderAccent": "#00ffff",
    "borderMuted": "secondary",
    "success": "#00ff00",
    "error": "#ff0000",
    "warning": "#ffff00",
    "muted": "secondary",
    "dim": 240,
    "text": "",
    "thinkingText": "secondary",
    "selectedBg": "#2d2d30",
    "userMessageBg": "#2d2d30",
    "userMessageText": "",
    "customMessageBg": "#2d2d30",
    "customMessageText": "",
    "customMessageLabel": "primary",
    "toolPendingBg": "#2d2d30",
    "toolSuccessBg": "#2d2d30",
    "toolErrorBg": "#2d2d30",
    "toolTitle": "primary",
    "toolOutput": "",
    "mdHeading": "#ffaa00",
    "mdLink": "primary",
    "mdLinkUrl": "secondary",
    "mdCode": "#00ffff",
    "mdCodeBlock": "",
    "mdCodeBlockBorder": "secondary",
    "mdQuote": "secondary",
    "mdQuoteBorder": "secondary",
    "mdHr": "secondary",
    "mdListBullet": "#00ffff",
    "toolDiffAdded": "#00ff00",
    "toolDiffRemoved": "#ff0000",
    "toolDiffContext": "secondary",
    "syntaxComment": "secondary",
    "syntaxKeyword": "primary",
    "syntaxFunction": "#00aaff",
    "syntaxVariable": "#ffaa00",
    "syntaxString": "#00ff00",
    "syntaxNumber": "#ff00ff",
    "syntaxType": "#00aaff",
    "syntaxOperator": "primary",
    "syntaxPunctuation": "secondary",
    "thinkingOff": "secondary",
    "thinkingMinimal": "primary",
    "thinkingLow": "#00aaff",
    "thinkingMedium": "#00ffff",
    "thinkingHigh": "#ff00ff",
    "thinkingXhigh": "#ff0000",
    "thinkingMax": "#ff0088",
    "bashMode": "#ffaa00"
  }
}
```

3. Select the theme via `/settings`.

**Hot reload:** SyPi reloads the active custom theme file after an edit.

## Theme Format

```json
{
	"$schema": "./theme-schema.json",
  "name": "my-theme",
  "vars": {
    "blue": "#0066cc",
    "gray": 242
  },
  "colors": {
    "accent": "blue",
    "muted": "gray",
    "text": "",
    ...
  }
}
```

- `name` is required, must be unique, and must not contain `/`.
- `vars` is optional. Define reusable colors here, then reference them in `colors`.
- `colors` must define all 51 required tokens. `thinkingMax` is optional and falls back to `thinkingXhigh`.

The `$schema` field is optional at runtime. For editor completion, copy the
[published schema](../src/modes/interactive/theme/theme-schema.json) beside
your theme file and keep `"$schema": "./theme-schema.json"`.

## Color Tokens

Every theme must define all 51 required color tokens. `thinkingMax` is optional for compatibility with existing themes; when omitted, it uses `thinkingXhigh`.

### Core UI (11 colors)

| Token          | Purpose                                       |
| -------------- | --------------------------------------------- |
| `accent`       | Primary accent (logo, selected items, cursor) |
| `border`       | Normal borders                                |
| `borderAccent` | Highlighted borders                           |
| `borderMuted`  | Subtle borders (editor)                       |
| `success`      | Success states                                |
| `error`        | Error states                                  |
| `warning`      | Warning states                                |
| `muted`        | Secondary text                                |
| `dim`          | Tertiary text                                 |
| `text`         | Default text (usually `""`)                   |
| `thinkingText` | Thinking block text                           |

### Backgrounds & Content (11 colors)

| Token                | Purpose                      |
| -------------------- | ---------------------------- |
| `selectedBg`         | Selected line background     |
| `userMessageBg`      | User message background      |
| `userMessageText`    | User message text            |
| `customMessageBg`    | Extension message background |
| `customMessageText`  | Extension message text       |
| `customMessageLabel` | Extension message label      |
| `toolPendingBg`      | Tool box (pending)           |
| `toolSuccessBg`      | Tool box (success)           |
| `toolErrorBg`        | Tool box (error)             |
| `toolTitle`          | Tool title                   |
| `toolOutput`         | Tool output text             |

### Markdown (10 colors)

| Token               | Purpose            |
| ------------------- | ------------------ |
| `mdHeading`         | Headings           |
| `mdLink`            | Link text          |
| `mdLinkUrl`         | Link URL           |
| `mdCode`            | Inline code        |
| `mdCodeBlock`       | Code block content |
| `mdCodeBlockBorder` | Code block fences  |
| `mdQuote`           | Blockquote text    |
| `mdQuoteBorder`     | Blockquote border  |
| `mdHr`              | Horizontal rule    |
| `mdListBullet`      | List bullets       |

### Tool Diffs (3 colors)

| Token             | Purpose       |
| ----------------- | ------------- |
| `toolDiffAdded`   | Added lines   |
| `toolDiffRemoved` | Removed lines |
| `toolDiffContext` | Context lines |

### Syntax Highlighting (9 colors)

| Token               | Purpose        |
| ------------------- | -------------- |
| `syntaxComment`     | Comments       |
| `syntaxKeyword`     | Keywords       |
| `syntaxFunction`    | Function names |
| `syntaxVariable`    | Variables      |
| `syntaxString`      | Strings        |
| `syntaxNumber`      | Numbers        |
| `syntaxType`        | Types          |
| `syntaxOperator`    | Operators      |
| `syntaxPunctuation` | Punctuation    |

### Thinking Level Borders (6 required, 1 optional)

Editor border colors indicating thinking level (visual hierarchy from subtle to prominent):

| Token             | Purpose                                                   |
| ----------------- | --------------------------------------------------------- |
| `thinkingOff`     | Thinking off                                              |
| `thinkingMinimal` | Minimal thinking                                          |
| `thinkingLow`     | Low thinking                                              |
| `thinkingMedium`  | Medium thinking                                           |
| `thinkingHigh`    | High thinking                                             |
| `thinkingXhigh`   | Extra high thinking                                       |
| `thinkingMax`     | Maximum thinking; optional, falls back to `thinkingXhigh` |

### Bash Mode (1 color)

| Token      | Purpose                                 |
| ---------- | --------------------------------------- |
| `bashMode` | Editor border in bash mode (`!` prefix) |

### HTML Export (optional)

The `export` section controls colors for the `/session` board's HTML export. If omitted, colors are derived from `userMessageBg`.

```json
{
  "export": {
    "pageBg": "#18181e",
    "cardBg": "#1e1e24",
    "infoBg": "#3c3728"
  }
}
```

## Color Values

Four formats are supported:

| Format    | Example     | Description                           |
| --------- | ----------- | ------------------------------------- |
| Hex       | `"#ff0000"` | 6-digit hex RGB                       |
| 256-color | `39`        | xterm 256-color palette index (0-255) |
| Variable  | `"primary"` | Reference to a `vars` entry           |
| Default   | `""`        | Terminal's default color              |

### 256-Color Palette

- `0-15`: Basic ANSI colors (terminal-dependent)
- `16-231`: 6×6×6 RGB cube (`16 + 36×R + 6×G + B` where R,G,B are 0-5)
- `232-255`: Grayscale ramp

### Terminal Compatibility

SyPi uses authored truecolor palettes where supported. It resolves every
semantic role at 256-color and ANSI-16 depth too; those modes are automatic
terminal capabilities, not separate theme choices. `NO_COLOR` preserves text,
layout, keyboard, and pointer behavior without ANSI colors.

Terminal surfaces share one continuous background. Keep all terminal-facing
background roles (`selectedBg`, message backgrounds, and tool backgrounds)
bound to the same palette token; semantic role names remain required so
components do not invent private colors.

Check truecolor support:

```bash
echo $COLORTERM  # Should output "truecolor" or "24bit"
```

## Tips

**Dark canvas:** Use bright, saturated colors with higher contrast. The canvas is
owned by SyPi, so terminal background hints never switch the interface to white.

**Color harmony:** Start with an original palette, define it in `vars`, and reference consistently.

**Testing:** Check your theme with different message types, tool states, markdown content, and long wrapped text.

**VS Code:** Set `terminal.integrated.minimumContrastRatio` to `1` for accurate colors.

## Examples

See the built-in themes:

- [synthryn.json](../src/modes/interactive/theme/synthryn.json)
