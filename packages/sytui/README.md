# sytui

The private SyTUI convenience entry point for TypeScript applications. It
connects a JSX `AppSource` to the canonical `@sytui/host-node` lifecycle and
renderer; it does not implement a second renderer or terminal backend.

The facade package includes the standard `sytui/ui` component library. Apps
can replace those components with another library while continuing to use the
same public facade and JSX runtime.

```tsx
/** @jsxImportSource sytui */

import { runApp, staticSource } from "sytui";
import { Text } from "sytui/ui";

await runApp({ source: staticSource(<Text>hello</Text>) });
```

## Tailwind-like terminal styling

UI components accept a `className` string containing SyTUI's bounded utility
vocabulary. It is inspired by Tailwind, but it is not browser Tailwind: there
is no DOM, CSS parser, stylesheet cascade, or runtime CSS dependency. Utilities
compile to SyTUI's typed terminal layout and paint representation before a
scene is rendered.

```tsx
/** @jsxImportSource sytui */

import { Panel, Stack, Text } from "sytui/ui";

export const screen = (
  <Panel className="col gap-1 p-2 bg-surface border-border" label="status">
    <Text className="fg-accent bold" text="ready" />
    <Stack className="row gap-1" direction="row">
      <Text className="fg-muted" text="connected" />
    </Stack>
  </Panel>
);
```

The built-in utilities cover layout (`row`, `col`, `grow`, `gap-N`, `p-N`,
`w-N`, `h-N`, `min-w-N`, `min-h-N`, `overflow-clip`, `overflow-scroll`,
`overflow-visible`), paint (`fg-TOKEN`, `bg-TOKEN`, `border-TOKEN`), emphasis
(`bold`, `dim`, `inverse`, `italic`, `underline`), and behavior (`truncate`,
`disabled`). State, capability, and named-condition variants are available as
prefixes such as `focus:`, `focus-within:`, `selected:`, `ansi256:`,
`mouse:`, `reduced-motion:`, and `@compact:`. The corresponding condition
name is supplied through `style.conditions`.

`style.utilities` remains available for typed style objects. If both forms are
present, `className` utilities are applied first and `style.utilities` second.
Unknown utilities fail at the JSX boundary rather than being silently treated
as CSS.

Themes provide semantic color names and reusable utility aliases:

```ts
import { defineTheme } from "sytui";

const theme = defineTheme({
  id: "app",
  mode: "dark",
  colorDepth: "ansi256",
  tokens: { surface: "black", text: "white", brand: "cyan" },
  utilityAliases: { card: "col gap-1 p-1 bg-surface border-brand" },
  glyphs: {},
});
```

Pass it in the options to `createApp` or `runApp`, for example
`createApp({ source, theme })`. `fg-brand`, `bg-surface`, and
similar utilities refer to declared semantic tokens; `card` expands to its
bounded utility list. Aliases are acyclic terminal-style macros, not arbitrary
CSS or selector rules. See the [public API guide](./docs/api.md) for the full
vocabulary and theme contract.

Feedback surfaces include `Toast` for one-off content and `ToastStack` for a
bounded `ToastQueueController` with stable IDs, replacement, eviction, and
keyboard/pointer dismissal. The queue never starts hidden wall-clock timers;
applications decide when a notification expires or is dismissed.

`createAppSource({ initialState, render })` adds a small synchronous state
store for applications that need updates. Call `source.setState(next)` to
replace the snapshot or `source.updateState(updater)` to derive one from the
current snapshot; subscribed apps repaint through the same host owned by
`runApp`. Both helpers return the public `AppSource` contract; no terminal or
writer object is exposed.

The package is incubator-only and private while SyTUI is developed inside
SyPi. `runApp` owns process interrupt handlers and consumes raw Ctrl-C before it
can reach application handlers. `createApp` is the equivalent caller-managed
lifecycle and does not install process handlers:

For a five-minute stateful dashboard using the same public contract, see
[`docs/quickstart.md`](./docs/quickstart.md). The example uses a semantic
action and a responsive `DataGrid`; the generated starter adds controlled
input, tabs, resize coverage, and a packed deterministic test.

See [the support and handoff matrix](./STABILITY.md) before choosing a package,
terminal route, or integration boundary. The matrix is explicit about what is
supported for controlled use versus what is not yet a release promise.

