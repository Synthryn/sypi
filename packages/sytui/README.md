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
sytui starter ./my-terminal-app
```

The generated project contains a strict `tsconfig.json`, a responsive
`AppShell` with navbar/content/status regions, and a caller-owned `runApp`
entrypoint. It uses the public `sytui` facade and replaceable `sytui/ui`
components; generated application sources do not import `@sytui/*` packages.
Its starter add-task action dispatches through a public `Button` binding and
its controlled input is bridged through the public `inputBinding` option.
The generated README contains the exact offline packed-package runbook for
this private incubation channel; it does not suggest a registry install.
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

SyTUI is not published to a registry yet. From this checkout, build and verify
the public facade with:

```sh
npm --prefix packages/sytui run build
npm --prefix packages/sytui run pack:check
```

The packed-consumer check is the install proof; do not depend on workspace
links or repository `dist` files when validating an application.
