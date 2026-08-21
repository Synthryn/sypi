# sytui

The private SyTUI convenience entry point for TypeScript applications. It
connects a JSX `AppSource` to the canonical `@sytui/host-node` lifecycle and
renderer; it does not implement a second renderer or terminal backend.

```tsx
/** @jsxImportSource @sytui/jsx */

import { createApp, type AppSource } from "sytui";
import { Text } from "@sytui/ui";

const source: AppSource<{ readonly message: string }> = {
  getSnapshot: () => ({ message: "hello" }),
  render: ({ message }) => <Text>{message}</Text>,
  subscribe: () => () => undefined,
  dispose: () => undefined,
};

const app = createApp({ source, resourceProfile });
await app.app.run();
```

The package is incubator-only and private while SyTUI is developed inside
SyPi. Low-level route, host, interaction, and terminal options remain owned by
`@sytui/host-node`. The source remains caller-owned; dispose it when its
application lifecycle ends.
