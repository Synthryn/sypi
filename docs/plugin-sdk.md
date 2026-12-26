# Plugin SDK

Every import, contract and limit is in the [plugin reference](plugin-reference.md). This page
builds one plugin from nothing: a `/hello` command that draws a panel beside the session.

To package settings or ready-made sets of plugins without writing code, see
[plugin bundles](plugin-bundles.md).

`definePlugin` is **experimental**: its shape may change in any release.

## Your first plugin

You need Node (`^22.22.3`, `^24.15.0` or `^26.0.0`). Start an empty folder:

```sh
mkdir hello && cd hello && mkdir src
npm init -y && npm pkg set type=module
npm install --save-dev @synthryn/sypi esbuild
```

`plugin-manifest.json` is what a person reviews before installing:

```json file=plugin-manifest.json
{
  "manifestVersion": 1,
  "displayName": "Hello",
  "identity": {
    "origin": "local:hello",
    "id": "hello",
    "version": "0.1.0",
    "digest": "sha256:0000000000000000000000000000000000000000000000000000000000000000"
  },
  "hostProtocol": "1.x",
  "platforms": ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"],
  "dependencies": [],
  "entry": { "kind": "process", "command": "node", "args": ["dist/main.js"] },
  "runtimes": [{ "kind": "node", "range": "^22.22.3 || ^24.15.0 || ^26.0.0", "managed": false }],
  "commands": [{ "id": "hello", "name": "hello", "description": "Show the hello panel" }],
  "tools": [],
  "hooks": [],
  "ui": { "portable": true, "surfaces": ["session-panel"], "layouts": [] },
  "state": { "schema": 0, "concurrentGenerationWrites": false },
  "requestedCapabilities": ["presentation.publish"],
  "impact": {
    "staticPrompt": [],
    "conditionalPrompt": [],
    "modelCalls": { "beforeInvocation": "none", "afterInvocation": "none" },
    "contextBytes": { "status": "estimated", "value": 0 },
    "tokens": { "status": "estimated", "value": 0 }
  }
}
```

`src/declarations.ts` says what the plugin adds: the command, and the view it draws into.

```ts file=src/declarations.ts
import type { ContributionDescriptor } from "@synthryn/sypi/sdk/contributions";

export const declarations: readonly ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "hello",
    name: "hello",
    description: "Show the hello panel",
    handler: { id: "hello", inputContract: "json-v1", outputContract: "json-v1" },
    placement: { surface: "command-palette", position: 0 },
  },
  {
    kind: "view",
    contributionId: "hello-panel",
    viewId: "hello-panel",
    placement: { surface: "session-panel", position: 0 },
    requiredInteractions: ["group", "text"],
    fallback: { kind: "text", text: "Type /hello." },
    root: {
      kind: "group",
      nodeId: "hello",
      label: "Hello",
      children: [{ kind: "text", nodeId: "line", text: "Type /hello." }],
    },
    actionHandler: null,
  },
];
```

`src/main.ts` is the plugin:

```ts file=src/main.ts
import { definePlugin } from "@synthryn/sypi/sdk/host";
import { declarations } from "./declarations.ts";

definePlugin({
  name: "hello",
  declarations,
  async invoke({ publish }) {
    await publish(
      "hello-panel",
      {
        kind: "group",
        nodeId: "hello",
        label: "Hello",
        children: [{ kind: "text", nodeId: "line", text: "Hello from your plugin." }],
      },
      "Hello from your plugin.",
    );
    return { status: "ok" };
  },
});
```

Build one file, pack it and install it:

```sh
npx esbuild src/main.ts --bundle --platform=node --format=esm --target=node22 --outfile=dist/main.js
tar --format ustar -czf hello.tgz package.json plugin-manifest.json dist/main.js
sypi --plugin install ./hello.tgz
```

The install prints what the plugin asks for. Then start `sypi` and type `/hello`. After a change,
build and pack again, `sypi --plugin remove hello`, and install.

For a shorter loop, `sypi --plugin check .` reports what would refuse the folder, and
`sypi --plugin install .` installs the folder itself.

## The start sequence

`definePlugin` does this for you, in this order: handshake, ready, negotiate contributions,
describe the declarations, your `start`, subscribe each `observer` declaration. A call that
arrives earlier waits. A failure in any step ends the process with the error on stderr.

| You give  | When it runs                                                        |
| --------- | ------------------------------------------------------------------- |
| `start`   | Once, after the declarations are registered                         |
| `invoke`  | For each call of a declared tool or command; a throw fails the call |
| `observe` | For each event of a declared `observer`                             |
| `stop`    | Before the process exits; SyPi waits up to half a second for it     |

## Where the panel goes

A view with `placement.surface: "session-panel"` is drawn beside the session; the manifest lists
the same surface in `ui.surfaces`. Publishing needs `presentation.publish` in
`requestedCapabilities`. `impact` is your own statement of what the plugin adds to prompts and
model calls; the person reads it before installing, and SyPi does not measure it against you.
