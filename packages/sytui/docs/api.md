# SyTUI public API

This guide describes the application-facing package surface. It intentionally
uses only the public `sytui` and `sytui/ui` entrypoints. The `@sytui/*`
packages are implementation packages in the private checkout and are not a
consumer integration contract.

SyTUI is private incubation software. Package versions are `0.0.0`, the
packages are not published to a registry, and the support matrix is not a
stable-release promise. The supported development path is Node `>=22 <25` and
TypeScript. Rust, Go, WebAssembly, and native accelerators are outside the
current product gate.

## Entry points

| Import                  | Use                                                                     |
| ----------------------- | ----------------------------------------------------------------------- |
| `sytui`                 | Application lifecycle, source helpers, render options, and public types |
| `sytui/ui`              | The standard component catalogue                                        |
| `sytui/starter`         | The private deterministic starter generator                             |
| `sytui/jsx-runtime`     | JSX compiler target selected automatically by TypeScript                |
| `sytui/jsx-dev-runtime` | Development JSX compiler target selected automatically                  |

Application code should import from `sytui`, not from `@sytui/host-node`,
`@sytui/jsx`, or another internal package. The local packed install in the
[quickstart](./quickstart.md) supplies those implementation dependencies
without making them part of the application API.

## Application lifecycle

The two primary lifecycle functions are aliases with different naming
conventions:

- `runApp({ source, ...options })` creates and runs an app, then resolves with
  the run receipt. It installs the default interrupt handling for the run.
- `createApp({ source, ...options })` creates an app for a caller-owned
  lifecycle. Call `run`, `start`, `step`, and `close` or `dispose` explicitly;
  it does not install process signal handlers for the caller.

`createSytuiApp` and `runSytuiApp` are explicit-name aliases for the same
operations. Prefer `createApp` and `runApp` in new application code.

```tsx
/** @jsxImportSource sytui */

import { createApp, staticSource } from "sytui";
import { Panel, Text } from "sytui/ui";

const app = createApp({
  source: staticSource(
    <Panel label="status">
      <Text text="ready" tone="success" />
    </Panel>,
  ),
});

try {
  await app.run();
} finally {
  await app.dispose();
}
```

The returned `SytuiApp` exposes these lifecycle and observation methods:

- `start()` initializes the host and returns a snapshot.
- `step()` advances one deterministic host step.
- `run()` runs until the source or host closes.
- `close()` and `dispose()` close idempotently and restore owned terminal state.
- `invalidate()` requests a repaint when the source changed externally.
- `whenIdle()` waits for queued host work to settle.
- `interaction` exposes typed keyboard, text, paste, pointer, focus, and
  resize dispatch for an embedding or test harness.
- `styleEnvironment` reports the resolved terminal style capabilities.

A caller should use one lifecycle owner. Do not run a SyTUI app inside another
component that also owns raw mode, process signals, terminal restoration, or
stdin parsing.

Host streams and lifecycle controls are private-incubation options under the
`advanced` property. For example, `runApp({ source, advanced: { interrupts: {
signalPolicy: "caller" } } })` leaves process-signal ownership with the
embedding application. Use `createApp` when the caller owns the complete
terminal lifecycle; set `advanced.interrupts.enabled` to `false` only when the
caller also handles Ctrl-C input.

## Sources and state

`staticSource(element)` adapts one element, or a function that receives an
optional render context, into an `AppSource`. For stateful applications,
`createAppSource` owns the snapshot and subscription plumbing:

```tsx
/** @jsxImportSource sytui */

import { createApp, createAppSource } from "sytui";
import { Text } from "sytui/ui";

interface State {
  readonly message: string;
}

const source = createAppSource<State>({
  initialState: { message: "ready" },
  render: (state, context) => (
    <Text text={`${state.message} (${context?.viewport.columns ?? 0} columns)`} tone="accent" />
  ),
});

const app = createApp({ source });
source.setState({ message: "connected" });

try {
  await app.run();
} finally {
  await app.close();
}
```

`setState` accepts a replacement state value. `updateState` accepts an updater
function and derives a replacement from the current state. Both operations
notify subscribers synchronously and are ignored after the source has been
disposed. The app closes and disposes its source at most once through the
normal lifecycle.

