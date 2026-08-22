# SyTUI agent console

This is a small, independent SyTUI consumer. It composes the public facade,
UI catalogue, and deterministic testing roots into an agent-console surface:

- streamed Markdown and code transcript entries with bounded tail materialization
- a lazy 10,000-row activity list
- responsive table, multiline editor, command palette, confirmation dialog, and status bar
- keyboard and pointer command bindings that share one action map

Build and run the focused checks from this directory:

```sh
npm run sytui:build
npm run sytui:test
npm run sytui:check
```

The example intentionally imports only `sytui`, `sytui/ui`, and
`@sytui/testing`. It does not require a provider, credential, terminal binary,
or network connection for its headless tests.
