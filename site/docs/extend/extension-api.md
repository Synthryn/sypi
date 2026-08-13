# Extension API

Third-party extension code imports the public surface through one barrel subpath:

```ts
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
```

The loader resolves these specifiers to the host install. Declare the ones you use as peer dependencies, and never bundle them.

| Specifier                                   | Holds                                                                          |
| ------------------------------------------- | ------------------------------------------------------------------------------ |
| `@synthryn/sypi-coding-agent/extension-api` | the extension contract: registration, events, UI, state, security, and catalog |
| `@synthryn/sypi-tui`                        | terminal components and `Key`                                                  |
| `typebox`                                   | the schema builder tool parameters use                                         |
| node builtins                               | `node:fs`, `node:path`, and the rest                                           |

The host package also exports `extension-ui`, `extension-report`, and `session-usage` subpaths used by shipped extensions. All of them resolve to the host install.

## What you may not import

Importing anything else is unsupported. A sibling extension, a deep path into a package, or a product module the package does not export is not a public surface. It can change or fail in any build. If you need a capability the extension API does not export, wait for it to be exported.

## The module groups behind the subpath

The subpath is a barrel over seventeen groups. Import only what you use.

| Group          | What it gives you                                                                                                                             |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`      | the range checkers `isValidExtensionApiRange` and `satisfiesExtensionApi`                                                                     |
| `registration` | `ExtensionAPI`, `ExtensionFactory`, `defineTool`, `ToolDefinition`, `ToolInfo`, tool renderers, provider registration, the `sypi.exec()` seam |
| `hooks`        | `ExtensionContext`, `ExtensionCommandContext`, and the payload, result, and guard types for every event                                       |
| `ui`           | `ExtensionUIContext` and the board, overlay, form, segment, span, and layout helpers                                                          |
| `auth`         | declarative provider auth, the RFC-8628 device flow, and the authorization-code flow                                                          |
| `config`       | `readExtConfig`, `coercersFromSchema`, and the gate edits `gateAllows` and `setGateEntry`                                                     |
| `state`        | `productStateDir`, `projectStateDir`, `extensionStateDir`, and atomic JSON reads and writes                                                   |
| `security`     | bounded safe HTTP, write-intent analysis, project write authority, and secret masking                                                         |
| `sandbox`      | the filesystem sandbox config readers, `decideCommand`, and the seatbelt wrappers                                                             |
| `cheap-query`  | auth-map reads, credential validity, cheapest-first resolution, and the failure ring                                                          |
| `subagents`    | the roster seed lifecycle, the reviewer cross-vendor rule, and definition loading                                                             |
| `skills`       | `loadSkillsFromDir`, skill types, and prompt-block rendering                                                                                  |
| `settings`     | the host `SettingsManager` for global settings                                                                                                |
| `misc`         | hashline tooling, roster inspection, checkpoint, review, report, health check, usage, theme, context capture                                  |
| `ask-user`     | the structured `ask_user` question schema, validation, and overlay adapter                                                                    |
| `rtk`          | bypass-prefix handling, bash command wrapping, and pluggable bash operations                                                                  |
| `catalog`      | catalog document types, layered reads, migration, integrity verification, and search                                                          |

The barrel also exports `EXTENSION_API_VERSION`, the running extension API version, and `VERSION`, the installed package version.

## Versions

A package declares the range of extension API versions it was built against in its manifest:

```json
{
  "sypi": {
    "extensionApi": ">=0.4 <0.5",
    "extensions": ["index.ts"]
  }
}
```

The running version is `0.4`, exported as `EXTENSION_API_VERSION`. A range is one or more space-separated comparators over a `major.minor` version: `=`, `>=`, `>`, `<=`, `<`. A bare `major.minor` means `=`.

The host checks the range before it imports the module, on every load. A package whose range excludes the build is refused with the remedy stated. The gate fails closed: a missing, malformed, unreadable, or incompatible declaration stops the load. The declaration comes from the nearest package manifest at or above the entry module, and lookup stops there.

## The signatures you will call

The entry module receives the extension API object. Every method below is on that object.

```ts
export default function (sypi: ExtensionAPI): void {
  sypi.registerCommand("tally", {
    description: "Greet a person",
    handler: async (args, ctx) => {
      ctx.ui.notify(`Hello, ${args}!`, "info");
    },
  });
}
```

| Method                                 | Signature                                                                                                                               |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `readRegistrationScopedSettings(name)` | `readRegistrationScopedSettings(name: string): Readonly<Record<string, unknown>> \| undefined`                                          |
| `registerCommand(name, options)`       | `registerCommand(name: string, options: Omit<RegisteredCommand, "name" \| "sourceInfo">): void`                                         |
| `registerTool(tool)`                   | `registerTool<TParams extends TSchema, TDetails, TState>(tool: ToolDefinition<TParams, TDetails, TState>): void`                        |
| `registerShortcut(key, options)`       | `registerShortcut(shortcut: KeyId, options: { description?: string; handler: (ctx: ExtensionContext) => Promise<void> \| void }): void` |
| `registerFlag(name, options)`          | `registerFlag(name: string, options: { description?: string; type: "boolean" \| "string"; default?: boolean \| string }): void`         |
| `registerSettingsTab(tab)`             | `registerSettingsTab(tab: SettingsTabRegistration): void`                                                                               |
| `registerSettingsRow(row)`             | `registerSettingsRow(row: SettingsRowRegistration): void`                                                                               |
| `registerSettingsRoute(route)`         | `registerSettingsRoute(route: SettingsRouteRegistration): void`                                                                         |
| `on(event, handler)`                   | `on(event: ExtensionEvent, handler: ExtensionHandler<E, R>): void`                                                                      |

The command options carry `description`, `hidden`, `getArgumentCompletions`, and the `handler`. The handler receives the rest of the line as one string and a command context. Set `hidden: true` for a compatibility name that dispatches but stays out of the palette.

A tool needs five fields: `name`, `label`, `description`, `parameters`, and `execute`. `parameters` is a TypeBox schema. The `execute` signature is:

```ts
execute(
  toolCallId: string,
  params: Static<TParams>,
  signal: AbortSignal | undefined,
  onUpdate: AgentToolUpdateCallback<TDetails> | undefined,
  ctx: ExtensionContext,
): Promise<AgentToolResult<TDetails>>;
```

The event handler type is:

```ts
type ExtensionHandler<E, R = undefined> = (
  event: E,
  ctx: ExtensionContext,
) => Promise<R | void> | R | void;
```

Settings row and route ids start with `extension-` and continue in lowercase words joined by
hyphens. Rows can target `profiles`, `models`, `appearance`, `interaction`, `context`, `tools`,
`files`, `shell`, `integrations`, `extensions`, `permissions`, `diagnostics`, `advanced`, or an
extension tab id. Legacy routes continue to accept their original host categories.

Settings rows are the preferred way to expose a bounded extension configuration. Use `group` to
keep related rows together. `currentValue()` should read through
`readRegistrationScopedSettings`; `change()` should write through
`ctx.updateScopedSettings()` so global and trusted project layering remains intact. Keep a custom
route for richer boards and pickers, or use it as a single "manage details" row alongside simple
declarative toggles.

### Extension-owned Settings example

This extension registers its own tab, a two-value toggle, and a bounded select. Replace
`review-notes` in every `extension-` identifier with a slug unique to your extension. The host
rejects malformed or colliding tab and row registrations.

```ts
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";

