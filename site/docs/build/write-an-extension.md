# Write an extension

Start with the guided path: [Create an extension](../extend/create-an-extension.md).

An extension is an npm package that adds tools, slash commands, keybindings, screens, and event handlers to a session.

Scaffold a working package from the official template. Run this from a checkout of the SyPi repository:

```bash
npm run ext:create -- sypi-tally /tmp/sypi-tally
```

```
ext: created /tmp/sypi-tally
ext:   /tmp/sypi-tally/.gitignore
ext:   /tmp/sypi-tally/README.md
ext:   /tmp/sypi-tally/index.ts
ext:   /tmp/sypi-tally/package.json
ext:   /tmp/sypi-tally/test.ts
ext: next steps
  cd /tmp/sypi-tally
  npm install
  sypi --extension ./index.ts
  publish guide: https://synthryn.com/sypi/reference/authoring-extensions/
```

The second argument is the target directory. Pass one, so the package does not land inside the checkout. The name must be lowercase and unscoped: letters, digits, hyphens, dots, and underscores, starting with a letter or a digit.

## The complete minimal extension

Four files make the package. Copy them if you are not working from a checkout.

`package.json`:

```json
{
  "name": "sypi-tally",
  "version": "0.0.0",
  "description": "A sypi extension scaffolded from the official template",
  "license": "MIT",
  "files": ["index.ts", "README.md"],
  "type": "module",
  "main": "./index.ts",
  "peerDependencies": {
    "@synthryn/sypi-coding-agent": "0.4.0",
    "@synthryn/sypi-tui": "0.4.0",
    "typebox": "^1"
  },
  "sypi": {
    "extensionApi": ">=0.3 <0.4",
    "extensions": ["index.ts"]
  }
}
```

`index.ts`:

```ts
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import { Type } from "typebox";

export default function (sypi: ExtensionAPI): void {
  // Slash command: /tally <name>
  sypi.registerCommand("tally", {
    description: "Greet a person",
    handler: async (_args, ctx) => {
      ctx.ui.notify("Hello from tally!", "info");
    },
  });

  // Model-facing tool: tally_greet
  sypi.registerTool({
    name: "tally_greet",
    label: "Greet",
    description: "Generate a greeting for a person",
    parameters: Type.Object({
      name: Type.String({ description: "Name to greet" }),
    }),
    execute: async (_toolCallId, params, _signal, _onUpdate, _ctx) => ({
      content: [{ type: "text", text: `Hello, ${params.name}!` }],
      details: {},
    }),
  });
}
```

`test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { createHarness } from "../../../test/harness.ts";
import extension from "./index.ts";

describe("tally extension", () => {
  it("registers the slash command and the tool", async () => {
    const h = createHarness();
    try {
      await h.load(extension);
      expect(h.commands.has("tally")).toBe(true);
      expect(h.tools.has("tally_greet")).toBe(true);
    } finally {
      h.cleanup();
    }
  });

  it("runs the tool and the slash command", async () => {
    const h = createHarness();
    try {
      await h.load(extension);
      const result = await h.callTool("tally_greet", { name: "world" });
      expect(result.content[0]?.text).toBe("Hello, world!");
      await h.runCommand("tally", "world");
      expect(h.notifications[0]?.message).toBe("Hello from tally!");
    } finally {
      h.cleanup();
    }
  });
});
```

`README.md` states what the package adds, what it needs from the machine, and how a person checks it works.

The template derives the slash command name from the package name. It strips a leading `sypi-` and turns every run of other characters into `_`. `sypi-tally` gives the command `tally` and the tool `tally_greet`.

## What you may import

Build against one stable subpath:

```ts
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
```

The loader resolves these specifiers to the host install. Declare the ones you use as peer dependencies, and never bundle them.

