# @sytui/jsx

Owns SyTUI's native TSX authoring runtime and framework-neutral element values.
It does not require React, Preact, a DOM, or a terminal handle.

Use `jsxImportSource: "@sytui/jsx"` or import the runtime subpaths directly:

- `@sytui/jsx/jsx-runtime` for production TSX
- `@sytui/jsx/jsx-dev-runtime` for development TSX

`UIElement` values are immutable, bounded semantic descriptions. `mount`
subscribes to an `AppSource`, renders complete revisions, and exposes only
semantic `NodeHandle` requests for focus, scroll, measurement, and commands.
No renderer, TTY, ANSI bytes, DOM, or framework object crosses this package.
