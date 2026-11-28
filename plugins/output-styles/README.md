# Output styles (output-styles)

Switch how the model answers, per session, without editing a prompt. A style is a short instruction added to the model's request; the plugin adds it only while a style other than `default` is active, and nothing else of the conversation changes.

## Built-in styles

| Style         | What it does                                                                                                                                 |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `default`     | The model's own style; nothing is added.                                                                                                     |
| `concise`     | Short answers: the result first, no preamble, no recap.                                                                                      |
| `explanatory` | Explains the reasoning behind choices, with short insights specific to your code base.                                                       |
| `learning`    | Teaches while it works and leaves small `TODO(human)` exercises (2 to 10 lines) in the code for you to fill in, then reviews what you wrote. |
| `reviewer`    | A critical reviewer: findings as `path:line` by severity, a verdict, no changes unless asked.                                                |
| `pair`        | A pair programmer: thinks aloud, small steps, asks at real decision points.                                                                  |
| `plain`       | Plain text only: no Markdown formatting (code stays in fences).                                                                              |

## Using it

- **`/style`** opens a picker: every style with its description, a **Use** button, a **Preview** button and the first lines of the previewed style's instructions. The active style is marked.
- **`/style <name>`** switches this session straight away (`/style default` goes back to the model's own style).
- The pick applies from the next message, belongs to that session and survives a restart. The **status line** shows the active style (hidden for `default` unless you ask for it).

## Your own styles

Put a Markdown file per style in the styles folder (default: the package's data folder, `styles/`; the `stylesFolder` setting points elsewhere):

```markdown
---
name: haiku
description: Answers in three lines of 5-7-5
---

Answer every question as a haiku. Keep code blocks intact.
```

`name` is lowercase letters, digits and dashes (the file name is used when it is missing); `description` is shown in the picker. The body (up to 6000 characters) is the instruction. A file with the name of a built-in replaces it. Files are read on every use, so edits and new files appear without a restart. Files that cannot be used (no instructions, bad name, over 64 KB) are listed at the bottom of the picker; at most 64 files are read.

## Package settings

Settings belong to the profile, so each profile has its own default.

| Setting               | Meaning                                                              | Default              |
| --------------------- | -------------------------------------------------------------------- | -------------------- |
| `defaultStyle`        | The style a session uses until it picks one (`default` adds nothing) | `default`            |
| `stylesFolder`        | Folder of style files                                                | data folder `styles` |
| `hiddenStyles`        | Built-ins left out of the picker (up to 16 names)                    | none                 |
| `statusSegment`       | Show the active style in the status line                             | true                 |
| `showDefaultInStatus` | Show it for the `default` style too                                  | false                |
| `statusFormat`        | Status text: `{glyph} {style}`                                       | `{glyph} {style}`    |
| `glyph`               | The status glyph                                                     | `◆`                  |
| `previewLines`        | Lines of a style's instructions shown as its preview (1-40)          | 8                    |

## Prompt impact

One instruction per model request of about 60 to 260 tokens while a style is active (the `learning` style is the longest); none for `default`. No model calls of its own, no network.
