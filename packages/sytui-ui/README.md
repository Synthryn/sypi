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
`CommandPalette`, `Breadcrumb`, `Tree`, `Chart`, and read-only `Inspector`
surfaces.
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

`LogViewer` keeps a bounded tail and exposes a focusable scroll surface by
default. Its `ArrowUp`/`ArrowDown`, `k`/`j`, PageUp/PageDown, Home/End, and
wheel routes dispatch `log.previous`, `log.next`, `log.page-previous`,
`log.page-next`, `log.first`, `log.last`, and `log.scroll`; set `navigation:
false` when an application owns those routes. Loading, failure, and empty logs
retain visible lifecycle states and disable scrolling until records are
available.

`Media` (also exported as `Image`) is a host-neutral, capability-gated image
surface. Supply explicit terminal-cell `bounds`, an accessible `alt`, and a
validated base64 `source`; without an explicit host image capability it renders
the alt text inside the same bounded surface. Capabilities alone never activate
a native surface: pass an active lease from `createMediaCapabilityHandoff`,
along with its matching session `generation`. The handoff binds each lease to
the validated source, cell bounds, generation, and `sytui.media/0.1` protocol;
stale, reused, forged, or mismatched leases fall back to the alt text.
`createMediaCapabilityHandoff` lets a host-owned decoder acquire release-once
leases while keeping terminal protocol bytes outside the public UI package.
`Media` accepts no protocol or ANSI input, and payloads are bounded before a
decoder is called. Host release failures retain the lease until the host
acknowledges cleanup; callers may retry up to the bounded release-attempt
limit. If handoff disposal still has unresolved leases, it throws a
`MediaCleanupError` whose `receipt.unresolved` entries identify each lease,
attempt count, and terminal or retryable failure state. A later disposal call
retries unresolved leases, while terminal failures stop making host calls.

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

Wrapper libraries can preserve the same variable-level typo checks with the
exported `CatalogueComponent<Props>` contract:

```ts
import { Button, type ButtonProps, type CatalogueComponent } from "@sytui/ui";

const ActionButton: CatalogueComponent<ButtonProps> = Button;
const props = { label: "Open", commandId: "open" };
const button = ActionButton(props);
```

Unknown keys are rejected before they reach the runtime normalizer. Use
`createElement` from `@sytui/jsx` only when intentionally carrying a bounded,
namespaced extension record.

`Button` and `Input` set focusable semantics and ship equal keyboard/pointer
bindings by default. Pass `bindings` to replace those routes with application
commands; the public scene projector keeps the resulting IDs and semantics
portable across terminal hosts.

For conditional utility composition, use the exported `cx` helper. It accepts
falsy branches and nested arrays, while the canonical compiler still validates
the final utility list and expands theme aliases:

```ts
const panelClassName = cx("col gap-1 p-1 bg-surface", state.selected && "selected:bg-selection", [
  state.compact && "overflow-clip",
  "border-border",
]);
const panel = Panel({ className: panelClassName, children: "content" });
```

Semantic colour utilities also accept the familiar Tailwind-style `text-*`
spelling as an alias for `fg-*`:

```ts
const heading = Text({ text: "Build complete", className: "text-success bold" });
```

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

## Theme recipes

`withUIThemeGlyphs(theme)` installs the public catalogue recipes and glyph
fallbacks without replacing application-owned recipes. Use `style.recipe` for
the same visual contract from a custom component, or use the corresponding
Tailwind-like `className` composition:

```ts
import { withUIThemeGlyphs } from "@sytui/ui";
import { View } from "@sytui/jsx";

const themed = withUIThemeGlyphs(theme);
const panel = View({ style: { recipe: "ui-panel" }, children: "content" });
```

The bounded names cover surfaces, panels, dialogs, menus, tables, status,
loading/error/disabled states, and button/input/radio/checkbox/switch controls.
Focus, selection, and disabled variants retain an emphasis cue when the host
has no colour; ASCII glyph fallbacks come from the same theme helper.

After building the package, run `node --test test/public-import.test.mjs` to
verify the compiled public entrypoint. The package test command runs this
smoke check after the source suite.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.
