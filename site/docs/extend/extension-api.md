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

## Shared TUI component library

Interactive extensions can use the shared terminal UI components from the same
`extension-api` subpath:

```ts
import {
  BoardShell,
  ListDetail,
  createPickerTheme,
} from "@synthryn/sypi-coding-agent/extension-api";
```

Use `ctx.ui.custom()` to mount a component with focus, or use
`ctx.ui.runBoard()` when the host provides the board route. Components own
rendering, keyboard and pointer input, cancellation, invalidation, and
disposal. The host owns the terminal lifecycle. The complete export list is in
the [extension API surface](extension-api-surface.md).

### Choose a surface

| Surface                    | Use it for                                      | Shared behavior                                                                                |
| -------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `Picker`                   | One choice from a fixed list                    | Typed values, selection, empty state, keyboard and pointer selection                           |
| `SearchablePicker`         | One choice from local items with live filtering | Query input, match highlighting, preserved selection, empty state                              |
| `AsyncSearchablePicker`    | Remote or expensive item searches               | Loading, stale-result protection, retry, error, cancellation, and custom matching              |
| `MultiSelect`              | Several choices, bulk actions, or item details  | Toggle state, actions, detail view, submission, empty state, and legends                       |
| `ListDetail`               | A selected list with an inspector pane          | Wide split, narrow stack or active-pane mode, detail scrolling, and mutable items              |
| `BoardShell`               | The outer frame for a board                     | Title, header, body, footer, legend, viewport budgeting, and ready/empty/loading/error slots   |
| `ActionBar` / `ActionList` | A small set of contextual commands              | Caller-owned enabled state, keyboard and pointer activation, wrapping, and derived legends     |
| `SettingsPanel`            | Grouped settings with search or submenus        | Values, groups, filtering, focus, submenu routing, empty and no-match states                   |
| `TextPrompt`               | One line of text with validation                | Prefill, placeholder, status, change notifications, focus, pointer editing, submit, and cancel |
| `ConfirmDialog`            | A single consequential decision                 | Severity-aware defaults, validation, focus, keyboard and pointer parity, and safe cancel       |
| `Form`                     | A staged input, choice, and confirmation flow   | Shared controls, validation, staged values, submit, and all-or-nothing cancellation            |
| `Table`                    | Width-safe rows and columns                     | Selection, column sizing, alignment, truncation, and pointer or keyboard navigation            |
| `Tree`                     | Expandable hierarchical data                    | Expansion, selection, keyboard and pointer navigation, and empty state                         |
| `ScrollFrame`              | A fixed-row viewport for custom detail content  | Wheel and key scrolling, overflow messaging, and bounded rendering                             |
| `SplitPane`                | Custom multi-pane layouts                       | Responsive split, stack or active-pane mode, focus routing, and lifecycle forwarding           |
| `NoticeStack`              | Deduplicated transient feedback                 | Severity, actions, expiry, deterministic scheduling, and compact rendering                     |

Use `Picker` for a short, stable list. Add `SearchablePicker` when the list
needs a query. Use `AsyncSearchablePicker` when loading can block or become
stale. Use `ListDetail` when the selection needs context before the user
commits. Use `BoardShell` around a board that has shared chrome or state slots;
it composes directly with the other components.

### Interaction and responsive contract

The shared components follow one interaction model:

- Every interactive action has a keyboard path and a pointer path. Keep the
  component's focus visible and let `Tab` and `Shift+Tab` move between panes or
  controls.
- `Escape` and `q` are safe cancellation paths where the component supports
  them. Never use `Ctrl+C` as a component shortcut; it remains the terminal
  interrupt.
- Prefer the component's derived legend, or provide a concise `legend` slot.
  Legends should describe the actions available in the current state, not a
  complete key reference.
- Provide an `emptyState` for an empty catalog. For asynchronous surfaces,
  provide loading and error content and a retry action. `BoardShell` exposes
  explicit ready, empty, loading, and error states.
- Render at least 80x24 during development. Shared viewport helpers classify
  fewer than 20 columns as too small, 20 through 59 as stacked, and 60 or more
  as split. Components with a semantic breakpoint, such as `ListDetail`, may
  use a different default and can be configured.
- Use `responsiveViewportMode`, `contentWidth`, `contentRows`, and
  `boundedBodyRows` for custom surfaces. Keep content width-safe and reserve
  rows for titles, borders, status, and legends before rendering the body.

Components forward input and lifecycle state when composed. This means a
`BoardShell` can wrap a `ListDetail`, `AsyncSearchablePicker`, or `SplitPane`
without reimplementing cancel handling or pointer regions.

### Mounting a shared board

The following pattern gives an extension a centered overlay with a responsive
list and detail pane. The full runnable version is
[`shared-tui-board.ts`](extension-examples/shared-tui-board.ts).

```ts
const result = await ctx.ui.custom<View | undefined>(
  (_tui, theme, _keybindings, done) => {
    const detail = new ListDetail<View>({
      items: views,
      listTheme: createPickerTheme(theme),
      renderDetail: ({ item }) => [item.label, "", item.description ?? ""],
      onSelect: ({ value }) => done(value),
      onCancel: () => done(undefined),
    });

    return new BoardShell({
      title: "Project views",
      body: detail,
      placement: "centered",
      legend: (width) => [
        width >= 48 ? "up/down move - enter select - esc cancel" : "up/down enter esc",
      ],
    });
  },
  { overlay: true },
);
```

Use `mountBoard` or `runBoard` for a host-routed board that may run in a
framed TUI, dialog, or headless mode. Use `mountOverlay` or
`mountFramedOverlay` when the extension owns the overlay controller. Use
`modalComponent`, `resolveModalGeometry`, and `ModalSize` for modal geometry;
use `panel` or `panelComponent` for reusable framed content. These helpers
keep focus, cancellation, viewport bounds, and disposal aligned with the host.

### Layout and theme helpers

The layout helpers `box`, `fitLine`, `vstack`, `hstack`, and `padTo` are for
small stateless surfaces. `tuiComponent` adds width-aware caching and explicit
invalidation to a line builder. `composeComponent` is useful when adding
rendered chrome around one child while retaining that child's input and
lifecycle contract.

Use the default theme factories when the host theme is already available:

- `getSelectListTheme`, `getFormTheme`, `getSettingsListTheme`, and
  `getMarkdownTheme` return package defaults.
- `createPickerTheme`, `createFormTheme`, `createSettingsListTheme`, and
  `createMarkdownTheme` bind a caller-owned host theme to shared component
  slots.
- `bindTheme`, `span`, and `Theme` provide lower-level semantic styling.

Use semantic theme roles rather than hard-coded ANSI colors. A custom theme
should remain readable without color and on narrow terminals.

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