| Specifier                                      | Holds                                                                               |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- |
| `@synthryn/sypi-coding-agent/extension-api`    | the extension contract: registration, events, UI, state, security, sandbox, catalog |
| `@synthryn/sypi-coding-agent/extension-ui`     | the shared board, overlay, and layout helpers for the terminal interface            |
| `@synthryn/sypi-coding-agent/extension-report` | the structured bug-report record contract                                           |
| `@synthryn/sypi-coding-agent/session-usage`    | the pure transcript fold and live-output rate tracker                               |
| `@synthryn/sypi-tui`                           | terminal components and `Key`                                                       |
| `typebox`                                      | the schema builder tool parameters use                                              |
| node builtins                                  | `node:fs`, `node:path`, and the rest                                                |

Never import a sibling extension, a deep path into a package, or a product module the package does not export. Moving an internal file in a patch release must not break an installed extension. If you need a capability the extension API does not export, wait for it to be exported. Copying product behavior into your package creates a private dependency that breaks on the next build.

### The module groups behind the subpath

The subpath is a barrel over eighteen groups. Import only what you use.

| Group          | What it gives you                                                                                                                 |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `version`      | the range-grammar checkers `isValidExtensionApiRange` and `satisfiesExtensionApi`                                                 |
| `registration` | `ExtensionAPI`, `ExtensionFactory`, `defineTool`, `ToolDefinition`, tool renderers, provider registration, the `sypi.exec()` seam |
| `hooks`        | `ExtensionContext`, `ExtensionCommandContext`, and the payload, result, and guard types for every event                           |
| `ui`           | `ExtensionUIContext` and the board, overlay, form, segment, and layout helpers                                                    |
| `auth`         | declarative provider auth, the RFC 8628 device flow, and the authorization-code flow                                              |
| `config`       | `readExtConfig`, `coercersFromSchema`, and the gate edits `gateAllows` and `setGateEntry`                                         |
| `state`        | `productStateDir`, `projectStateDir`, `extensionStateDir`, and atomic JSON reads and writes                                       |
| `security`     | bounded safe HTTP, write-intent analysis, project write authority, and secret masking                                             |
| `sandbox`      | the filesystem sandbox config readers, `decideCommand`, and the seatbelt wrappers                                                 |
| `cheap-query`  | auth-map reads, credential validity, cheapest-first resolution, and the failure ring                                              |
| `subagents`    | the roster seed lifecycle, the reviewer cross-vendor rule, and definition loading                                                 |
| `skills`       | `loadSkillsFromDir`, skill types, and prompt-block rendering                                                                      |
| `settings`     | the host `SettingsManager` for global settings                                                                                    |
| `misc`         | hashline tooling, roster inspection, checkpoint, review, report, health check, usage, theme, context capture                      |
| `ask-user`     | the structured `ask_user` question schema, validation, and overlay adapter                                                        |
| `rtk`          | bypass-prefix handling, bash command wrapping, and pluggable bash operations                                                      |
| `catalog`      | catalog document types, layered reads, migration, integrity verification, and search                                              |
| `barrel`       | `EXTENSION_API_VERSION`, the running extension API version                                                                        |

The full generated export list is [the full API export list](../extend/extension-api-surface.md).

## The entry module

The entry module default-exports one function. It takes the extension API object and returns nothing, or a promise of nothing.

```ts
export default function (sypi: ExtensionAPI): Promise<void>;
```

The host calls that function once per load, before the session runs. Register everything inside it.

An entry module may be TypeScript or JavaScript. The host transpiles TypeScript on load and caches the result under the state directory.

If the module does not default-export a function, the load fails and the diagnostic names the path:

```
Extension does not export a valid factory function: ./index.ts
```

## What you can register

Every method below is on the `sypi` object the factory receives.

| Method                                    | Adds                                                |
| ----------------------------------------- | --------------------------------------------------- |
| `registerTool(tool)`                      | a tool the model can call                           |
| `registerCommand(name, options)`          | a slash command                                     |
| `registerShortcut(key, options)`          | a keybinding                                        |
| `registerFlag(name, options)`             | a command-line flag, read back with `getFlag(name)` |
| `registerSettingsTab(tab)`                | an extension-owned tab in Settings                  |
| `registerSettingsRow(row)`                | a declarative row in a Settings tab                 |
| `registerSettingsRoute(route)`            | a routed row in a built-in Settings tab             |
| `registerMessageRenderer(type, renderer)` | how a custom message draws                          |
| `registerEntryRenderer(type, renderer)`   | how a custom session entry draws                    |
| `registerProvider(name, config)`          | a model provider, or an override of one             |
| `unregisterProvider(name)`                | removal of a provider you registered                |

