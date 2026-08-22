# @sytui/ui

Owns the replaceable SyTUI component library. The browser-familiar primitives
`Stack`, `Sidebar`, `Navbar`, `Panel`, `Text`, `Input`, `Focusable`, and `Button`
compose ordinary `@sytui/jsx` elements and remain replaceable by third-party
libraries.

The package root (`@sytui/ui`) also exports the operational `Dialog`, `Drawer`,
`ResponsiveShell`, `ScrollArea`, `List`, `Table`, `Tabs`, `Editor`, state,
legend, action, and controller APIs, plus the `UIChild` and `UIKey` authoring
types. Host and JSX implementation modules are not re-exported from this
package.

The component catalogue adds controlled `AppShell`, `StatusBar`,
`CommandPalette`, `Tree`, `Chart`, and read-only `Inspector` surfaces.
`AppShell` changes its
navigation to a controlled modal drawer below forty columns; callers own the
open state and command registry. `CommandPalette` receives the already-filtered
result set and controlled query, while `Tree` receives expanded item snapshots.
This keeps state and filtering in application controllers rather than hiding a
second lifecycle system inside the component library. `Chart` always exposes a
text value summary and uses that summary at narrow widths, so data remains
keyboard and accessibility friendly without colour, mouse, or Unicode glyphs.
`Inspector` renders bounded label/value pairs, keeps sensitive values redacted
unless explicitly shown, and switches to stacked properties below forty
columns so values remain visible on narrow terminals.

The public primitives return immutable authoring values and need no framework
or terminal handle:

```ts
import { Column, Text } from "@sytui/ui";

const view = Column({ children: [Text({ text: "hello" })] });
if (view.kind !== "view") throw new Error("unexpected UI root");
```

Pass the value to `@sytui/jsx` or `sytui` to project and render it. The package
root is the supported component boundary for the current private incubator;
importing implementation subpaths is not part of the consumer contract. See
the [support and handoff matrix](../sytui/STABILITY.md) for component and
adapter status, route limitations, and SyPi integration rules.

`Button` and `Input` set focusable semantics and ship equal keyboard/pointer
bindings by default. Pass `bindings` to replace those routes with application
commands; the public scene projector keeps the resulting IDs and semantics
portable across terminal hosts.

Selection components accept the headless `TabsController`, `ListController`,
or `TableController` through `controller`. `Input` and `Editor` accept a
`TextInputController`; `Dialog` and `Popover` accept a `DialogController`.
Controllers are read only while authoring a scene and never become serialized
props. Subscribe to a controller, render again from its immutable snapshot,
and use `dispatchControllerAction` at the action boundary when a registry
binding needs to drive the same controller. A controller with a mismatched
item identity is ignored rather than applying stale selection state.

Closed overlays render an empty, non-interactive view. Empty lists, tables, and
tabs render explicit muted labels, while disabled items keep their bindings
present but non-dispatchable. Component defaults remain terminal-safe: clipped
content and bounded tracks let the core renderer handle narrow viewports.

After building the package, run `node --test test/public-import.test.mjs` to
verify the compiled public entrypoint. The package test command runs this
smoke check after the source suite.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.
