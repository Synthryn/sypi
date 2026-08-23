# SyTUI showcase

This is an isolated, packed-consumer-style terminal application that puts the
public SyTUI facade and UI catalogue on one screen. It is intentionally
product-neutral: the data is synthetic, the actions are local, and the app
needs no provider, credential, terminal binary, or network connection for its
headless tests.

The showcase covers:

- shell, responsive layout, sidebar/drawer, split panes, scroll areas, panels,
  rows, columns, stacks, focusable surfaces, and utility-class styling
- tabs, lists, menus, command palette, context menu, tree, table, and a
  virtualized 10,000-row activity stream
- markdown, rich text runs, code, diff, transcript, log viewer, chart, inspector, progress,
  and empty/loading/failure states
- input, editor, composer, checkbox, radio, switch, select, combobox, form,
  segmented control, alerts, toast, popover, dialog, confirmation dialog,
  status bar, keyboard legend, and responsive text
- keyboard and pointer actions with shared command IDs, focus-aware rendering,
  and deterministic 20/40/80/120-column checks

Run the application from the repository checkout:

```sh
npm run sytui:showcase
```

To run the example package directly, use its local scripts:

```sh
npm --prefix examples/sytui-showcase run sytui:build
npm --prefix examples/sytui-showcase run sytui:run
```

Use `Escape` to close an open overlay, `Enter` on focused controls, and
`ArrowLeft`/`ArrowRight` to change the active tab. The top-bar actions also
have mouse targets. The source is a normal public consumer: runtime code
imports only `sytui` and `sytui/ui`; `@sytui/testing` is used only by tests.

Run the complete local checks:

```sh
npm run sytui:check
```