`sypi` also carries session actions: `sendMessage`, `sendUserMessage`, `appendEntry`, `setSessionName`, `getSessionName`, `setLabel`, `exec`, `getActiveTools`, `getAllTools`, `setActiveTools`, `getCommands`, `setModel`, `getThinkingLevel`, `setThinkingLevel`, and the shared `events` bus.

### Add a Settings tab and rows

Settings tabs are host-rendered so extensions inherit the same keyboard, mouse,
responsive layout, search, and statusline icon vocabulary as built-in tabs.
Register the tab before rows that target it:

```ts
sypi.registerSettingsTab({
  id: "extension-lab",
  label: "Lab",
  description: "Experimental controls",
  icon: "gauge",
});

sypi.registerSettingsRow({
  id: "extension-lab-mode",
  tab: "extension-lab",
  group: "Experiments",
  label: "Lab mode",
  description: "Toggle the experimental mode",
  currentValue: () => "off",
  values: ["off", "on"],
  change: async (value, ctx) => {
    ctx.ui.notify(`lab mode: ${value}`, "info");
  },
});
```

Tab and row ids use `extension-` followed by lowercase kebab-case. A row can
target a built-in tab such as `models` or an extension tab. Use `open(ctx)` for
a row that launches a richer extension-owned flow instead of `values` and
`change`. `currentValue()` must be fast and side-effect free; the host calls it
when rebuilding Settings. The `icon` is a key from SyPi’s shared statusline
icon set (`agent`, `gauge`, `warning`, `ultra`, and the other exported names),
not a raw terminal glyph.

### Register a slash command

```ts
sypi.registerCommand("tally", {
  description: "Greet a person",
  handler: async (args, ctx) => {
    ctx.ui.notify(`Hello, ${args}!`, "info");
  },
});
```

The name carries no leading slash. The user types it with one. `args` is the rest of the line as one string.

Set `hidden: true` for a compatibility name that dispatches but stays out of the command palette. Supply `getArgumentCompletions` to fill the autocomplete list for the argument.

The handler receives a command context. It extends the event context with session control that is only safe from a user action: `newSession`, `fork`, `navigateTree`, `switchSession`, `reload`, `waitForIdle`, `getSystemPromptOptions`, and `materializeOptionalPackage`.

### Register a tool

A tool needs five fields: `name`, `label`, `description`, `parameters`, and `execute`. `parameters` is a TypeBox schema. The description is what the model reads.

```ts
sypi.registerTool({
  name: "tally_greet",
  label: "Greet",
  description: "Generate a greeting for a person",
  parameters: Type.Object({
    name: Type.String({ description: "Name to greet" }),
  }),
  execute: async (toolCallId, params, signal, onUpdate, ctx) => ({
    content: [{ type: "text", text: `Hello, ${params.name}!` }],
    details: {},
  }),
});
```

Optional fields change how the tool presents and runs:

| Field                                       | Effect                                                                                                  |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `promptSnippet`                             | one line about the tool in the system prompt's tool list; the tool is omitted from that list without it |
| `promptGuidelines`                          | bullets appended to the prompt guidelines while the tool is active                                      |
| `activity`                                  | the phrase the live activity surface shows while the tool runs                                          |
| `executionMode`                             | `"sequential"` runs the tool alone, `"parallel"` lets it run beside other calls                         |
| `constrainedSampling`                       | a provider-side constrained sampling request; `false` disables it                                       |
| `prepareArguments`                          | coerces raw arguments before schema validation                                                          |
| `prepareExecutionArguments`                 | restores execution-only values after authorization, without changing the audited arguments              |
| `renderCall`, `renderResult`, `renderShell` | the terminal presentation, kept separate from execution                                                 |

