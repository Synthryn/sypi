# sypi-editor

Redraws SyPi's prompt input as a **rounded box** (`╭─╮` / `╰─╯`) with a prompt prefix (`› `) and a theme-driven interior background. It subclasses the host's `CustomEditor` — reusing all of SyPi's real text editing, history, wrapping, cursor, and autocomplete — and registers the subclass through `ctx.ui.setEditorComponent` at `session_start`. The box itself is a pure renderer: it wraps the base editor's rendered lines, arms the interior background across each row (re-arming after every SGR reset the base emits), draws the prompt on the first row and indents continuation rows, and floats the autocomplete list below the closed box. Every emitted line is clamped to the terminal width so an over-wide row degrades to a truncated one instead of crashing SyPi's renderer. Both new host APIs are **feature-detected**: the `CustomEditor` class via a namespace probe of the extension API (a named import of a missing export silently resolves to `undefined` under jiti) and `setEditorComponent` via a `typeof` check — if either is absent, the extension emits one startup diagnostic and no-ops rather than crashing, and it only ever touches an interactive TUI (never a json/rpc/headless subagent session). It also recognizes a repeated long terminal paste within a short window: the first paste keeps the host's normal collapsed marker, while the identical second paste expands it in place; short, changed, expired, and unsupported inputs pass through unchanged. It registers no model-facing tool and writes no state anywhere.

## Install

This package is **opt-in**: it is not part of the default extension set. Install it explicitly to replace the composer with the boxed input.

```
npm install @synthryn/sypi-editor
```

## Development

```
npx vitest run --config vitest.optional-packages.config.ts packages/extensions/sypi-editor
```
