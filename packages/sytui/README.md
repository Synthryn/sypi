# sytui

The private SyTUI convenience entry point for TypeScript applications. It
connects a JSX `AppSource` to the canonical `@sytui/host-node` lifecycle and
renderer; it does not implement a second renderer or terminal backend.

The facade package includes the standard `@sytui/ui` component library. Apps
can replace those components with another library while continuing to use the
same public facade and JSX runtime.

```tsx
/** @jsxImportSource @sytui/jsx */

import { runApp, type AppSource } from "sytui";
import { Text } from "@sytui/ui";

const source: AppSource<{ readonly message: string }> = {
  getSnapshot: () => ({ message: "hello" }),
  render: ({ message }) => <Text>{message}</Text>,
  subscribe: () => () => undefined,
  dispose: () => undefined,
};

await runApp({ source });
```

The package is incubator-only and private while SyTUI is developed inside
SyPi. `runApp` owns process interrupt handlers and consumes raw Ctrl-C before it
can reach application handlers. `createApp` is the equivalent caller-managed
lifecycle and does not install process handlers:

```tsx
/** @jsxImportSource @sytui/jsx */

import { createApp, type AppSource } from "sytui";
import { Text } from "@sytui/ui";

const source: AppSource<null> = {
  getSnapshot: () => null,
  render: () => <Text>hello</Text>,
  subscribe: () => () => undefined,
  dispose: () => undefined,
};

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

The package root is the public convenience surface: `createApp`, `runApp`,
`createSytuiApp`, `runSytuiApp`, and `createSytuiRenderRoot` are the runtime
entrypoints, with their `Sytui*`, source, and render types. Low-level terminal
assembly remains private to the facade. After building, run
`node --test test/public-import.test.mjs` to verify the compiled root import.
`npm run pack:check` builds the local runtime closure, installs its tarballs in
a fresh offline consumer, and verifies that the public imports resolve from
that consumer instead of workspace links or repository `dist`. The package
test command runs the compiled import check after the source suite.