Use `defineTool` when you assign a tool to a variable or push it into an array. It keeps the parameter types inferred.

### Register a keybinding and a flag

```ts
import { Key } from "@synthryn/sypi-tui";

sypi.registerShortcut(Key.ctrlShift("u"), {
  description: "Cycle presets",
  handler: async (ctx) => {
    /* ... */
  },
});

sypi.registerFlag("preset", {
  description: "Preset configuration to use",
  type: "string",
});
```

`registerFlag` accepts `"boolean"` or `"string"` and an optional default. Read the value with `sypi.getFlag("preset")`. The user passes `--preset`.

### Register a Settings row

Rows are the declarative settings surface. A row id starts with `extension-` and continues in
lowercase words joined by hyphens. It can target a built-in tab such as `context`, `tools`,
`files`, `shell`, `models`, or `integrations`, or an extension tab registered with
`registerSettingsTab`. The host rejects a malformed or colliding id before Settings draws.

```ts
sypi.registerSettingsRow({
  id: "extension-tally-window",
  tab: "tools",
  group: "loop guard",
  label: "signature window",
  description: "recent calls considered when detecting repeated work",
  currentValue: () => String(readWindow(sypi.readRegistrationScopedSettings("tally"))),
  values: ["6", "12", "20"],
  change: (value, ctx) => {
    ctx.updateScopedSettings("tally", (current) => ({ ...current, window: Number(value) }));
  },
});
```

Use `open(ctx)` instead of `values` and `change` when the row launches a richer extension-owned
picker or board. `currentValue()` must be fast and side-effect free; the host calls it whenever
Settings rebuilds. Read and write through the scoped settings API so global settings and trusted
project overrides keep their normal precedence.

## Events you can subscribe to

Subscribe with `sypi.on(event, handler)`. A handler receives the event and a context, and returns a result or nothing.

**Session**

| Event                    | Fires                                                |
| ------------------------ | ---------------------------------------------------- |
| `project_trust`          | before anything loads, on the project-trust decision |
| `resources_discover`     | after `session_start`, to add resource paths         |
| `session_start`          | when a session starts, loads, or reloads             |
| `session_info_changed`   | when session metadata changes                        |
| `session_before_switch`  | before a switch to another session; can cancel       |
| `session_before_fork`    | before a fork; can cancel                            |
| `session_before_compact` | before compaction; can cancel or replace the result  |
| `session_compact`        | after compaction                                     |
| `session_before_tree`    | before session-tree navigation; can cancel           |
| `session_tree`           | after session-tree navigation                        |
| `session_shutdown`       | before the extension runtime is torn down            |

**Agent and turn**

| Event                | Fires                                                      |
| -------------------- | ---------------------------------------------------------- |
| `before_agent_start` | after the user submits, before the agent loop              |
| `agent_start`        | when the agent loop starts                                 |
| `agent_end`          | when the agent loop ends                                   |
| `agent_settled`      | when no retry, compaction, or queued continuation will run |
| `turn_start`         | at the start of each turn                                  |
| `turn_end`           | at the end of each turn                                    |
| `message_start`      | when a message starts                                      |
| `message_update`     | on each streamed token of an agent message                 |
| `message_end`        | when a message ends; can replace it                        |

**Provider request**

| Event                     | Fires                                                 |
| ------------------------- | ----------------------------------------------------- |
| `context`                 | before each model call; can replace the messages      |
| `before_provider_request` | before the request is sent; can replace the payload   |
| `before_provider_headers` | after headers are assembled, before the HTTP call     |
| `after_provider_response` | after the response arrives, before the stream is read |

**Tools and input**

| Event                   | Fires                                                  |
| ----------------------- | ------------------------------------------------------ |
| `tool_call`             | before a tool executes; can block or patch arguments   |
| `tool_result`           | after a tool executes; can modify the result           |
| `tool_execution_start`  | when a tool starts executing                           |
| `tool_execution_update` | on partial tool output                                 |
| `tool_execution_end`    | when a tool finishes                                   |
| `user_bash`             | when the user runs a command with `!` or `!!`          |
| `input`                 | when user input arrives, before the agent processes it |
| `model_select`          | when a model is selected                               |
| `thinking_level_select` | when the effort level changes                          |

