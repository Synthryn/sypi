# Test an extension

## Develop in a live session

Load the entry module directly:

```bash
sypi --extension ./index.ts
```

Try each thing the package registers:

- run the slash command and its argument forms
- watch the tool run, and its failure messages
- exercise the Settings row, the keybinding, and the flag
- use the session actions a handler gets in `ctx`

Run `/reload` after each edit. The extension set re-resolves at load time, so an edit applies without restarting.

## Run the harness test

The scaffold ships `test.ts`. It runs the entry module against a deterministic mock host. Run it from inside the SyPi repository checkout:

```bash
npx vitest run packages/coding-agent/examples/extensions/sypi-tally/test.ts
```

The test imports the harness from a repo-internal path:

```ts
import { createHarness } from "../../../test/harness.ts";
```

That path resolves to `packages/coding-agent/test/harness.ts`, which is not part of the published package. A package developed outside the checkout cannot run this test. The mock host is hermetic: it uses a temporary state root and never touches real user state.

## What the harness asserts

The scaffolded test covers registration and behavior:

```ts
const h = createHarness();
try {
  await h.load(extension);
  expect(h.commands.has("tally")).toBe(true);
  expect(h.tools.has("tally_greet")).toBe(true);

  const result = await h.callTool("tally_greet", { name: "world" });
  expect(result.content[0]?.text).toBe("Hello, world!");

  await h.runCommand("tally", "world");
  expect(h.notifications[0]?.message).toBe("Hello from tally!");
} finally {
  h.cleanup();
}
```

`createHarness()` builds an isolated state root. `load(factory)` runs your entry module. `commands`, `tools`, `shortcuts`, and `settingsRoutes` record what registered. `callTool`, `runCommand`, and `runShortcut` drive the behavior. `notifications` records what the extension produced. `cleanup()` restores process state and removes the temporary root; call it in a `finally` block.

Each harness sets `SYPI_CODING_AGENT_DIR` to its own temporary root, so no test inherits another's state. The full harness surface is in [Write an extension](../build/write-an-extension.md).

## Typecheck

Install the peer dependencies, then typecheck against the real package:

```bash
npm install
npx tsc --noEmit index.ts
```

The `@synthryn/sypi-coding-agent/extension-api` subpath resolves from the installed host package. A type error that only appears against the real package shows up here, before a user installs it.

## Install and verify

Install a local copy, then run it again from the installed source:

```
/extensions install ./sypi-tally
```

The installer records the source, enables the name in the active profile, and reloads for you. Run the command and the tool once more, now from the installed copy. Remove it the same way:

```
/extensions remove sypi-tally
```

The full install surface is in [Install an extension](install-an-extension.md).

## Next

- [Create an extension](create-an-extension.md) — the guided end-to-end path
- [Publish an extension](publish-an-extension.md) — npm publish, version pins, and attribution
- [Write an extension](../build/write-an-extension.md) — the full authoring reference and the harness table