## UI catalogue

The `sytui/ui` entrypoint provides layout, content, input, navigation, and
state components, including:

- Layout: `AppShell`, `ResponsiveShell`, `Stack`, `Row`, `Column`, `Panel`,
  `Sidebar`, `Navbar`, `Box`, and `ScrollArea`.
- Content and feedback: `Text`, `Markdown`, `CodeBlock`, `Transcript`,
  `StatusBar`, `EmptyState`, `LoadingState`, `FailureState`, `StatusState`,
  and `KeyboardLegend`.
- Input and navigation: `Button`, `Input`, `List`, `Table`, `Tabs`, `Tree`,
  `CommandPalette`, `Dialog`, `Drawer`, `Popover`, `Focusable`, `Form`, and
  `FormField`.
- Data and rich surfaces: `Editor`, `Chart`, `Inspector`, and
  `VirtualizedList`.

Components accept normal JSX children plus their documented props. Prefer
semantic props such as `label`, `tone`, `selected`, `disabled`, and `items`
over terminal escape sequences or hand-built cursor movement. The catalogue
selects the renderer's terminal-safe representation and responds to the
resolved viewport and style environment.

```tsx
/** @jsxImportSource sytui */

import type { UIElement } from "sytui";
import { AppShell, List, Panel, Stack, Text } from "sytui/ui";

export function View(): UIElement {
  return (
    <AppShell
      columns={80}
      label="example"
      navbar={<Text text="example" tone="accent" />}
      sidebar={
        <List
          label="sections"
          items={[{ id: "home", label: "home", selected: true }]}
          selectedId="home"
        />
      }
    >
      <Panel label="main">
        <Stack direction="column">
          <Text text="hello" />
        </Stack>
      </Panel>
    </AppShell>
  );
}
```

`Markdown` accepts bounded complete text, chunks, or a retained
`MarkdownController` for append-only streams. `CodeBlock` renders bounded
fenced code with an optional language label. `Transcript` accepts entries or a
retained `TranscriptController` and materializes only a bounded window.
`VirtualizedList` renders a bounded viewport from a keyed data source; use
`createVirtualizedList` when the list needs retained scroll or resize state.

## Themes

Theme data is defined at the public facade and passed through `theme` options;
applications do not need to import a renderer theme type:

```ts
import { createThemeProvider, defineTheme, glyph, token } from "sytui";

const theme = defineTheme({
  id: "app",
  mode: "dark",
  colorDepth: "ansi256",
  tokens: { accent: "cyan" },
  glyphs: { marker: glyph("◆", "+") },
});

const provider = createThemeProvider(theme);
const accent = provider.token(token("accent"));
```

Pass the resulting `theme` to `createApp` or `runApp`. `defineTheme` freezes
the declarative contract; `createThemeProvider` supplies typed token and glyph
references plus environment-aware compilation and resolution.

## Starter generator

The `sytui/starter` subpath exposes `generateSytuiStarter` and its alias
`createSytuiStarter`. Both write a fixed, strict project file set to a new
empty directory and return the generated file list. They never install
packages, overwrite existing files, or publish anything:

```ts
import { generateSytuiStarter } from "sytui/starter";

generateSytuiStarter({ directory: "./my-terminal-app" });
```

The generated `src/app.tsx` uses only the public `sytui` and `sytui/ui`
entrypoints. It includes one typed add-task action dispatched through a public
`Button` binding, a controlled `Input`, and a responsive `AppShell`; the
generated `src/main.tsx` passes the controller through the public
`inputBinding` option. The generated test uses the local deterministic
`@sytui/testing` package and exercises the action, text input, resize, and
empty-task error routes.

Use the archive installation procedure in the [quickstart](./quickstart.md)
for a runnable app while the package is private.

## Advanced options

The root facade also exports `createSytuiRenderRoot`, theme and render option
types, resource profiles, terminal environment hints, action handlers, input
bindings, and typed SyTUI errors. These are for embedding and integration
work; use the smallest surface that meets the application need. In particular,
do not import host route, parser, writer, or session constructors into an app.
Those lower-level modules remain implementation details until a future public
contract says otherwise.