## What a handler gets in `ctx`

The event context carries the session surface an extension may touch, and nothing else.

| Member                                                                  | Gives you                                                      |
| ----------------------------------------------------------------------- | -------------------------------------------------------------- |
| `ui`                                                                    | dialogs, notifications, widgets, footer, header, editor, theme |
| `mode`                                                                  | `"tui"`, `"rpc"`, `"json"`, or `"print"`                       |
| `hasUI`                                                                 | whether a dialog can be shown                                  |
| `cwd`                                                                   | the working directory                                          |
| `sessionManager`                                                        | read-only session access                                       |
| `modelRegistry`, `model`, `thinkingLevel`                               | the active model and effort                                    |
| `isIdle()`, `signal`, `abort()`, `hasPendingMessages()`                 | streaming state                                                |
| `isProjectTrusted()`                                                    | the host's project-trust decision                              |
| `activeProfileName`                                                     | the resolved profile name                                      |
| `readScopedSettings(name)`, `updateScopedSettings(name, fn)`            | your own profile block                                         |
| `getContextUsage()`, `getSystemPrompt()`, `getContextRuntimeSnapshot()` | what the model is about to see                                 |
| `compact(options)`, `shutdown()`, `rewindConversation(id)`              | session operations                                             |
| `providerAuth`, `oauth`, `cheapQuery`, `safeHttpGet(request)`           | host-executed auth, side queries, and network                  |

The host owns every decision behind these. An extension reads a decision; it cannot supply a profile, a credential, a model, or a trust answer of its own.

## Read your own settings

A profile can carry one object block named after your extension. Read it, never the raw profile.

Read it at registration time, while you are defining a tool schema or a flag:

```ts
const config = sypi.readRegistrationScopedSettings("tally");
```

Read it inside a handler, so the active profile and its trusted project layer stay live:

```ts
const config = ctx.readScopedSettings("tally");
```

Both return a frozen copy of one block. The host resolves the working directory, the profile, and project trust first. An untrusted project layer is dropped, leaving the global block or `undefined`. A malformed profile or a non-object block also returns `undefined`.

Use `readExtConfig` to decode the block one key at a time. An absent key takes its default without a word. A present but rejected value takes the default and warns once, namespaced by scope so two extensions with the same key name do not silence each other.

## Where to keep state

Write state under the state directory, never into the user's repository, and never at a path you inferred from the working directory.

| Call                                | Creates                                                          |
| ----------------------------------- | ---------------------------------------------------------------- |
| `extensionStateDir(domain)`         | your global collection at `<state>/<domain>/`                    |
| `projectStateDir(domain, cwd)`      | your per-project collection at `<state>/<domain>/<project-key>/` |
| `readAtomicStateObject(path)`       | one JSON object, or `undefined` when absent or unparsable        |
| `updateAtomicStateObject(path, fn)` | an atomic write with owner-only permissions                      |

A domain starts with a lowercase letter and holds only lowercase letters, digits, and hyphens. An invalid domain is refused before any directory appears. Both calls resolve through `SYPI_CODING_AGENT_DIR` or `~/.sypi` and nothing else.

If your extension needs an account, an API key, a credential, or an external program, say so in the README and in the package metadata. Installation discloses those requirements and takes consent before it writes anything.

## What the approval system covers

The host authorizes tool calls **the model** asks for. It runs that decision after the whole `tool_call` chain, on the exact argument object `execute` receives. The approved arguments are the executed arguments, so a later handler cannot rewrite an approved command into a different one.

Block a call from a `tool_call` handler:

```ts
sypi.on("tool_call", async (event, ctx) => {
  if (event.toolName !== "bash") return undefined;
  return { block: true, reason: "blocked by tally: explain the reason to the model here" };
});
```

`reason` is what the model reads. Write it so the model stops rather than rephrases. To change arguments instead of blocking, mutate `event.input` in place. Later handlers see the mutation, and nothing revalidates it.