```tsx
/** @jsxImportSource sytui */

import { createApp, createAppSource } from "sytui";
import { Text } from "sytui/ui";

const source = createAppSource({
  initialState: { message: "hello" },
  render: (state) => <Text>{state.message}</Text>,
});

const app = createApp({ source });
try {
  await app.run();
} finally {
  await app.close();
}
```

The source remains caller-owned; the facade calls its `dispose` hook once when
the application lifecycle closes.

`SytuiApp.interaction` is the typed programmatic keyboard, mouse, text, paste,
focus, and resize surface. `SytuiApp.styleEnvironment` reports the same
terminal-derived style constraints used by the renderer; terminal host
assembly remains private to the facade.

The `sytui/ui` catalogue includes layout, input, navigation, feedback, and
rich-content surfaces such as `Markdown`, `CodeBlock`, `Transcript`, and
`VirtualizedList`. The root facade also exports the theme helpers
`defineTheme`, `createThemeProvider`, `token`, and `glyph`.

The package root is the public convenience surface: `createApp`, `runApp`,
`createSytuiApp`, `runSytuiApp`, and `createSytuiRenderRoot` are the runtime
entrypoints, with their `Sytui*`, source, and render types. Low-level terminal
assembly remains private to the facade. After building, run
`node --test test/public-import.test.mjs` to verify the compiled root import.

Takeover integrations can use `createSytuiAuthAdapter`,
`createSytuiSettingsSource`, `createSytuiSettingsForm`,
`createSytuiExtensionAdapter`,
`createSytuiExternalEditorAdapter`, and `runSytuiTransaction` for typed
application-owned auth, settings, extension lifecycle, editor, and rollback
receipts. The extension bridge admits a caller-owned manifest through the
supervised host, checks its compatibility range and required capabilities, and
keeps lifecycle and protocol failures redacted. These bridges are inert until
the caller invokes its callbacks: SyTUI does not read secrets,
spawn processes, open paths, use the network, or install signal handlers for
them. Invalid or stale data fails closed. See the [adapter contracts](./docs/api.md#application-takeover-adapters)
for the handoff rules.

`npm run pack:check` builds the local runtime closure, installs its tarballs in
a fresh offline consumer, and verifies that the public imports resolve from
that consumer instead of workspace links or repository `dist`. The package
test command runs the compiled import check after the source suite.

## Starter application

While the package set is private, the facade includes an extraction-ready
starter generator. It writes a small TSX application that uses only the
documented `sytui` and `sytui/ui` surfaces; it never installs dependencies or
overwrites a non-empty directory:

```sh
sypi-sytui starter ./my-terminal-app
```

The generated project contains a strict `tsconfig.json`, a responsive
`AppShell` with navbar/content/status regions, and a caller-owned `runApp`
entrypoint. It uses the public `sytui` facade and replaceable `sytui/ui`
components; generated application sources do not import `@sytui/*` packages.
Its starter add-task action dispatches through a public `Button` binding and
its controlled input is attached through the public `createInputRef` API, so
the generated `runApp` call needs no numeric scene ID or input binding.
The generated application sources contain no scene-ID literals or manual
subscriptions; the companion test discovers the input by its accessible role
and drives it through the isolated `@sytui/testing` user-event API.
The root `inputBinding` and `inputBindings` options remain explicit advanced
escape hatches for integration adapters that already own scene identities.
The generated README contains the exact offline packed-package runbook for
this private incubation channel; it does not suggest a registry install.
The generated screen also demonstrates the typed `cx` composition helper and
visible loading and failure states, so strict packed consumers can start from
an honest async/error interaction pattern rather than only a happy path.
Embedders can use the same deterministic generator via `sytui/starter`:

```ts
import { generateSytuiStarter } from "sytui/starter";

generateSytuiStarter({ directory: "./my-terminal-app", name: "my-terminal-app" });
```

Destination paths containing parent-directory segments are rejected. The
starter is an incubation aid, not a release or install script. Its generated
install command uses `npm pack` archives from this checkout with
`--offline --ignore-scripts`; it does not publish packages or run install
hooks.

For optional runnable local consumers, see `~/Projects/sytui-examples`; that
checkout is separate and is not a package dependency.

SyTUI is not published to a registry yet. From this checkout, build and verify
the public facade with:

```sh
npm --prefix packages/sytui run build
npm --prefix packages/sytui run pack:check
```

The packed-consumer check is the install proof; do not depend on workspace
links or repository `dist` files when validating an application.
