# SyTUI public API

This guide describes the application-facing package surface. Runtime
application code enters through the public `sytui` and `sytui/ui` entrypoints;
the separate `@sytui/controllers` and `@sytui/testing` package roots are
available for headless controller and development-test use. Implementation
subpaths are not a consumer integration contract.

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
| `@sytui/controllers`    | Headless controllers for adapter and advanced integration code          |
| `@sytui/testing`        | Deterministic component and interaction tests (development only)        |

Application code should import lifecycle, source, action-handler, and theme
contracts from `sytui`, and components, action bindings, and catalogue
controllers from `sytui/ui`. Import the testing harness from the
`@sytui/testing` package root in development or test files. Do not import
`@sytui/host-node`, `@sytui/jsx`, `@sytui/ui`, or another implementation
package directly for runtime application code. The local packed install in the
[quickstart](./quickstart.md) supplies those dependencies without making
implementation modules part of the application API.

There are no `sytui/controllers`, `sytui/actions`, `sytui/themes`, or
`sytui/testing` subpaths. Use the owning public root shown in the table above.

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

## Application keymaps

Define application commands once and pass the authored keymap to `createApp` or
`runApp`. SyTUI compiles these routes through the same command registry used by
scene bindings, so keyboard dispatch, the visible legend, and command-palette
rows cannot drift. Use `compileKeymap` (or `defineKeymap`) to validate and
inspect a map before constructing the lifecycle; `app.keymap` exposes the
immutable inspection, legend, and palette metadata for shared projections.

Multi-stroke routes accept spaces or `>` between strokes and use the bounded
`keymapOptions.timeoutMs` setting. Equal-precedence conflicts fail compilation;
prefix conflicts are reported in `inspection.diagnostics` or rejected with
`prefixConflicts: "reject"`.

### Interaction observers

`interactionOptions` adds callback-only observers without exposing the command
registry, focus manager, hit tester, or terminal host. `onCommand` and
`onCommandAsync` receive semantic command invocations; their return values are
ignored. A normal `void` callback is therefore sufficient, and an async
observer may return `Promise<void>`. Keyboard, text, paste, and resize
observers remain available when an embedding needs to observe or handle those
routes directly.

```ts
import { createApp, type SytuiCommandInvocation } from "sytui";

const onCommand = (invocation: SytuiCommandInvocation): void => {
  if (invocation.commandId === "task.add") {
    // update application state here
  }
};

const app = createApp({ source, interactionOptions: { onCommand } });
```

Use `actions` for the preferred semantic command-handler map when application
logic should receive the richer `UIActionContext`. Use observers only for
cross-cutting logging, integration notifications, or an embedding that owns
the command behavior itself.

### Pointer and touch input

`SytuiInputMouseEvent` is the compatibility spelling for all cell-based
pointer input. Host-native samples may carry `device`, `pointerId`,
`isPrimary`, `contactCount`, and `contactPolicy`; the public facade fills
legacy omissions as `mouse`, `0`, `true`, `1`, and `single-primary`. A native
touch cancellation is delivered as `action: "cancel"` and must clear any
application drag or selection state without treating it as a release.

SyTUI currently admits one primary contact at a time. A host must label a
simultaneous-contact sample with `contactPolicy: "multi-contact"`; the
single-contact interaction bridge rejects that sample rather than collapsing
two contacts into one drag. The typed `SytuiInputPointerEvent` describes the
fully normalized shape for consumers that need the identity fields.

Host streams and lifecycle controls are private-incubation options under the
`advanced` property. For example, `runApp({ source, advanced: { interrupts: {
signalPolicy: "caller" } } })` leaves process-signal ownership with the
embedding application. Use `createApp` when the caller owns the complete
terminal lifecycle; set `advanced.interrupts.enabled` to `false` only when the
caller also handles Ctrl-C input.