A tool you register goes through the same authority a built-in tool does. Your `execute` runs only after the authority allows the call.

The authority does not observe extension code. Extension code runs in this process at the user's uid and reaches `node:fs`, `node:child_process`, and the network directly. Three extension API channels sit outside the gate for that reason: `sypi.exec`, a `registerProvider` base URL, and the provider-traffic hooks. What exists instead is the audit log at `~/.sypi/audit/audit.jsonl`. It records every `sypi.exec` call and its exit status, every provider registration with its base URL, and every provider-traffic hook registration, each attributed to the extension that made it. It never records a credential value.

Two host boundaries are available when you need them:

- `withAuthorizedProjectWrites` guards a project write behind the host's project-trust decision.
- `ctx.safeHttpGet(request)` is the one public network primitive. It takes a GET URL, headers, a byte cap, and an abort signal. The host refuses non-HTTP(S), loopback, private, link-local, multicast, malformed, and DNS-resolved non-public targets, rechecks on each of at most five redirects, and returns bounded bytes.

Installing another package from a command handler goes through `ctx.materializeOptionalPackage(receipt)`. The receipt must carry the exact pending source, the reason, the source's declared requirements, and an accepted disclosure repeating both. Ask the user before you build a receipt. The host refuses a missing, changed, or mismatched receipt before it touches the network.

## Declare the extension API range

The `sypi` object in the package manifest owns extension metadata. It declares the range of extension API versions the package was built against, and the package-relative entry modules.

```json
{
  "sypi": {
    "extensionApi": ">=0.3 <0.4",
    "extensions": ["index.ts"]
  }
}
```

A range is one or more space-separated comparators over a `major.minor` version. Every comparator must hold. The comparators are `=`, `>=`, `>`, `<=`, `<`. A bare `major.minor` means `=`.

| Range        | Means                           |
| ------------ | ------------------------------- |
| `0.3`        | exactly the `0.3` extension API |
| `>=0.3`      | `0.3` or any later line         |
| `>=0.3 <0.4` | `0.3` up to but excluding `0.4` |

The running extension API version is `0.3`, exported as `EXTENSION_API_VERSION`. While the API is provisional, SyPi's own packages declare `>=0.3 <0.4`. The upper bound refuses the next minor line, because a `0.x` minor revision may break the contract.

The declaration comes from the nearest package manifest at or above the entry module. Lookup stops there. A package never inherits a range from a parent workspace or from the product manifest.

The host checks the range before it imports the module, on every load. An install does not settle it: a package can change after installation, and the installed manifest stays the authority.

### Pin the host peers

Host libraries resolve from peer dependencies and are aliased to the host install.

```json
"peerDependencies": {
  "@synthryn/sypi-coding-agent": "0.4.0",
  "@synthryn/sypi-tui": "0.4.0",
  "typebox": "^1"
}
```

`@synthryn/sypi-coding-agent` is the required peer. Add the other two when the package uses those surfaces. Put third-party runtime libraries in `dependencies`. A package install is a production install, so `devDependencies` are absent at runtime.

## Test the package

The scaffolded `test.ts` runs the entry module against a deterministic mock host. `createHarness()` builds an isolated state root, hands your factory a fake extension API object, and records everything the extension registers and does.

| Harness member                                                                     | Use                                                         |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `load(factory)`                                                                    | run your entry module                                       |
| `tools`, `commands`, `shortcuts`, `settingsTabs`, `settingsRows`, `settingsRoutes` | what registered                                             |
| `callTool(name, params)`                                                           | execute one tool                                            |
| `runCommand(name, args)`, `runShortcut(key)`                                       | drive a command or a keybinding                             |
| `emit(event, payload)`                                                             | fire one event and collect every handler result             |
| `emitToolCall(payload)`                                                            | run the `tool_call` chain and return the first block        |
| `authorize(tool, input)`                                                           | drive the real tool authority the way the agent loop does   |
| `runToolCall(payload)`                                                             | the chain and the authority, in the order the loop uses     |
| `emitToolResult(payload)`                                                          | run the `tool_result` chain with the host's patch semantics |
| `queueConfirm`, `queueSelect`, `queueInput`, `queueCustom`                         | answer the next dialog                                      |
| `notifications`, `entries`, `statuses`, `widgets`, `sentMessages`                  | what the extension produced                                 |
| `scopedSettings`                                                                   | the settings block the fake host resolves for you           |
| `cleanup()`                                                                        | restore process state and remove the temporary root         |

