/** @jsxImportSource @sytui/react */

import {
  Button,
  EmptyState,
  Input,
  List,
  Popover,
  RichText,
  Stack,
  type UIActionContext,
} from "@sytui/react";
import {
  createActionBinding,
  DialogController,
  dispatchControllerAction,
  filterCommandPaletteItems,
  ListController,
  TextInputController,
  type CommandPaletteItem,
} from "sytui/ui";
import type { UIActionBinding } from "@sytui/jsx";
import { createReactView } from "../presentation/react-bridge.tsx";
import { OwnedAction } from "../presentation/owned-actions.tsx";
import type { RuntimeTranscriptEntry } from "../shell/shell.tsx";
import type { ProfileEditorPeer } from "../profiles/editor.tsx";
import {
  DEFAULT_SESSION_CATALOG_QUERY,
  prepareSessionCatalogQuery,
  type SessionCatalogPage,
  type SessionCatalogQuery,
  type SessionCatalogRow,
} from "../../../../packages/protocol/src/session-catalog.ts";

export interface GlobalSessionSelection {
  readonly query: SessionCatalogQuery;
  readonly row: SessionCatalogRow;
}

export interface GlobalSearchSettingField {
  readonly id: string;
  readonly label: string;
  readonly section: string;
  readonly available: boolean;
  readonly navigate: () => void | Promise<void>;
}

export interface GlobalSearchContext {
  readonly connectionId: string;
  readonly profileId: string;
  readonly uiGeneration: string;
  readonly connected: boolean;
}

const scopes = ["profiles", "sessions", "settings", "commands"] as const;
type Scope = (typeof scopes)[number];

