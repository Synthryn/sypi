# @sytui/jsx

Owns SyTUI's native TSX authoring runtime and framework-neutral element values.
It does not require React, Preact, a DOM, or a terminal handle.

Use `jsxImportSource: "@sytui/jsx"` or import the runtime subpaths directly:

- `@sytui/jsx/jsx-runtime` for production TSX
- `@sytui/jsx/jsx-dev-runtime` for development TSX

`UIElement` values are immutable, bounded semantic descriptions. `projectElement`
turns a tree into a validated `SceneSnapshot`; `renderElement` then invokes the
public core Unicode and `CellFrame` renderer without exposing a TTY or ANSI
writer. `mount` subscribes to an `AppSource`, renders complete revisions, and
exposes only semantic `NodeHandle` requests for focus, scroll, measurement, and
commands. No DOM, framework object, or terminal handle crosses this package.

Interactive props use explicit semantic `bindings`: every action carries both
keyboard routes and pointer routes. Callback functions are not serialized into
terminal props; register them in a `UIActionRegistry` and dispatch a committed
scene input so keyboard and pointer routes resolve to the same command handler.

Typed theme helpers are re-exported from `@sytui/core`, so a JSX author can use
the same canonical compiler and semantic references:

```ts
import { createThemeProvider, defineTheme, Text, jsx } from "@sytui/jsx";
import { DEFAULT_THEME } from "@sytui/core";

const provider = createThemeProvider(defineTheme({ ...DEFAULT_THEME, id: "app-theme" }));
const title = jsx(Text, {
  glyph: provider.glyph("selection"),
  style: { paint: { foreground: provider.token("accent") } },
});
```

Styles also accept bounded utility, recipe, variant, and condition fields.
Every form is lowered by the same core compiler before scene admission, so a
utility style and its typed equivalent produce the same `CellFrame`:

```ts
const utilityTitle = jsx(Text, {
  style: {
    conditions: ["compact"],
    recipe: "heading",
    utilities: "row gap-1 fg-heading bold",
    variant: { paint: { emphasis: ["underline"] } },
  },
  text: "SyTUI",
});
```

The style object is a closed contract. Unknown style keys, malformed values,
and unknown utility tokens are rejected at the JSX boundary instead of being
silently ignored. Pass `theme` and `styleEnvironment` to `renderElement` when
the scene needs a non-default theme, ASCII glyphs, or `NO_COLOR` behavior.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.
