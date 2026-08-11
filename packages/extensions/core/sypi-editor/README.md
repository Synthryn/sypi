# sypi-editor

Redraws SyPi's prompt input as a **rounded box** (`╭─╮` / `╰─╯`) with a
prompt prefix (`› `) and theme-driven interior background. It subclasses the
host's `CustomEditor` and registers the subclass through
`ctx.ui.setEditorComponent` at `session_start`.

The renderer wraps the base editor's lines, restores the interior background
after each SGR reset, draws the prompt on the first row, indents continuation
rows, and places autocomplete below the box. Each line is clamped to terminal
width. An over-wide row is truncated instead of crashing the renderer.

Both host APIs are **feature-detected**. The `CustomEditor` class uses an
extension-API namespace probe because a missing named export resolves to
`undefined` under jiti. `setEditorComponent` uses a `typeof` check. If either
API is absent, the extension emits one startup diagnostic and no-ops. It only
touches an interactive TUI, never a json/rpc/headless subagent session.

A repeated long terminal paste within a short window is also handled. The
first paste keeps the host's collapsed marker. An identical second paste
expands it in place. Short, changed, expired, and unsupported inputs pass
through unchanged. The extension registers no model-facing tool and writes no
state.

## Install

This package is **opt-in**: it is not part of the default extension set. Install it explicitly to replace the composer with the boxed input.

```
npm install @synthryn/sypi-editor
```

## Development

```
npx vitest run --config vitest.optional-packages.config.ts packages/extensions/sypi-editor
```
