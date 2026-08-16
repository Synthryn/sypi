# Extension lifecycle

## Load

The extension runner resolves the declared entries from the package manifest. Each entry in `sypi.extensions` is a package-relative path:

```json
{
  "sypi": {
    "extensionApi": ">=0.4 <0.5",
    "extensions": ["index.ts"]
  }
}
```

The loader transpiles TypeScript on load and caches the result under the state directory. Before it imports the module, the host checks the declared `extensionApi` range. A package outside the build's range is refused with the remedy stated. See [Extension permissions](extension-permissions.md) for the gate.

## The factory runs once

The entry module default-exports one function. The host calls it once per load, before the session runs:

```ts
export default function (sypi: ExtensionAPI): void {
  // register everything here
}
```

Register everything inside the factory. The function may return a promise. If the module does not default-export a function, the load fails and the diagnostic names the path.

A provider registered during this phase is queued and applied once the runner binds its context. After that, `registerProvider` and `unregisterProvider` take effect at once, so a command handler can change providers without a reload.

## What you can register

| Method                                    | Adds                                                |
| ----------------------------------------- | --------------------------------------------------- |
| `registerTool(tool)`                      | a tool the model can call                           |
| `registerCommand(name, options)`          | a slash command                                     |
| `registerShortcut(key, options)`          | a keybinding                                        |
| `registerFlag(name, options)`             | a command-line flag, read back with `getFlag(name)` |
| `registerSettingsTab(tab)`                | an extension-owned tab in Settings                  |
| `registerSettingsRow(row)`                | a declarative row in a Settings tab                 |
| `registerSettingsRoute(route)`            | a row in the Settings screen                        |
| `registerMessageRenderer(type, renderer)` | how a custom message draws                          |
| `registerEntryRenderer(type, renderer)`   | how a custom session entry draws                    |
| `registerProvider(name, config)`          | a model provider, or an override of one             |
| `unregisterProvider(name)`                | removal of a provider you registered                |

The real signatures are in [Extension API](extension-api.md). The `sypi` object also carries session actions: `sendMessage`, `sendUserMessage`, `appendEntry`, `setSessionName`, `getSessionName`, `setLabel`, `exec`, `getActiveTools`, `getAllTools`, `setActiveTools`, `getCommands`, `setModel`, `getThinkingLevel`, `setThinkingLevel`, and the shared `events` bus.

## Events and hooks

Subscribe with `sypi.on(event, handler)`. A handler receives the event and a context, and returns a result or nothing.

| Phase            | Events                                                                                                                                                                                          |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| startup          | `project_trust`, `resources_discover`                                                                                                                                                           |
| session          | `session_start`, `session_info_changed`, `session_before_switch`, `session_before_fork`, `session_before_compact`, `session_compact`, `session_before_tree`, `session_tree`, `session_shutdown` |
| agent and turn   | `before_agent_start`, `agent_start`, `agent_end`, `agent_settled`, `turn_start`, `turn_end`, `message_start`, `message_update`, `message_end`                                                   |
| provider request | `context`, `before_provider_request`, `before_provider_headers`, `after_provider_response`                                                                                                      |
| tools and input  | `tool_call`, `tool_result`, `tool_execution_start`, `tool_execution_update`, `tool_execution_end`, `user_bash`, `input`, `model_select`, `thinking_level_select`                                |

The payload and result types for every event live in the `hooks` group. Some handlers steer the host: a `tool_call` handler can block or patch arguments, and a `message_end` handler can replace the message. The full event catalog is in [Write an extension](../build/write-an-extension.md).

## UI

The `ui` member of a context drives interactive surfaces:

| Member                                                         | Use                                                                            |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `notify(message)`                                              | show a notification                                                            |
| `confirm`, `select`, `input`                                   | a dialog, with a signal and a timeout option                                   |
| `custom(factory)`                                              | a custom component with keyboard focus; `overlay: true` opens it as an overlay |
| `runBoard(options)`                                            | route a framed board through TUI, dialog, or headless presentation             |
| `setStatus`, `setWidget`, `setFooter`, `setHeader`, `setTitle` | chrome rows                                                                    |
| `editor`, `getEditorText`, `setEditorText`                     | the input editor                                                               |
| `theme`, `getTheme`, `setTheme`                                | styling                                                                        |

The `ui` group also exports package-owned helpers: `mountBoard`, `pickValue`, `runForm`, `runBoard`, `mountOverlay`, and `mountFramedOverlay`. `runBoard` on the context is optional; an older host may not provide it, so feature-detect it and fall back to `custom`.

The `sypi-ext` extension shows the pattern. It builds a picker and routes it, falling back to an overlay:

```ts
const chosen = await (typeof ctx.ui.runBoard === "function"
  ? ctx.ui
      .runBoard<PickerResult | undefined>({
        factory: (tui, theme, _keybindings, done) =>
          build(done, (): void => tui.requestRender(), theme.fg),
        frame: {
          title: "extensions",
          size: "fullscreen",
          cancelValue: (): undefined => undefined,
        },
        dialog: async (): Promise<undefined> => undefined,
        headless: (): undefined => undefined,
      })
      .then((run) => run.value)
  : ctx.ui.custom<PickerResult | undefined>(
      (tui, theme, _keybindings, done) => build(done, (): void => tui.requestRender(), theme.fg),
      { overlay: true },
    ));
```

## Enable and disable

The install list decides what exists. The profile gate decides what runs among what exists. The gate only ever subtracts.

```json
{
  "extensions": {
    "enabled": ["tally"],
    "disabled": []
  }
}
```

`enabled` is a whitelist: only those names run. `disabled` is a blacklist: those names are off and everything else runs. An absent, empty, or unreadable gate means enabled, so a malformed profile cannot strip a person's tooling.

The gated name is the directory name for a `<dir>/index.ts` entry, and the file stem for a single-file extension. `sypi-tally/index.ts` gates as `sypi-tally`. An install records its choice in the gate, so a whitelist written before the package existed does not silence it. Read the gate in code with `gateAllows` from the `config` group.

## Reload and unload

The extension set resolves at load time. `/reload` re-reads the manifests, re-checks the ranges, and re-runs the factories. An edit, an install, or a removal takes effect on the next load.

Before the runtime is torn down, the host fires `session_shutdown`. Register a handler to close your own resources:

```ts
sypi.on("session_shutdown", async () => {
  // close files, timers, child processes
});
```

Removal drops the source from the install list and forgets the name in the gate. It does not unload the running code; the new set applies on the next load.

## Next

- [Extension API](extension-api.md) — the import surface and the version contract
- [Extension permissions](extension-permissions.md) — the version gate, the enable gate, and the audit log
- [Create an extension](create-an-extension.md) — the guided end-to-end path
- [Write an extension](../build/write-an-extension.md) — the full authoring reference