const SETTINGS_SCOPE = "extension-review-notes";
const TAB_ID = "extension-review-notes";
const ENABLED_VALUES = ["on", "off"] as const;
const DETAIL_VALUES = ["compact", "balanced", "detailed"] as const;

function detailValue(value: unknown): (typeof DETAIL_VALUES)[number] {
  return DETAIL_VALUES.find((candidate) => candidate === value) ?? "balanced";
}

export default function (sypi: ExtensionAPI): void {
  sypi.registerSettingsTab({
    id: TAB_ID,
    label: "Review notes",
    description: "Configure how review notes are prepared",
    order: 100,
  });

  sypi.registerSettingsRow({
    id: "extension-review-notes-enabled",
    tab: TAB_ID,
    group: "Behavior",
    label: "Enabled",
    description: "Prepare review notes after a run",
    values: ENABLED_VALUES,
    currentValue: () =>
      sypi.readRegistrationScopedSettings(SETTINGS_SCOPE)?.["enabled"] === false ? "off" : "on",
    change: (value, ctx) => {
      ctx.updateScopedSettings(SETTINGS_SCOPE, (current) => ({
        ...(current ?? {}),
        enabled: value === "on",
      }));
    },
  });

  sypi.registerSettingsRow({
    id: "extension-review-notes-detail",
    tab: TAB_ID,
    group: "Behavior",
    label: "Detail",
    description: "Choose how much detail each note includes",
    values: DETAIL_VALUES,
    currentValue: () =>
      detailValue(sypi.readRegistrationScopedSettings(SETTINGS_SCOPE)?.["detail"]),
    change: (value, ctx) => {
      ctx.updateScopedSettings(SETTINGS_SCOPE, (current) => ({
        ...(current ?? {}),
        detail: detailValue(value),
      }));
    },
  });
}
```

The named scope belongs to the active profile. `readRegistrationScopedSettings()` returns that
global profile block with any trusted project override layered on top. `updateScopedSettings()`
updates only the active global profile block and preserves its sibling fields; it never rewrites a
project override. Consequently, a trusted project value continues to win after a global update,
and switching profiles selects a different global block.

Use rows for values that fit a short, fixed `values` list. Use `registerSettingsRoute()` when the
interaction needs a custom board, picker, validation flow, or several dependent fields.

> Warning: Settings values are visible to the user. Never expose credentials, tokens, or values
> derived from secrets in a row, description, label, or custom route. Keep them behind the host
> credential and authentication boundaries.

The full catalog of events, contexts, and options is in [Write an extension](../build/write-an-extension.md).

## Next

- [Create an extension](create-an-extension.md) — the guided end-to-end path
- [Extension lifecycle](extension-lifecycle.md) — from load to unload, and what you can register
- [Extension permissions](extension-permissions.md) — the version gate and what extension code can reach
- [Write an extension](../build/write-an-extension.md) — the full authoring reference