The owned runner observes `SIGINT` and `SIGTERM`, plus `SIGHUP`, `SIGQUIT`,
`SIGABRT`, and `SIGPIPE` on POSIX hosts (`SIGBREAK` on Windows). An injected
`process` boundary may declare its `supportedSignals`; when omitted, SyTUI
probes the host's candidate signals and fails closed if registration is not
supported. `SIGTSTP` and `SIGCONT` use the separate typed
`jobControlSource` hook and are never inferred from process hooks. Before an
owned fatal signal or uncaught process failure is re-raised, SyTUI closes the
app and restores terminal modes. Use `signalPolicy: "caller"` when an
embedding process owns those policies.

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

## Application takeover adapters

SyPi can keep ownership of authentication, settings persistence, and external
tools while presenting their state through typed SyTUI contracts. The adapters
are deliberately inert: they do not read credentials, spawn an editor, open a
path, use the network, or install process handlers.

- `createSytuiAuthAdapter` exposes caller-owned signed-out, authenticating,
  signed-in, and error snapshots. `onAction` is optional; without it, login,
  logout, and cancellation fail closed. The adapter accepts only monotonic
  revisions and never carries tokens or secrets.
- `createSytuiSettingsSource` requires an application codec, validates every
  replacement before notifying subscribers, and provides immutable revisions.
  `createSytuiSettingsForm` adds bounded typed fields, reset, and an optional
  submit callback without owning persistence.
- `createSytuiExtensionAdapter` admits one caller-owned Component through the
  supervised extension host. It refuses malformed manifests, incompatible
  extension API ranges, unavailable required capabilities, and invalid host
  policy before startup. The caller supplies the isolated runner and execution
  gate; SyTUI does not load extension code or grant terminal authority.
- `createSytuiExternalEditorAdapter` validates a bounded UTF-8 request and
  returns a bounded completion receipt. Its required callback is an explicit
  caller-owned handoff; SyTUI never invokes a shell or editor binary.
- `runSytuiTransaction` returns a receipt for commit, rollback, or failure.
  Failed actions run the optional rollback callback, and callback failures
  cross the facade as redacted `SytuiError` values.

Use these contracts as bridges around SyPi-owned implementations. A missing
handler, malformed snapshot, stale revision, or failed rollback is reported as
an explicit failure; it is never silently treated as success.

## UI catalogue

The `sytui/ui` entrypoint is the standard catalogue. Components are grouped
by the job they perform, but they share the same JSX, focus, action, semantic,
and responsive contracts:

- Layout and shell: `AppShell`, `ResponsiveShell`, `Sidebar`, `Navbar`,
  `Panel`, `Box`, `Stack`, `Row`, `Column`, `SplitPane`, and `ScrollArea`.
- Text and rich content: `Text`, `RichText`, `Markdown`, `CodeBlock`, `Diff`,
  `Transcript`, `LogViewer`, `Inspector`, `Chart`, and `KeyboardLegend`.
- Forms and editing: `Input`, `Editor`, `Composer`, `Form`, `FormField`,
  `Button`, `Checkbox`, `Radio`, `Switch`, `Select`, `Combobox`, and
  `SegmentedControl`.
- Navigation and commands: `Breadcrumb`, `List`, `Table`, `Tabs`, `Tree`, `Menu`,
  `ContextMenu`, `CommandPalette`, and `Focusable`.
- Overlays and feedback: `Dialog`, `Drawer`, `Popover`, `ConfirmDialog`,
  `Toast`, `ToastStack`, `Alert`, `Progress`, `StatusBar`, `EmptyState`, `LoadingState`,
  `FailureState`, and `StatusState`.
- Bounded data surfaces: `VirtualizedList` and `createVirtualizedList` for
  keyed sources whose logical size can be much larger than the rendered
  viewport.

Every exported catalogue component has a corresponding props type. Controllers
are optional for static surfaces and provide retained selection, editing,
transcript, palette, dialog, or virtualization state when an app needs it.
The `sytui` root exports `createControllerSource`, action-handler types, and
theme helpers. The `sytui/ui` subpath exports catalogue controllers and action
helpers such as `ListController`, `TextInputController`,
`createActionBinding`, and `dispatchControllerAction`. The controller classes
are caller-owned; the facade does not create a second controller lifecycle.

Components accept normal JSX children plus their documented props. Prefer
semantic props such as `label`, `tone`, `selected`, `disabled`, and `items`
over terminal escape sequences or hand-built cursor movement. The catalogue
selects the renderer's terminal-safe representation and responds to the
resolved viewport and style environment.

