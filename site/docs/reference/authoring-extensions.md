# Authoring Extensions

How to build a sypi extension: from an empty directory to a working,
tested extension, plus a reference for every surface the extension API
offers. The [Contributing page](contributing.md) covers the repository
mechanics (git hooks, the gate, the dev loop); this page covers the code.

The normative contract — declaration, loading, imports, version ranges,
installation — is
[`spec/extension-api.md`](https://github.com/jardo5/sypi/blob/master/spec/extension-api.md).
This page is the tutorial and reference built on top of it; where the two
disagree, the spec wins.

## What an extension is

An extension is a directory under `extensions/` containing at minimum:

- `index.ts` — the entry module. Default-exports one factory taking the
  host extension API object:

  ```ts
  export default function (pi: ExtensionAPI): void | Promise<void>;
  ```

- `README.md` — a one-paragraph description of the domain and its done
  criteria.
- `test.ts` — a mock-loop assertion of the extension's tool and hook
  behavior, built on the shared harness in `test/harness.ts`.

Larger extensions split helpers into sibling files inside the same
directory (`store.ts`, `render.ts`, ...); `index.ts` stays the only entry
point.

The factory runs once per load. Everything the extension does — subscribe
to events, register a tool or command, seed defaults — happens through the
`pi` object it receives. Handlers registered here receive a `ctx`
(`ExtensionContext`) when they fire; hold state in closure variables, and
persist anything that must survive a reload (see the worked example).

**Loading.** An extension listed in the product's `pi.extensions` manifest
(or installed by a user) is resolved at load time. Before import, the
loader checks the active profile's extension gate: a profile-disabled
extension is never imported and never transpiled. An absent or malformed
gate fails open — enabled.

**Imports.** An extension imports shared core modules directly — there is
no core barrel, so each import names the owning module:

```ts
import { mountBoard } from "../../core/tui/board.ts";
import { activeProfile } from "../../core/profile.ts";
```

Any module under `../../core/` is fair game. Importing another extension
is banned, and `npm run boundaries` (part of the gate) fails on it: the
only climbing specifiers an extension file may use are `../../core/*` and
`../../test/harness.ts` (from `test.ts`). Host libraries
(`@synthryn/sypi-coding-agent`, `@synthryn/sypi-tui`, `typebox`) resolve
as peer dependencies against the host install; never bundle them.

## Worked example: from empty directory to working extension

We'll build `sypi-tally`: one session counter the model can bump, a
`/tally` command for the human, a footer status, and persistence across
reload. Small, but it exercises the seams almost every real extension
uses: a tool, a command, an event hook, session-entry persistence, and UI
notifications.

### 1. Create the directory

```bash
mkdir extensions/sypi-tally
```

### 2. Write `index.ts`

```ts
/**
 * sypi-tally — one named session counter. The tool bumps or reads it, the
 * command shows or resets it, and a session entry restores it across
 * reload/resume.
 */
import { Type } from "typebox";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";

const ENTRY_TYPE = "sypi.tally";
const STATUS_KEY = "sypi-tally";

interface TallyEntryData {
  count: number;
}

function isTallyEntry(entry: unknown): entry is { customType: string; data: TallyEntryData } {
  if (typeof entry !== "object" || entry === null) return false;
  const record = entry as Record<string, unknown>;
  return record["type"] === "custom" && record["customType"] === ENTRY_TYPE;
}

const parameters = Type.Object({
  op: Type.Union([Type.Literal("increment"), Type.Literal("read"), Type.Literal("reset")], {
    description: "increment: add one · read: show the count · reset: back to zero",
  }),
});

export default function (pi: ExtensionAPI): void {
  let count = 0;

  const persist = (): void => {
    pi.appendEntry(ENTRY_TYPE, { count } satisfies TallyEntryData);
  };

  const render = (ctx: { ui: { setStatus: (key: string, text?: string) => void } }): void => {
    ctx.ui.setStatus(STATUS_KEY, count === 0 ? undefined : `tally ${count}`);
  };

  pi.registerTool({
    name: "tally",
    label: "Tally",
    description:
      "One session counter. tally op:increment adds one, op:read shows it, op:reset zeroes it.",
    parameters,
    async execute(_id, params, _signal, _onUpdate, ctx) {
      if (params.op === "increment") count += 1;
      if (params.op === "reset") count = 0;
      if (params.op !== "read") {
        persist();
        render(ctx);
      }
      return {
        content: [{ type: "text", text: `tally: ${count}` }],
        details: { count },
      };
    },
  });

  pi.registerCommand("tally", {
    description: "Show or reset the session tally: /tally [reset]",
    handler: async (args, ctx): Promise<void> => {
      if (args.trim() === "reset") {
        count = 0;
        persist();
        render(ctx);
        ctx.ui.notify("tally reset", "info");
        return;
      }
      ctx.ui.notify(`tally: ${count}`, "info");
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    for (const entry of ctx.sessionManager.getEntries()) {
      if (isTallyEntry(entry)) count = entry.data.count;
    }
    render(ctx);
  });
}
```

Things worth noticing, because they generalize:

- **One tool, an `op` union.** A domain registers at most one model-facing
  tool; behavior is selected by a discriminated `op` parameter, not by
  sibling tools. Parameters are a `typebox` schema — the host validates
  arguments against it before `execute` runs, so `params` arrives typed.
- **Command and tool share one state.** `/tally` and the `tally` tool read
  and write the same closure variable, so the human view and the model
  view never diverge.
- **Persistence is a session entry.** `pi.appendEntry` writes a custom
  entry to the session log (never sent to the model); the `session_start`
  hook replays entries to restore state on reload, resume, or fork. No
  files, no state in the user's repository.
- **Wording.** Notifications are one short lowercase line: a past-tense
  receipt as `"info"`, a caught `Error`'s message verbatim as `"warning"`.

### 3. Write `test.ts`

```ts
import { beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../test/harness.ts";
import extension from "./index.ts";

describe("sypi-tally", () => {
  let h: Harness;

  beforeEach(async () => {
    h = createHarness();
    await h.load(extension);
  });

  it("increment bumps the count, sets the footer, and persists an entry", async () => {
    const result = await h.callTool("tally", { op: "increment" });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toBe("tally: 1");
    expect(h.statuses.get("sypi-tally")).toBe("tally 1");
    expect(h.entries.some((e) => e.customType === "sypi.tally")).toBe(true);
  });

  it("/tally reports the count without changing it", async () => {
    await h.callTool("tally", { op: "increment" });
    await h.runCommand("tally");
    expect(h.notifications.at(-1)?.message).toBe("tally: 1");
  });

  it("restores the count from session entries on session_start", async () => {
    h.entries.push({ type: "custom", customType: "sypi.tally", data: { count: 4 } });
    await h.emit("session_start", { type: "session_start", reason: "resume" });
    expect(h.statuses.get("sypi-tally")).toBe("tally 4");
  });

  it("reset zeroes the count and clears the footer", async () => {
    await h.callTool("tally", { op: "increment" });
    await h.runCommand("tally", "reset");
    expect(h.statuses.has("sypi-tally")).toBe(false);
    const read = await h.callTool("tally", { op: "read" });
    expect(read.content[0]?.text).toBe("tally: 0");
  });
});
```

Run it:

```bash
npx vitest run extensions/sypi-tally
```

### 4. Write `README.md`

One paragraph: what the domain is, what the extension registers, and its
done criteria. See any shipped extension's README for the shape.

### 5. Register it in the manifest

Add the entry module to the `pi.extensions` array in the repository root
`package.json`:

```json
"extensions/sypi-tally/index.ts"
```

That is the shipped default set. An extension meant to be optional —
installed by choice via `/ext` — is instead left out of the manifest and
given its own `package.json` (see
[Packaging an optional extension](#packaging-an-optional-extension)).

### 6. See it running

```bash
npm run dev:install     # point the installed harness at this checkout
```

Start a new session: `/tally` answers, and the model can call the `tally`
tool. The loop from here is edit, start a new session, see the edit —
nothing is copied or rebuilt. Details and caveats:
[Contributing → Running the harness against your working tree](contributing.md#running-the-harness-against-your-working-tree).

### 7. Pass the gate

```bash
npm run check
```

Typecheck, lint, format, boundaries, naming, and every `test.ts` must be
green before the extension is done.

## The API surface

The types below come from `@synthryn/sypi-coding-agent`; import them with
`import type`. The three objects an author touches are the factory's `pi`
(`ExtensionAPI`), the per-event `ctx` (`ExtensionContext`), and `ctx.ui`
(`ExtensionUIContext`).

### Events — `pi.on(event, handler)`

Handlers receive `(event, ctx)` and may be sync or async. For events with
a result type, returning a value participates in the outcome; returning
nothing passes. Multiple extensions' handlers chain in load order.

**Startup and trust**

| Event                | Fires                                            | Handler may return                                     |
| -------------------- | ------------------------------------------------ | ------------------------------------------------------ |
| `project_trust`      | when the host needs a trust decision for the cwd | `{ trusted: "yes" \| "no" \| "undecided", remember? }` |
| `resources_discover` | after `session_start`, on startup and reload     | extra `skillPaths` / `promptPaths` / `themePaths`      |

**Session lifecycle**

| Event                    | Fires                                                                                           | Handler may return                                   |
| ------------------------ | ----------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `session_start`          | session started, loaded, or reloaded (`event.reason`: `startup`/`reload`/`new`/`resume`/`fork`) | —                                                    |
| `session_info_changed`   | session name set or cleared                                                                     | —                                                    |
| `session_before_switch`  | before switching sessions                                                                       | `{ cancel?: true }`                                  |
| `session_before_fork`    | before forking at an entry                                                                      | `{ cancel?, skipConversationRestore? }`              |
| `session_before_compact` | before compaction (`reason`: `manual`/`threshold`/`overflow`)                                   | `{ cancel? }` or a full replacement `compaction`     |
| `session_compact`        | after compaction                                                                                | —                                                    |
| `session_before_tree`    | before session-tree navigation                                                                  | `{ cancel? }`, a `summary`, or instruction overrides |
| `session_tree`           | after session-tree navigation                                                                   | —                                                    |
| `session_shutdown`       | before teardown on quit, reload, or session replacement                                         | —                                                    |

**Agent loop and provider seams**

| Event                                              | Fires                                                                               | Handler may return                                      |
| -------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `before_agent_start`                               | after the user submits, before the loop; carries prompt and assembled system prompt | a message to inject and/or a `systemPrompt` replacement |
| `context`                                          | before each LLM call, with the message array                                        | `{ messages }` to replace what is sent                  |
| `before_provider_request`                          | before the request payload goes to the provider                                     | a replacement payload                                   |
| `before_provider_headers`                          | after headers are assembled; mutate `event.headers` in place (`null` deletes)       | — (return ignored)                                      |
| `after_provider_response`                          | on response receipt, before the stream is consumed                                  | —                                                       |
| `agent_start` / `agent_end`                        | loop start / loop end (with final messages)                                         | —                                                       |
| `agent_settled`                                    | after the run fully settles — no retry, compaction, or queued continuation pending  | —                                                       |
| `turn_start` / `turn_end`                          | each turn boundary (index, final message, tool results)                             | —                                                       |
| `message_start` / `message_update` / `message_end` | message lifecycle; `update` streams token deltas                                    | `message_end` may replace the message                   |

**Tool seams**

| Event                                       | Fires                                                                       | Handler may return                                |
| ------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------- |
| `tool_call`                                 | before a tool executes; `event.input` is mutable — patch arguments in place | `{ block: true, reason? }` to refuse              |
| `tool_execution_start` / `_update` / `_end` | around execution, with streaming partials                                   | —                                                 |
| `tool_result`                               | after execution                                                             | a patch: `content`, `details`, `isError`, `usage` |

`tool_call` and `tool_result` are typed per built-in tool
(`bash`, `read`, `edit`, `write`, `grep`, `find`, `ls`); narrow with the
exported `isToolCallEventType(name, event)` guard rather than comparing
`toolName` directly.

**Model and input**

| Event                   | Fires                                             | Handler may return                                                                    |
| ----------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `model_select`          | model changed (`source`: `set`/`cycle`/`restore`) | —                                                                                     |
| `thinking_level_select` | thinking level changed                            | —                                                                                     |
| `user_bash`             | user ran a `!` / `!!` shell command               | custom `operations`, or a full replacement `result`                                   |
| `input`                 | user input received, before processing            | `{ action: "continue" }`, `{ action: "transform", text }`, or `{ action: "handled" }` |

### Registering a tool — `pi.registerTool(definition)`

The model-facing surface. One per domain, selected by an `op` union.
`ToolDefinition` fields:

| Field                                        | Meaning                                                                                             |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `name`, `label`, `description`               | wire name for LLM calls, UI label, LLM-facing description                                           |
| `parameters`                                 | `typebox` schema; arguments are validated before `execute`                                          |
| `execute(id, params, signal, onUpdate, ctx)` | the work; returns `{ content, details?, isError? }`; honor `signal`, stream partials via `onUpdate` |
| `promptSnippet`, `promptGuidelines`          | optional lines contributed to the default system prompt while the tool is active                    |
| `prepareArguments`                           | optional shim normalizing raw arguments before validation                                           |
| `executionMode`                              | `"sequential"` or `"parallel"` override for this tool                                               |
| `constrainedSampling`                        | optional provider-side constrained sampling request                                                 |
| `renderCall`, `renderResult`, `renderShell`  | custom TUI rendering for the call/result rows                                                       |

Remember the cost model: every registered tool's schema rides in the
request prefix on every turn. A description is not free prose.

### Commands, shortcuts, flags

| Method                                                                      | What it does                                                                              |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `registerCommand(name, { description?, handler, getArgumentCompletions? })` | a `/name` command; handler gets `(args, ctx)` where `ctx` is the extended command context |
| `registerShortcut(key, { description?, handler })`                          | a keyboard shortcut                                                                       |
| `registerFlag(name, { type, default?, description? })` / `getFlag(name)`    | a CLI flag and its value                                                                  |

Command UX rules — when a bare command opens a board, when a fast path is
allowed, wording, legends — are repository law; see the board convention
in [`docs/extensions-map.md`](https://github.com/jardo5/sypi/blob/master/docs/extensions-map.md).

### Messages and entries

| Method                                                               | What it does                                                                                                                          |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `sendMessage({ customType, content, display?, details? }, options?)` | inject a custom message into the session; `options.triggerTurn` starts a turn, `deliverAs`: `"steer"` \| `"followUp"` \| `"nextTurn"` |
| `sendUserMessage(content, options?)`                                 | send as the user; always triggers a turn; `deliverAs` queues it while streaming                                                       |
| `appendEntry(customType, data?)`                                     | append a custom session entry for persistence — never sent to the model                                                               |
| `registerMessageRenderer(customType, renderer)`                      | custom TUI rendering for your custom messages                                                                                         |
| `registerEntryRenderer(customType, renderer)`                        | custom TUI rendering for your custom entries                                                                                          |

### Session metadata, tools, model

| Method                                                         | What it does                                                    |
| -------------------------------------------------------------- | --------------------------------------------------------------- |
| `setSessionName(name)` / `getSessionName()`                    | the display name in the session selector                        |
| `setLabel(entryId, label)`                                     | set or clear a bookmark label on an entry                       |
| `exec(command, args, options?)`                                | run a child process; returns `{ stdout, stderr, code, killed }` |
| `getActiveTools()` / `getAllTools()` / `setActiveTools(names)` | inspect or narrow the active tool set                           |
| `getCommands()`                                                | available slash commands                                        |
| `setModel(model)`                                              | switch model (false when no credential resolves)                |
| `getThinkingLevel()` / `setThinkingLevel(level)`               | thinking level, clamped to model capabilities                   |
| `registerProvider(...)` / `unregisterProvider(name)`           | add or override a model provider — but see below                |
| `events`                                                       | a shared event bus for extension-to-extension signals           |

**Provider registration.** For a subscription OAuth login, do not
hand-roll `registerProvider`. Declare a `ProviderAuthSpec` and let
`installProviderAuth` from `core/provider-auth.ts` compile it into the
login, refresh, and registration; `sypi-kimi-oauth` is the reference
registration. Identity headers a spec declares are a wire contract.

### The handler context — `ctx`

Every handler and `execute` receives an `ExtensionContext`:

| Member                                     | Meaning                                                                                             |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `ui`                                       | the UI context (next section)                                                                       |
| `mode` / `hasUI`                           | `"tui"` \| `"rpc"` \| `"json"` \| `"print"`; whether dialogs work — guard terminal-only UI on these |
| `cwd`                                      | current working directory                                                                           |
| `sessionManager`                           | read-only session access: `getEntries()`, `getSessionFile()`, branch and leaf queries               |
| `model` / `modelRegistry` / `scopedModels` | current model (may be undefined), registry, session-scoped set                                      |
| `thinkingLevel`                            | current thinking level, when provided                                                               |
| `isIdle()` / `signal` / `abort()`          | streaming state, its abort signal, and the kill switch                                              |
| `isProjectTrusted()`                       | whether project-local trust is active                                                               |
| `hasPendingMessages()`                     | queued messages waiting                                                                             |
| `getContextUsage()`                        | `{ tokens, contextWindow, percent }` or undefined                                                   |
| `compact(options?)`                        | trigger compaction without awaiting                                                                 |
| `getSystemPrompt()`                        | the current effective system prompt                                                                 |
| `shutdown()`                               | graceful quit                                                                                       |

Command handlers get `ExtensionCommandContext`, which adds session
control safe only in user-initiated flows: `waitForIdle()`,
`newSession()`, `fork()`, `switchSession()`, `navigateTree()`,
`reload()`, `getSystemPromptOptions()`. After `newSession`, `fork`,
`switchSession`, or `reload`, a captured `pi` or `ctx` is stale — every
later access throws. Use the fresh context passed to `withSession`
callbacks instead.

### The UI context — `ctx.ui`

| Member                                                                                                           | What it does                                                |
| ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `notify(message, type?)`                                                                                         | one-line notification: `"info"` \| `"warning"` \| `"error"` |
| `confirm(title, message)` / `select(title, options)` / `input(title, placeholder?)`                              | linear one-shot dialogs                                     |
| `custom(factory, options?)`                                                                                      | mount a focus-owning component; `overlay: true` floats it   |
| `editor(title, prefill?)`                                                                                        | a multi-line text editor                                    |
| `setStatus(key, text?)` / `setWidget(key, content?, options?)`                                                   | footer status segment; widget above/below the editor        |
| `setFooter(factory?)` / `setHeader(factory?)`                                                                    | replace the footer/header component                         |
| `setTitle(title)`                                                                                                | terminal title                                              |
| `setWorkingMessage(msg?)` / `setWorkingVisible(v)` / `setWorkingIndicator(opts?)` / `setHiddenThinkingLabel(l?)` | streaming loader control                                    |
| `setEditorText(text)` / `getEditorText()` / `pasteToEditor(text)`                                                | core input editor access                                    |
| `setEditorComponent(factory?)` / `getEditorComponent()`                                                          | replace the input editor wholesale                          |
| `addAutocompleteProvider(factory)`                                                                               | stack autocomplete behavior                                 |
| `theme` / `getAllThemes()` / `getTheme(name)` / `setTheme(nameOrTheme)`                                          | theming                                                     |
| `getToolsExpanded()` / `setToolsExpanded(v)`                                                                     | tool-output expansion state                                 |
| `onTerminalInput(handler)`                                                                                       | raw terminal input tap (interactive mode only)              |

Do not build selection UIs on `ctx.ui.custom` directly. Standing state
opens as a **board** through `mountBoard` (`core/tui/board.ts`); closed-set
choices go through `pickValue` (`core/picker.ts`); settled tool calls
render through `frameCard` (`core/card.ts`). `ctx.ui.select` / `input` are
for linear one-shot flows only. Local replicas of any kit surface are
banned; measure widths only through `core/tui` helpers.

### Shared core modules

An extension imports the owning module directly. The ones most extensions
reach for:

| Module                                                                | Provides                                                                    |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `core/paths.ts`                                                       | every canonical state location — always derive paths here, never hardcode   |
| `core/profile.ts`                                                     | the active profile and its typed fields — all user configuration lives here |
| `core/state.ts`                                                       | read/write helpers for `<state>/<domain>.json` singletons                   |
| `core/tui/board.ts`, `core/picker.ts`, `core/card.ts`                 | the UI kit: boards, pickers, cards                                          |
| `core/toolcard.ts`                                                    | standard collapsed/expanded tool-call rendering (`toolCardRenderers`)       |
| `core/width.ts`, `core/tui/`                                          | width measurement and TUI primitives                                        |
| `core/secrets.ts`                                                     | keyring or `0600`-file secret storage                                       |
| `core/provider-auth.ts`, `core/oauth-code.ts`, `core/oauth-device.ts` | declarative subscription logins and OAuth grants                            |
| `core/llm-child.ts`                                                   | run a child LLM session                                                     |
| `core/session-usage.ts`, `core/tokens.ts`                             | token accounting over session entries                                       |
| `core/gate.ts`                                                        | deterministic verification guards                                           |

The full per-extension map of core imports is
[`docs/extensions-map.md`](https://github.com/jardo5/sypi/blob/master/docs/extensions-map.md).

### Conventions that bind extensions

The repository laws in
[`AGENTS.md`](https://github.com/jardo5/sypi/blob/master/AGENTS.md) apply
in full; the ones extension authors trip over:

- **One model-facing tool per domain**, behavior on an `op` union (L9).
- **No state in the user's repository** (L11): session state goes in
  session entries; global state under the paths `core/paths.ts` resolves.
- **Seed safely** (L13): bundled defaults are seeded write-if-absent on
  `session_start`, idempotently; user edits are preserved.
- **Strict TypeScript** (L6): no `any`, no non-null assertions, explicit
  return types on exports, validate external input with `typebox`.
- **UI contract** (L15/L16): lowercase wording, key legends, empty states,
  keyboard and mouse both first-class, kit surfaces only.
- **Names** (L2): run `npm run naming`; a new dependency needs
  `npm run naming:deps` after the manifest change.

## Packaging an optional extension

An extension outside the shipped default set carries its own
`package.json` next to its `index.ts`:

```json
{
  "name": "sypi-example",
  "version": "0.0.0",
  "private": true,
  "keywords": ["pi-package"],
  "type": "module",
  "peerDependencies": {
    "@synthryn/sypi-coding-agent": "*",
    "typebox": "*"
  },
  "pi": {
    "extensionApi": ">=0.1",
    "extensions": ["index.ts"]
  }
}
```

`pi.extensionApi` declares the range of extension-API versions the
extension was built against — one or more space-separated comparators
(`=`, `>=`, `>`, `<=`, `<`) over a `major.minor`, a bare version meaning
exactly that line. A build outside the range refuses to load the
extension, non-fatally, naming both the range and the running version.
Installing a directory that declares no range is refused with the remedy
stated. The grammar and both diagnostics: `spec/extension-api.md` §4.

Users install with `/ext install <name|source>` — a short name resolves
through the published index; anything else (`git:`, `npm:`, `https:`, or
a local path) is taken verbatim. Installing records one source string in
the host's settings, never the product manifest, and takes effect on the
next load.

One current limit, owned by the core-absorption work: an extension living
outside this repository cannot yet resolve the shared core by a stable
specifier, so out-of-tree extensions are limited to the host API and
their own code. Bundled-in-tree extensions (including optional ones in
this repository) import core normally.

## Testing an extension

`test/harness.ts` provides a zero-token, deterministic fake `pi` + `ctx`.
`createHarness()` points all state at a temporary directory (it sets
`PI_CODING_AGENT_DIR`), so tests never touch real user state.

| Harness member                                                                                 | Use it to                                                                             |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `load(factory)`                                                                                | run your extension's default export against the fake `pi`                             |
| `callTool(name, params)`                                                                       | invoke a registered tool's `execute`                                                  |
| `runCommand(name, args?)` / `runShortcut(key)`                                                 | invoke a registered command or shortcut                                               |
| `emit(event, payload)`                                                                         | fire any event at your handlers                                                       |
| `emitToolCall(payload)` / `emitToolResult(payload)`                                            | drive the `tool_call` block chain / the `tool_result` patch chain with host semantics |
| `runToolCall(payload)`                                                                         | `tool_call` chain plus the real authorization step, in loop order                     |
| `authorize(toolName, input)`                                                                   | the authorization step alone                                                          |
| `tools`, `commands`, `shortcuts`                                                               | what got registered                                                                   |
| `entries`, `statuses`, `widgets`, `notifications`, `sentMessages`, `themesSet`, `compactCalls` | recorded side effects                                                                 |
| `queueConfirm/Select/Input/Custom(value)`                                                      | script upcoming dialog answers                                                        |
| `hasUI`, `mode`, `projectTrusted`, `model`, `cwd`                                              | shape the fake host                                                                   |
| `invalidate()`                                                                                 | mark `pi`/`ctx` stale to assert post-replacement behavior                             |
| `exec` (via the fake `pi`)                                                                     | real child processes, for CLI smoke tests                                             |

What a good `test.ts` asserts:

- **Registration:** the tool/command exists with the surface you meant.
- **Behavior through the seams:** call the tool, run the command, emit
  the events — assert the recorded side effects (`entries`, `statuses`,
  `notifications`, `sentMessages`), not internals.
- **Persistence:** push entries, emit `session_start`, assert restore.
- **Failure paths:** bad arguments return `isError: true` with a usable
  message; a blocked `tool_call` carries its reason.
- **A CLI smoke test** for anything that shells out.

Tests must stay hermetic and deterministic (L20): no real user state,
credentials, network, wall clock, randomness, or cross-test residue.
Inject or mock those boundaries and restore any global a test changes.
The suite runs with `PI_OFFLINE=1` and a file-backed credential store so
nothing prompts or fetches.

```bash
npx vitest run extensions/sypi-tally   # one extension
npm run smoke                          # every extension's test.ts
npm run check                          # the full gate — the definition of done
```

## Shipping checklist

- [ ] `index.ts` default-exports the factory; imports only core modules
      (direct paths) and peer-resolved host libraries
- [ ] at most one model-facing tool, `op`-discriminated
- [ ] `README.md` — one paragraph, with done criteria
- [ ] `test.ts` on the shared harness; CLI smoke test if it shells out
- [ ] listed in `pi.extensions` (shipped) or carrying its own
      `package.json` with `pi.extensionApi` (optional)
- [ ] `npm run check` green