/** The host owns cached category producers, lifecycle and trusted navigation. */
export function createGlobalSearch(options: {
  readonly peer: {
    readonly listProfiles: NonNullable<ProfileEditorPeer["listProfiles"]>;
  };
  readonly invokerId?: string;
  readonly getNavigationCommands?: () => readonly {
    readonly id: string;
    readonly label: string;
    readonly owner: string;
    readonly description?: string;
    readonly available: boolean;
    readonly navigate: () => void | Promise<void>;
    readonly invokeWithText?: (text: string) => void | Promise<void>;
  }[];
  readonly getSettingsFields?: () => readonly GlobalSearchSettingField[];
  readonly onSelectSetting?: (
    navigate: () => void | Promise<void>,
    context: GlobalSearchContext,
  ) => void | Promise<void>;
  readonly searchSessionTitles?: (query: SessionCatalogQuery) => Promise<SessionCatalogPage>;
  readonly onSelectSavedSession?: (
    selection: GlobalSessionSelection,
    context: GlobalSearchContext,
  ) => void;
  readonly getCapturedEntries?: () => readonly RuntimeTranscriptEntry[];
  readonly onSelectCapturedEntry?: (
    entry: RuntimeTranscriptEntry,
    context: GlobalSearchContext,
  ) => void;
  readonly getContext: () => GlobalSearchContext;
  readonly onSelectProfile: (
    profileId: string,
    context: GlobalSearchContext,
  ) => void | Promise<void>;
}) {
  const dialog = new DialogController();
  const query = new TextInputController({ maxLength: 128 });
  const results = new ListController({ items: [] });
  let disposed = false;
  let epoch = 0;
  let context: GlobalSearchContext | undefined;
  let scope: Scope = "profiles";
  let invokerId = options.invokerId ?? "global-search.invoker";
  let searchCaptured = false;
  let capturedEntries: readonly RuntimeTranscriptEntry[] | undefined;
  let captureDisclosure = "";
  let titleDisclosure = "";
  let titleReadActive = false;
  let pendingTitleRead:
    | Readonly<{
        epoch: number;
        context: GlobalSearchContext;
        query: SessionCatalogQuery;
      }>
    | undefined;
  let composerCommandText: string | undefined;
  let items: readonly CommandPaletteItem[] = [];
  let resultCommands: string[] = [];
  let resultBindings: readonly UIActionBinding[] = [];
  const actions: Record<string, (input: UIActionContext) => void | Promise<void>> = {};

  function handlesInputAction(input: UIActionContext): boolean {
    return (
      dialog.snapshot.open &&
      current() &&
      input.commandId === "input.focus" &&
      (input.inputRoute === "keyboard" || input.inputRoute === "pointer")
    );
  }

  actions["input.focus"] = (input) => {
    if (!handlesInputAction(input)) return;
    const result = dispatchControllerAction(query, input);
    if (!result.ok) throw new Error(`Global search input failed: ${result.error.code}`);
  };

  function current(candidate = context): boolean {
    const live = options.getContext();
    return (
      !disposed &&
      live.connected &&
      candidate !== undefined &&
      candidate.connectionId === live.connectionId &&
      candidate.profileId === live.profileId &&
      candidate.uiGeneration === live.uiGeneration
    );
  }

  function clearResults(): void {
    epoch++;
    pendingTitleRead = undefined;
    titleDisclosure = "";
    for (const command of resultCommands) Reflect.deleteProperty(actions, command);
    resultCommands = [];
    resultBindings = [];
    items = [];
    results.setItems([]);
  }

  function close(): void {
    if (disposed) return;
    clearResults();
    context = undefined;
    searchCaptured = false;
    capturedEntries = undefined;
    captureDisclosure = "";
    composerCommandText = undefined;
    dialog.close();
    query.setValue("");
    source.updateState((revision) => revision + 1);
  }

  function prepareResults(): void {
    const value = query.snapshot.value.trim();
    const filter = value.startsWith("/") ? (value.split(/\s/u, 1)[0] ?? "") : value;
    items = filterCommandPaletteItems(items, filter);
    const updated = results.setItems(
      items.map((item) => ({ id: String(item.id), label: item.label })),
    );
    if (!updated.ok) throw new Error(`Global search results failed: ${updated.error.code}`);
    const selectedEpoch = epoch;
    resultBindings = (
      [
        ["previous", ["ArrowUp", "k"]],
        ["next", ["ArrowDown", "j"]],
        ["first", ["Home"]],
        ["last", ["End"]],
        ["scroll", []],
      ] as const
    ).map(([movement, keys]) => {
      const commandId = `global-search.navigation.${selectedEpoch}.${movement}`;
      // prepareResults reruns within an epoch; a repeated id would mount duplicate keyed actions.
      if (!resultCommands.includes(commandId)) resultCommands.push(commandId);
      actions[commandId] = (input) => {
        if (
          input.commandId !== commandId ||
          epoch !== selectedEpoch ||
          !dialog.snapshot.open ||
          !current() ||
          (movement === "scroll"
            ? input.inputRoute !== "pointer" || input.gesture !== "scroll"
            : input.inputRoute !== "keyboard")
        )
          return;
        const result = dispatchControllerAction(results, input, {
          commandId: `selection.${movement}`,
        });
        if (!result.ok) throw new Error(`Global search navigation failed: ${result.error.code}`);
      };
      return createActionBinding({
        commandId,
        title: `${movement} Global search results`,
        keyboardRoutes: keys.map((key) => ({ keys: [key] })),
        pointerRoutes: movement === "scroll" ? [{ gesture: "scroll", button: null }] : [],
      });
    });
  }

  function renderResults(emptyLabel: string) {
    if (items.length === 0) return <EmptyState label="Global search status" message={emptyLabel} />;
    const scrollCommandId = resultBindings.find((binding) =>
      binding.commandId.endsWith(".scroll"),
    )?.commandId;
    return (
      <List
        id={`global-search.results.${epoch}`}
        label="Global search results"
        items={items}
        controller={results}
        navigation={false}
        bindings={resultBindings.filter((binding) => !binding.commandId.endsWith(".scroll"))}
        {...(scrollCommandId === undefined ? {} : { scrollCommandId })}
        maxVisibleItems={5}
        emptyLabel={emptyLabel}
        style={{ layout: { width: { kind: "percent", basisPoints: 10_000 } } }}
      />
    );
  }

  function startTitleRead(): void {
    if (titleReadActive || !pendingTitleRead || !options.searchSessionTitles) return;
    const request = pendingTitleRead;
    pendingTitleRead = undefined;
    titleReadActive = true;
    const eligible = () =>
      epoch === request.epoch &&
      dialog.snapshot.open &&
      scope === "sessions" &&
      !searchCaptured &&
      current(request.context);
    void Promise.resolve()
      .then(() => (eligible() ? options.searchSessionTitles?.(request.query) : undefined))
      .then(
        (page) => {
          if (!eligible() || !page) return;
          titleDisclosure =
            page.nextCursor || page.truncated
              ? "First 32 matching saved sessions only; open Library for more. Titles only, not message contents."
              : "Saved-session titles only, not message contents. Selection opens read-only history navigation.";
          items = page.sessions.slice(0, 32).map((row, index) => {
            const commandId = `global-search.result.${request.epoch}.${index}`;
            resultCommands.push(commandId);
            actions[commandId] = () => {
              if (!eligible()) return;
              close();
              if (current(request.context))
                options.onSelectSavedSession?.({ query: request.query, row }, request.context);
            };
            return {
              id: JSON.stringify(row.identity),
              label: row.metadata.title ?? row.identity.sessionId,
              description: `Saved ${row.recovery} · ${row.profileId ?? "profile unavailable"} · ${row.identity.sessionId}`,
              keywords: ["@sessions", request.query.title],
              commandId,
            };
          });
          prepareResults();
          source.updateState((revision) => revision + 1);
          return undefined;
        },
        () => {
          if (!eligible()) return;
          titleDisclosure = "Saved-session titles unavailable; change query or reopen to retry.";
          source.updateState((revision) => revision + 1);
          return undefined;
        },
      )
      .finally(() => {
        titleReadActive = false;
        startTitleRead();
      });
  }

  function refresh(): void {
    clearResults();
    if (!dialog.snapshot.open) return;
    if (!current()) {
      close();
      return;
    }
    const value = query.snapshot.value.trim();
    const slash = value.startsWith("/");
    const prefix = /^@(\S+)(?:\s|$)/u.exec(value);
    if (slash) scope = "commands";
    else if (prefix) scope = scopes.find((candidate) => candidate === prefix[1]) ?? "profiles";
    const unknownScope = prefix !== null && !scopes.some((candidate) => candidate === prefix[1]);
    if (scope === "profiles" && !unknownScope) {
      const search = (prefix ? value.slice(prefix[0].length) : value).toLowerCase();
      const selectedEpoch = epoch;
      const selectedContext = context;
      if (!selectedContext) return;
      // Filter the whole selected category before the palette bounds its result window.
      items = options.peer
        .listProfiles()
        .filter(
          (profile) =>
            profile.label.toLowerCase().includes(search) ||
            profile.id.toLowerCase().includes(search),
        )
        .map((profile, index) => {
          const commandId = `global-search.result.${selectedEpoch}.${index}`;
          resultCommands.push(commandId);
          actions[commandId] = () => {
            if (epoch !== selectedEpoch || !dialog.snapshot.open || !current()) return;
            if (!options.peer.listProfiles().some((entry) => entry.id === profile.id)) {
              refresh();
              return;
            }
            close();
            if (
              current(selectedContext) &&
              options.peer.listProfiles().some((entry) => entry.id === profile.id)
            ) {
              return options.onSelectProfile(profile.id, selectedContext);
            }
          };
          return {
            id: profile.id,
            label: profile.label,
            description: profile.id,
            keywords: ["@profiles"],
            commandId,
          };
        });
    }
    if (scope === "commands" && !unknownScope && options.getNavigationCommands) {
      const command = slash ? /^\/(\S*)(?:\s+([\s\S]*))?$/u.exec(value) : null;
      const search = (
        slash ? (command?.[1] ?? "") : prefix ? value.slice(prefix[0].length) : value
      ).toLowerCase();
      const commandText = composerCommandText ?? command?.[2];
      const selectedEpoch = epoch;
      const selectedContext = context;
      if (!selectedContext) return;
      items = options
        .getNavigationCommands()
        .filter(
          (entry) =>
            entry.available &&
            (entry.label.toLowerCase().includes(search) || entry.id.toLowerCase().includes(search)),
        )
        .map((entry, index, entries) => {
          const commandId = `global-search.result.${selectedEpoch}.${index}`;
          resultCommands.push(commandId);
          const stillRegistered = () =>
            options
              .getNavigationCommands?.()
              .some(
                (live) =>
                  live.id === entry.id && live.available && live.navigate === entry.navigate,
              );
          actions[commandId] = () => {
            if (epoch !== selectedEpoch || !dialog.snapshot.open || !current()) return;
            if (!stillRegistered()) {
              refresh();
              return;
            }
            close();
            if (current(selectedContext) && stillRegistered())
              return commandText !== undefined && entry.invokeWithText
                ? entry.invokeWithText(commandText)
                : entry.navigate();
          };
          return {
            id: entry.id,
            label: entries.some(
              (other) =>
                other.id !== entry.id && other.label.toLowerCase() === entry.label.toLowerCase(),
            )
              ? `${entry.label} · ${entry.owner}`
              : entry.label,
            description: `${entry.owner} · ${entry.description ?? entry.id}`,
            keywords: ["@commands"],
            commandId,
          };
        });
    }
    if (
      scope === "settings" &&
      !unknownScope &&
      options.getSettingsFields &&
      options.onSelectSetting
    ) {
      const search = (prefix ? value.slice(prefix[0].length) : value).toLowerCase();
      const selectedEpoch = epoch;
      const selectedContext = context;
      if (!selectedContext) return;
      items = options
        .getSettingsFields()
        .filter(
          (field) =>
            field.available &&
            `${field.id} ${field.label} ${field.section}`.toLowerCase().includes(search),
        )
        .map((field, index) => {
          const commandId = `global-search.result.${selectedEpoch}.${index}`;
          resultCommands.push(commandId);
          const stillAvailable = () =>
            options
              .getSettingsFields?.()
              .some(
                (live) =>
                  live.id === field.id &&
                  live.section === field.section &&
                  live.available &&
                  live.navigate === field.navigate,
              );
          actions[commandId] = () => {
            if (epoch !== selectedEpoch || !dialog.snapshot.open || !current()) return;
            if (!stillAvailable()) {
              refresh();
              return;
            }
            close();
            if (current(selectedContext) && stillAvailable())
              return options.onSelectSetting?.(field.navigate, selectedContext);
          };
          return {
            id: field.id,
            label: field.label,
            description: `Show ${field.section} section · ${field.id}`,
            keywords: ["@settings"],
            commandId,
          };
        });
    }
    if (
      scope === "sessions" &&
      !unknownScope &&
      !searchCaptured &&
      options.searchSessionTitles &&
      options.onSelectSavedSession &&
      context
    ) {
      const title = prefix ? value.slice(prefix[0].length) : value;
      try {
        const catalogQuery = prepareSessionCatalogQuery({
          ...DEFAULT_SESSION_CATALOG_QUERY,
          title,
        });
        pendingTitleRead = { epoch, context, query: catalogQuery };
        titleDisclosure = "Loading saved-session titles";
        startTitleRead();
      } catch {
        titleDisclosure = "Invalid saved-session title query; use at most 256 UTF8 bytes.";
      }
    }
    if (
      scope === "sessions" &&
      !unknownScope &&
      searchCaptured &&
      options.getCapturedEntries &&
      options.onSelectCapturedEntry
    ) {
      const search = (prefix ? value.slice(prefix[0].length) : value).toLowerCase();
      captureDisclosure =
        "Enter a query to search visible assistant entries in the current captured window.";
      if (search.length > 0) {
        const entries = options.getCapturedEntries();
        capturedEntries = entries;
        const selectedEpoch = epoch;
        const selectedContext = context;
        if (!selectedContext) return;
        const start = Math.max(0, entries.length - 200);
        let scanned = 0;
        let characters = 0;
        const matches: CommandPaletteItem[] = [];
        for (
          let index = start;
          index < entries.length && characters < 65_536 && matches.length < 20;
          index++
        ) {
          const entry = entries[index];
          scanned++;
          if (!entry || entry.kind !== "assistant") continue;
          const text = entry.content.slice(0, Math.min(2_048, 65_536 - characters));
          characters += text.length;
          const match = text.toLowerCase().indexOf(search);
          if (match < 0) continue;
          const commandId = `global-search.result.${selectedEpoch}.${index}`;
          resultCommands.push(commandId);
          actions[commandId] = () => {
            if (epoch !== selectedEpoch || !dialog.snapshot.open || !current()) return;
            if (options.getCapturedEntries?.() !== entries || entries[index] !== entry) {
              close();
              return;
            }
            close();
            if (
              current(selectedContext) &&
              options.getCapturedEntries?.() === entries &&
              entries[index] === entry
            )
              options.onSelectCapturedEntry?.(entry, selectedContext);
          };
          matches.push({
            id: entry.id,
            label: `Captured entry ${index + 1}`,
            description: text.slice(Math.max(0, match - 24), Math.max(0, match - 24) + 96),
            keywords: ["@sessions", search],
            commandId,
          });
        }
        items = matches;
        captureDisclosure = `Current captured window only: entries ${entries.length === 0 ? 0 : start + 1}–${entries.length}; inspected ${scanned}. Limits: 200 entries, first 2048 characters per assistant entry, 65536 characters total, 20 results. Not stored history or user messages; matches beyond these limits may be omitted.`;
      }
    }
    prepareResults();
    source.updateState((revision) => revision + 1);
  }

  function open(initialQuery = "", commandText?: string, returnFocusId?: string): void {
    if (disposed || !options.getContext().connected) return;
    context = { ...options.getContext() };
    scope = "profiles";
    query.setValue(initialQuery);
    composerCommandText = commandText;
    invokerId = returnFocusId ?? options.invokerId ?? "global-search.invoker";
    dialog.open(invokerId);
    refresh();
  }

  actions["global-search.captured"] = () => {
    if (!dialog.snapshot.open || !current() || scope !== "sessions") return;
    searchCaptured = true;
    query.setValue("@sessions ");
    refresh();
  };
  actions["global-search.open"] = () => open();
  actions["global-search.close"] = close;
  for (const category of scopes) {
    actions[`global-search.scope.${category}`] = () => {
      if (!dialog.snapshot.open || !current()) return;
      searchCaptured = false;
      capturedEntries = undefined;
      captureDisclosure = "";
      scope = category;
      query.setValue(`@${category} `);
      refresh();
    };
  }

  const source = createReactView({
    initialState: 0,
    controllers: { dialog, query, results },
    render: (_revision, host) => {
      const live = dialog.snapshot.open && current();
      const mounted = live
        ? [
            "input.focus",
            "global-search.close",
            "global-search.captured",
            ...scopes.map((category) => `global-search.scope.${category}`),
            ...resultCommands,
          ]
        : [];
      const { columns, rows } = host.viewport;
      // The modal surface covers the viewport; its content is a bounded, centred column.
      const width = Math.max(1, Math.min(columns - 4, 100));
      const paragraph = (text: string) => (
        <RichText columns={width} wrap gap={0} blocks={[{ kind: "paragraph", text }]} />
      );
      return (
        <>
          {["global-search.open", ...mounted].map((commandId) => {
            const handler = actions[commandId];
            return handler ? (
              <OwnedAction key={commandId} commandId={commandId} onAction={handler} />
            ) : null;
          })}
          {options.invokerId ? null : (
            <Button id="global-search.invoker" label="Search" commandId="global-search.open">
              Search
            </Button>
          )}
          <Popover
            label="Global search"
            description="Search one category"
            columns={columns}
            placementColumn={0}
            placementRow={0}
            style={{
              layout: {
                width: { kind: "cells", value: columns },
                height: { kind: "cells", value: rows },
              },
              interaction: { focusable: false },
            }}
            open={live}
            controller={dialog}
            invokerId={invokerId}
            role="dialog"
            layer="modal"
            dismissible
            closeCommandId="global-search.close"
          >
            <Stack
              direction="column"
              style={{
                layout: {
                  width: { kind: "cells", value: columns },
                  height: { kind: "cells", value: rows },
                  justify: "center",
                  align: "center",
                  overflow: "clip",
                },
              }}
            >
              <Stack
                direction="column"
                className="col bg-surface border border-border rounded-lg px-1"
                style={{
                  layout: {
                    width: { kind: "cells", value: width },
                    overflow: "clip",
                  },
                }}
              >
                <Input
                  label="Scoped search"
                  placeholder="@profiles name or id"
                  controller={query}
                  style={{
                    layout: { width: { kind: "percent", basisPoints: 10_000 } },
                  }}
                  bindings={[
                    createActionBinding({
                      commandId: "input.focus",
                      keyboardRoutes: [{ keys: ["Enter"] }],
                      pointerRoutes: [
                        { gesture: "activate", button: "primary" },
                        { gesture: "drag", button: "primary" },
                      ],
                    }),
                    createActionBinding({
                      commandId: "global-search.close",
                      keyboardRoutes: [{ keys: ["Escape"] }],
                      pointerRoutes: [],
                    }),
                  ]}
                />
                {renderResults(
                  scope === "profiles"
                    ? "No matching profiles"
                    : scope === "commands" && options.getNavigationCommands
                      ? "No matching available commands"
                      : scope === "settings" && options.getSettingsFields && options.onSelectSetting
                        ? "No matching available settings"
                        : scope === "sessions" && searchCaptured
                          ? "No matching captured assistant entries"
                          : scope === "sessions" &&
                              options.searchSessionTitles &&
                              options.onSelectSavedSession
                            ? "No matching saved-session titles"
                            : `@${scope} search unavailable`,
                )}
                <Stack
                  direction="row"
                  style={{ layout: { width: { kind: "percent", basisPoints: 10_000 } } }}
                >
                  {scopes.map((category) => (
                    <Button
                      key={category}
                      id={`global-search.scope.${category}`}
                      label={`@${category}`}
                      commandId={`global-search.scope.${category}`}
                      style={{
                        layout: {
                          width: { kind: "percent", basisPoints: 2_500 },
                        },
                      }}
                    >
                      @{category}
                    </Button>
                  ))}
                </Stack>
                <Button label="Close search" commandId="global-search.close" variant="ghost">
                  Close
                </Button>
                {scope === "sessions" && !searchCaptured && titleDisclosure
                  ? paragraph(titleDisclosure)
                  : null}
                {scope === "sessions" &&
                options.getCapturedEntries &&
                options.onSelectCapturedEntry ? (
                  <>
                    <Button
                      label="Search captured assistant entries"
                      commandId="global-search.captured"
                    >
                      Search captured assistant entries
                    </Button>
                    {paragraph(
                      searchCaptured
                        ? captureDisclosure
                        : options.searchSessionTitles
                          ? "Opt in separately to search current captured assistant text instead of saved titles."
                          : "Explicitly opt in to search current captured assistant entries. Session titles and stored history are not searched.",
                    )}
                  </>
                ) : null}
                {paragraph(
                  `Profiles: cached names and ids. ${options.getNavigationCommands ? "Commands: available workspace navigation. " : "Commands: unavailable. "}${options.getSettingsFields && options.onSelectSetting ? "Settings: field names and section navigation. " : "Settings: unavailable. "}${options.searchSessionTitles && options.onSelectSavedSession ? "Sessions: indexed saved titles; captured text requires separate opt-in." : options.getCapturedEntries && options.onSelectCapturedEntry ? "Sessions: current captured assistant entries by explicit opt-in only." : "Sessions: unavailable."}`,
                )}
              </Stack>
            </Stack>
          </Popover>
        </>
      );
    },
  });
  let lastQuery = query.snapshot.value;
  const unsubscribeQuery = query.subscribe(() => {
    const value = query.snapshot.value;
    if (value === lastQuery) return;
    lastQuery = value;
    composerCommandText = undefined;
    refresh();
  });
  function dispose(): void {
    if (disposed) return;
    close();
    disposed = true;
    unsubscribeQuery();
    source.dispose();
    dialog.dispose();
    query.dispose();
    results.dispose();
  }
  return {
    source: { ...source, dispose },
    actions,
    isOpen: () => dialog.snapshot.open,
    open,
    close,
    updateCommands(): void {
      if (dialog.snapshot.open && scope === "commands") refresh();
    },
    // The host calls this on connection/profile/UI generation changes, including disconnect.
    updateContext(): void {
      if (
        dialog.snapshot.open &&
        (!current() ||
          (capturedEntries !== undefined && options.getCapturedEntries?.() !== capturedEntries))
      )
        close();
    },
    dispose,
  };
}