For app-local components, `UIComponent<Props>` and `UIChild` are exported from
the root facade. Define a closed props interface so TypeScript catches
misspelled component options while JSX still normalizes child values.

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
`ToastStack` accepts a bounded `ToastQueueController` snapshot when an app needs
deduplicated, keyboard- and pointer-dismissable notifications; queue overflow
is reported as state instead of retaining unbounded application memory.
`VirtualizedList` renders a bounded viewport from a keyed data source; use
`createVirtualizedList` when the list needs retained scroll or resize state.

### Controllers, actions, and tests

Keep stateful interaction in a headless controller and route keyboard and
pointer input through one action binding. The catalogue re-exports the
controllers needed by ordinary applications, while the root facade bridges
their notifications to an `AppSource`:

```tsx
/** @jsxImportSource sytui */

import { createAppSource, createControllerSource } from "sytui";
import { createActionBinding, ListController, Text } from "sytui/ui";

const list = new ListController({
  items: [{ id: "ready", label: "ready" }],
});
const source = createControllerSource({
  source: createAppSource({
    initialState: null,
    render: () => <Text text="ready" />,
  }),
  controllers: { list },
});
const binding = createActionBinding({
  commandId: "list.activate",
  title: "activate list item",
});

void binding;
void source;
```

`SytuiControllerSource.listenerFailure` reports the first subscriber failure
as a redacted `SytuiError`. The failed subscriber is removed, so a throwing
consumer cannot crash a later controller notification or run repeatedly. Fix
the subscriber and subscribe it again after observing the diagnostic.

For a headless test, import the separate testing package root. It does not add
terminal ownership or a runtime dependency to the application:

```tsx
/** @jsxImportSource sytui */

import { testRender } from "@sytui/testing";
import { Text } from "sytui/ui";

const renderer = testRender(() => <Text text="ready" />);
await renderer.user.keyboard("Enter");
renderer.dispose();
```

## Tailwind-like className utilities

Every catalogue component accepts the common `className` prop. It is a
terminal utility shorthand, not browser CSS or the Tailwind runtime. SyTUI
does not create a DOM, load a stylesheet, parse arbitrary CSS, or apply a
selector cascade. The compiler validates the bounded vocabulary and lowers it
to terminal layout, paint, and interaction style before rendering.

```tsx
/** @jsxImportSource sytui */

import { Panel, Text } from "sytui/ui";

export function Card() {
  return (
    <Panel className="col gap-1 p-2 bg-surface border-border" label="card">
      <Text className="fg-accent bold" text="SyTUI" />
      <Text className="fg-muted truncate" text="A bounded terminal surface" />
    </Panel>
  );
}
```

The built-in vocabulary is:

| Group    | Utilities                                                                                                                        |
| -------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Layout   | `row`, `col`, `grow`, `gap-N`, `p-N`, `w-N`, `h-N`, `min-w-N`, `min-h-N`, `overflow-clip`, `overflow-scroll`, `overflow-visible` |
| Paint    | `fg-TOKEN`, `bg-TOKEN`, `border-TOKEN`                                                                                           |
| Emphasis | `bold`, `dim`, `inverse`, `italic`, `underline`                                                                                  |
| Behavior | `truncate`, `disabled`                                                                                                           |

`N` is a non-negative terminal-cell count. `TOKEN` must be a declared theme
token or token alias. Supported variant prefixes are `focus:`,
`focus-within:`, `selected:`, `active:`, and `disabled:` for component state;
`mono:`, `ansi16:`, `ansi256:`, and `truecolor:` for color capability;
`mouse:` and `reduced-motion:` for host capability; and `@name:` for a named
style condition. Prefixes can be composed, for example
`focus-within:ansi256:border-brand`.

For a reusable card style, define a theme alias rather than repeating
terminal-specific colors in every component:

```tsx
import { cx } from "sytui/ui";
import { defineTheme } from "sytui";
import { Panel, Text } from "sytui/ui";

const theme = defineTheme({
  id: "console",
  mode: "dark",
  colorDepth: "ansi256",
  tokens: { surface: "black", text: "white", brand: "cyan" },
  utilityAliases: {
    card: "col gap-1 p-2 bg-surface border-brand",
  },
  glyphs: {},
});

const card = (
  <Panel className={cx("card")} label="status">
    <Text className="fg-brand bold" text="ready" />
  </Panel>
);
```

Named conditions are declared on the style object. This keeps responsive or
application-specific decisions explicit while retaining the same utility
compiler:

```tsx
<Panel
  className="col gap-1 p-2 @compact:p-1 focus-within:border-brand"
  style={{ conditions: ["compact"] }}
  label="details"
>
  <Text className="fg-text" text="details" />
</Panel>
```

`style.utilities` is the equivalent array-or-string form for callers that
prefer a typed style object. When both `className` and `style.utilities` are
present, class utilities are compiled first and explicit style utilities are
compiled second. Unknown tokens, malformed values, alias cycles, and
unsupported capability variants fail at the public boundary; they are not
silently ignored.

## Themes

Theme data is defined at the public facade and passed through `theme` options;
applications do not need to import a renderer theme type:

```ts
import { createThemeProvider, defineTheme, glyph } from "sytui";

const theme = defineTheme({
  id: "app",
  mode: "dark",
  colorDepth: "ansi256",
  tokens: { surface: "black", text: "white", muted: "bright-black", brand: "cyan" },
  tokenAliases: { accent: "brand" },
  utilityAliases: {
    card: "col gap-1 p-2 bg-surface border-brand",
  },
  glyphs: { marker: glyph("◆", "+") },
});

const provider = createThemeProvider(theme);
const brand = provider.token("brand");
```

Pass the resulting `theme` in the options to `createApp` or `runApp`, for
example `createApp({ source, theme })`. `defineTheme` freezes the declarative
contract; `createThemeProvider` supplies typed token, alias, glyph, and recipe
references plus environment-aware compilation and resolution. For a literal
theme, the provider's `recipe` compile option is narrowed to that theme's
declared recipe names; a structural `SytuiTheme` remains open for adapters that
discover recipes at runtime.

Theme tokens are semantic names used by `fg-TOKEN`, `bg-TOKEN`, and
`border-TOKEN`; they keep component code independent of a particular terminal
color. `tokenAliases` point one semantic name at another. `utilityAliases`
define named, acyclic utility macros, so `className="card"` expands to the
same bounded utilities as its definition. Neither form is CSS, and neither
allows arbitrary selectors or browser Tailwind plugins.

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
`Button` binding, a controlled `Input` attached with `createInputRef`, and a
responsive `AppShell`; the generated `src/main.tsx` only passes the source and
actions to `runApp`. The generated app does not author numeric scene IDs or
manual controller subscriptions; the running app discovers the attached input
automatically. The generated test uses the local deterministic
`@sytui/testing` package and exercises the action, controlled input state,
resize, and empty-task error routes without reproducing the facade attachment
registry, using accessibility queries and semantic user events rather than
scene coordinates.
The template composes multi-token class names through the typed `cx` helper
and includes visible `LoadingState` and `FailureState` branches. Preserve both
branches when adapting the starter to asynchronous work so a packed consumer
has a useful state while work is pending and an actionable no-color failure
surface.
The root `inputBinding` and `inputBindings` options remain available as
explicit advanced escape hatches for integration adapters that already own
scene identities; ordinary application code should use `createInputRef`.

Use the archive installation procedure in the [quickstart](./quickstart.md)
for a runnable app while the package is private.

## Advanced options

The root facade also exports `createSytuiRenderRoot`, theme and render option
types, terminal output resource profiles, terminal environment hints, action handlers, input
bindings, and typed SyTUI errors. These are for embedding and integration
work; use the smallest surface that meets the application need. In particular,
do not import host route, parser, writer, or session constructors into an app.
Those lower-level modules remain implementation details until a future public
contract says otherwise.

`SytuiResourceProfile` contains the terminal budgets enforced by this facade:
`outputBytes`, `terminalOperations`, and `writeBoundaries`. Runtime, extension,
and persistence budgets are owned by their respective host boundaries and are
not accepted as high-level terminal options.
