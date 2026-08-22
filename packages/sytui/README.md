# sytui

The private SyTUI convenience entry point for TypeScript applications. It
connects a JSX `AppSource` to the canonical `@sytui/host-node` lifecycle and
renderer; it does not implement a second renderer or terminal backend.

```tsx
/** @jsxImportSource @sytui/jsx */

import { runApp, type AppSource } from "sytui";
import { Text } from "@sytui/ui";

const resourceProfile = {
  profileId: "my-app",
  revision: "0.1",
  memoryBytes: 1_048_576,
  stackBytes: 65_536,
  executionMicros: 100_000,
  hostCallMicros: 10_000,
  messageBytes: 1_048_576,
  sceneNodes: 256,
  sceneDepth: 32,
  pendingTasks: 8,
  eventsPerSecond: 100,
  outputBytes: 1_048_576,
  terminalOperations: 4_096,
  writeBoundaries: 4_096,
  persistentStateBytes: 0,
  restartsPerMinute: 3,
} as const;

const source: AppSource<{ readonly message: string }> = {
  getSnapshot: () => ({ message: "hello" }),
  render: ({ message }) => <Text>{message}</Text>,
  subscribe: () => () => undefined,
  dispose: () => undefined,
};

await runApp({ source, resourceProfile });
```

The package is incubator-only and private while SyTUI is developed inside
SyPi. Low-level route, host, interaction, and terminal options remain owned by
`@sytui/host-node`. `runApp` owns process interrupt handlers and consumes raw
Ctrl-C before it can reach application handlers. Use `createApp` when managing
the lifecycle yourself; it does not install process handlers. The source
remains caller-owned; dispose it when its application lifecycle ends.

The package root is the public convenience surface: `createApp`, `runApp`,
`createSytuiApp`, `runSytuiApp`, and `createSytuiRenderRoot` are the runtime
entrypoints, with their `Sytui*`, source, render, and host-boundary types. The
underlying renderer and interaction-host constructors are intentionally not
re-exported. After building, run `node --test test/public-import.test.mjs` to
verify the compiled root import; the package test command runs this check after
the source suite.
