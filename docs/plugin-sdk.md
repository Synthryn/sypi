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

`manifest.ts` writes `sypi-plugin.json`, which is what a person reviews before installing.
`pluginManifest` takes commands, tools, hooks, surfaces and `presentation.publish` from the
declarations; pass any other manifest
field to replace its default, such as `requestedCapabilities` or `impact`:

```ts file=manifest.ts
import { writeFileSync } from "node:fs";
import { pluginManifest } from "@synthryn/sypi/sdk/contributions";
import { declarations } from "./src/declarations.ts";

const manifest = pluginManifest(declarations, {
  id: "hello",
  version: "0.1.0",
  displayName: "Hello",
});
writeFileSync("sypi-plugin.json", `${JSON.stringify(manifest, null, 2)}\n`);
```

Say which built files the plugin ships, then build, write the manifest, check and install the
folder. SyPi packs the folder itself:

```sh file=install.sh
npm pkg set 'files[0]=dist/main.js'
npx esbuild src/main.ts --bundle --platform=node --format=esm --target=node22 --outfile=dist/main.js
node manifest.ts
sypi --plugin check .
sypi --plugin install .
```

`check` reports what would refuse the folder. The install prints what the plugin asks for. Then
start `sypi` and type `/hello`. After a change, run the `esbuild` and `node manifest.ts` lines
again, `sypi --plugin remove hello`, and install.

## The start sequence

`definePlugin` does this for you, in this order: handshake, ready, negotiate contributions,
describe the declarations, your `start`, subscribe each `observer` and
`session-event` declaration. A call that arrives earlier waits. A failure in any step ends the
process with the error on stderr.

| You give  | When it runs                                                        |
| --------- | ------------------------------------------------------------------- |
| `start`   | Once, after the declarations are registered                         |
| `invoke`  | For each call of a declared tool or command; a throw fails the call |
| `observe` | For each event of a declared `observer` or `session-event`          |
| `stop`    | Before the process exits; SyPi waits up to half a second for it     |

SyPi starts the process with `SYPI_PLUGIN_PACKAGE` (its identity) and
`SYPI_PLUGIN_REGISTRY_REVISION`, which `definePlugin` reads. In a declaration,
`inputSchemaRevision` and `outputSchemaRevision` must equal the names in `handler.inputContract`
and `handler.outputContract`, or it is refused.

## Where the panel goes

A view with `placement.surface: "session-panel"` is drawn beside the session; the manifest lists
the same surface in `ui.surfaces`. Publishing needs `presentation.publish` in
`requestedCapabilities`. `impact` is your own statement of what the plugin adds to prompts and
model calls; the person reads it before installing, and SyPi does not measure it against you.