Call `cleanup()` in a `finally` block or an `afterEach`. Each harness sets `SYPI_CODING_AGENT_DIR` to its own temporary root and resets the process-global tool authority, so no test inherits another's state.

Run one suite from the repository checkout:

```bash
npx vitest run --config vitest.optional-packages.config.ts packages/extensions/core/sypi-scratch/test.ts
```

```
·····

 Test Files  1 passed (1)
      Tests  5 passed (5)
```

Run every extension suite with `npm run test:optional-packages`.

The harness lives at `packages/coding-agent/test/harness.ts` and is not part of the published package. A package developed outside the checkout cannot import it.

Cover the capabilities the package registers, its failure messages, and its state boundaries. A package that shells out also needs a command test with the executable, the environment, and the clock injected.

## Load it while you work

```bash
sypi --extension ./index.ts
```

`--extension` (`-e`) takes a path and can repeat. `--no-extensions` (`-ne`) turns off discovery while keeping explicit `-e` paths. A path passed this way is never recorded as installed.

The extension set resolves at load time. Run `/reload` to pick up an edit, an install, or a removal without restarting.

## Publish it

The package is an ordinary npm package. `npm publish` puts it where a user can install it.

A user installs a published package with either source form:

- `/extensions install npm:sypi-tally@0.1.0` — an npm spec, taken as written. An exact version pins the install.
- `/extensions install git:github.com/you/sypi-tally@v0.1.0` — a git URL with an optional ref after `@`.

Remote materialization asks for consent before the host fetches or persists anything. An install records the source in product-owned state. It never edits the repository or the product manifest, and it takes effect on the next load.

An entry in the SyPi catalog carries stricter metadata. An official entry must hold an exact npm spec with a sha512 tarball hash, or a git spec with a ref and a full commit sha; a range with both ends; and the matching system-tool requirement. Anything short of that fails closed and the entry is never advertised. The catalog range and the installed manifest range must agree.

## If the extension does not load

Read the diagnostic. Each one names the remedy.

```
tally does not declare sypi.extensionApi - update the extension package for this build
```

Add a `sypi.extensionApi` range to the package manifest.

```
tally has an invalid sypi.extensionApi declaration - set a supported major.minor range
```

The range uses a comparator or a version the grammar does not accept. Use `major.minor` parts with `=`, `>=`, `>`, `<=`, or `<`.

```
tally uses a legacy manifest namespace - remove pi, piConfig, or sypiConfig and declare sypi.extensionApi
```

Delete the old manifest object and declare `sypi`.

```
tally needs extension api >=0.2 <0.3 but this build is 0.3 - update the extension, or run a build in its range
```

Widen the declared range, or run a build inside it. Refusing to load is deliberate. An extension checked against an API it never ran on fails later and less legibly.

## If the extension loads but nothing appears

The profile's `extensions` block gates what runs among what is installed. It only ever subtracts.

```json
{
  "extensions": {
    "enabled": ["tally"],
    "disabled": []
  }
}
```

`enabled` is a whitelist: only those names run. `disabled` is a blacklist: those names are off and everything else runs. An absent, empty, or unreadable gate means enabled — the gate fails open so a malformed profile cannot strip a person's tooling.

The gated name is the directory name for a `<dir>/index.ts` entry, and the file stem for a single-file extension. `sypi-tally/index.ts` gates as `sypi-tally`.

## Next

- [Install an extension](../extend/install-an-extension.md) — what a user does with the package you publish
- [Contribute to SyPi](contribute.md) — the gate a change has to pass before it lands
- [Write a skill](write-a-skill.md) — the lighter option when the behavior is instructions, not code
