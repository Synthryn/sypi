import {
  Button,
  DialogController,
  Dialog,
  Input,
  List,
  Navbar,
  Panel,
  ResponsiveShell,
  SelectionController,
  Stack,
  TableController,
  Table,
  TabsController,
  Tabs,
  Text,
  TextInputController,
  type ControllerResult,
  type DialogSnapshot,
  type SelectionSnapshot,
  type TextInputSnapshot,
  dispatchControllerAction,
} from "sytui/ui";
import {
  createApp,
  runApp,
  type AppSource,
  type RenderContext,
  type SytuiActionHandlers,
  type SytuiInputBinding,
  type SytuiApp,
  type SytuiAppOptions,
  type UIActionContext,
  type UIElement,
} from "sytui";

export type DashboardTarget = "nav" | "sidebar" | "tabs" | "dialog" | "search" | "data";

const DEFAULT_PUBLIC_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });

const PUBLIC_DATA_ROWS = Object.freeze([
  ["build", "ready", "12s"],
  ["tests", "running", "8s"],
  ["release", "queued", "--"],
  ["docs", "ready", "3s"],
  ["audit", "blocked", "--"],
]);

const PUBLIC_NAV_ITEMS = Object.freeze([
  { controllerId: "101", id: 101n, label: "home" },
  { controllerId: "102", id: 102n, label: "runs" },
  { controllerId: "103", id: 103n, label: "settings" },
]);
const PUBLIC_SIDEBAR_ITEMS = Object.freeze([
  { controllerId: "201", id: 201n, label: "sypi" },
  { controllerId: "202", id: 202n, label: "sytui" },
  { controllerId: "203", id: 203n, label: "docs" },
]);
const PUBLIC_TAB_ITEMS = Object.freeze([
  { controllerId: "301", id: 301n, label: "overview", displayLabel: "ovw" },
  { controllerId: "302", id: 302n, label: "activity", displayLabel: "act" },
  { controllerId: "303", id: 303n, label: "output", displayLabel: "out" },
]);
const TAB_COMPACT_BREAKPOINT = 56;
const PUBLIC_TABLE_ROWS = Object.freeze(
  PUBLIC_DATA_ROWS.map((row, index) => ({
    controllerId: String(401 + index),
    id: BigInt(401 + index),
    cells: row,
  })),
);

export interface PublicDashboardSnapshot {
  readonly target: DashboardTarget;
  readonly status: string;
  readonly searchDisabled: boolean;
  readonly nav: SelectionSnapshot;
  readonly sidebar: SelectionSnapshot;
  readonly tabs: SelectionSnapshot;
  readonly table: SelectionSnapshot;
  readonly dialog: DialogSnapshot;
  readonly search: TextInputSnapshot;
}

export interface PublicDashboardControllers {
  readonly nav: SelectionController;
  readonly sidebar: SelectionController;
  readonly tabs: TabsController;
  readonly table: TableController;
  readonly dialog: DialogController;
  readonly search: TextInputController;
}

export interface PublicDashboardConsumer {
  readonly controllers: PublicDashboardControllers;
  readonly actions: SytuiActionHandlers;
  readonly inputBinding: SytuiInputBinding;
  readonly snapshot: () => PublicDashboardSnapshot;
  readonly source: AppSource<PublicDashboardSnapshot>;
  readonly dispatch: (invocation: PublicCommandInvocation) => ControllerResult<unknown>;
  readonly updateStatus: (status: string) => void;
  readonly setSearchEnabled: (enabled: boolean) => void;
  readonly dispose: () => void;
}

export interface PublicCommandInvocation {
  readonly commandId: string;
  readonly targetId: bigint | null;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
}

type PublicInputEvent = Parameters<SytuiApp<PublicDashboardSnapshot>["interaction"]["dispatch"]>[0];

/**
 * The deliberately small root surface consumed by the example.
 *
 * `createApp` also returns its assembled host and adapter boundaries for
 * diagnostics. A consumer should not depend on those fields, so this root
 * exposes only lifecycle, invalidation, and the bounded interaction evidence
 * needed by the example's input tests.
 */
export type PublicDashboardRoot = Readonly<{
  readonly snapshot: SytuiApp<PublicDashboardSnapshot>["snapshot"];
  readonly start: SytuiApp<PublicDashboardSnapshot>["start"];
  readonly whenIdle: SytuiApp<PublicDashboardSnapshot>["whenIdle"];
  readonly close: SytuiApp<PublicDashboardSnapshot>["close"];
  readonly invalidate: SytuiApp<PublicDashboardSnapshot>["invalidate"];
  readonly interaction: Readonly<{
    readonly artifacts: SytuiApp<PublicDashboardSnapshot>["interaction"]["artifacts"];
    readonly snapshot: SytuiApp<PublicDashboardSnapshot>["interaction"]["snapshot"];
    readonly dispatch: SytuiApp<PublicDashboardSnapshot>["interaction"]["dispatch"];
    readonly dispatchAsync: SytuiApp<PublicDashboardSnapshot>["interaction"]["dispatchAsync"];
  }>;
}>;

export interface PublicDashboardTerminalApp {
  /** Public root facade; assembled `.app`, host, and adapter are not exposed. */
  readonly app: PublicDashboardRoot;
  readonly consumer: PublicDashboardConsumer;
  readonly close: () => ReturnType<PublicDashboardRoot["close"]>;
}

export type PublicDashboardOptions = Omit<
  SytuiAppOptions<PublicDashboardSnapshot>,
  "actions" | "inputBinding" | "inputBindings" | "interaction" | "interactionOptions" | "source"
>;

/**
 * Builds an application-owned source and command bridge from the public
 * facade and UI component packages. The host still owns routing and scene
 * publication; this consumer only maps stable public command IDs to state.
 */
export function createPublicDashboardConsumer(
  initialViewport: Readonly<{
    readonly columns: number;
    readonly rows: number;
  }> = DEFAULT_PUBLIC_VIEWPORT,
): PublicDashboardConsumer {
  const controllers = createPublicDashboardControllers();
  const listeners = new Set<() => void>();
  let target: DashboardTarget = "tabs";
  let status = "ready";
  let searchDisabled = false;
  const viewport = safeViewport(initialViewport);
  let disposed = false;

  function notify(): void {
    for (const listener of listeners) listener();
  }

  const subscriptions = subscribeToPublicDashboardControllers(controllers, notify);
  const snapshot = (): PublicDashboardSnapshot =>
    publicDashboardSnapshot(controllers, target, status, searchDisabled);
  const source = createPublicDashboardSource(
    controllers,
    snapshot,
    listeners,
    () => viewport,
    () => disposed,
    dispose,
  );

  const dispatch = (invocation: PublicCommandInvocation): ControllerResult<unknown> => {
    if (disposed) return failure(publicConsumerDisposedError());
    const result = dispatchPublicCommand(invocation, controllers, (nextTarget) => {
      target = nextTarget;
    });
    if (!result.ok) return result;
    notify();
    return result;
  };

  const actions = createPublicDashboardActions(controllers, (nextTarget) => {
    target = nextTarget;
  });

  const inputBinding: SytuiInputBinding = Object.freeze({
    nodeId: 908n,
    controller: controllers.search,
  });

  function updateStatus(nextStatus: string): void {
    if (disposed || status === nextStatus) return;
    status = nextStatus;
    notify();
  }

  function setSearchEnabled(enabled: boolean): void {
    if (disposed || searchDisabled === !enabled) return;
    searchDisabled = !enabled;
    notify();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const unsubscribe of subscriptions) unsubscribe();
    listeners.clear();
    controllers.nav.dispose();
    controllers.sidebar.dispose();
    controllers.tabs.dispose();
    controllers.table.dispose();
    controllers.dialog.dispose();
    controllers.search.dispose();
  }

  return Object.freeze({
    controllers,
    actions,
    inputBinding,
    snapshot,
    source,
    dispatch,
    updateStatus,
    setSearchEnabled,
    dispose,
  });
}

function createPublicDashboardControllers(): PublicDashboardControllers {
  return Object.freeze({
    nav: new SelectionController({ items: controllerItems(PUBLIC_NAV_ITEMS) }),
    sidebar: new SelectionController({ items: controllerItems(PUBLIC_SIDEBAR_ITEMS) }),
    tabs: new TabsController({ items: controllerItems(PUBLIC_TAB_ITEMS) }),
    table: new TableController({
      items: controllerItems(
        PUBLIC_TABLE_ROWS.map((row) => ({
          controllerId: row.controllerId,
          label: row.cells[0] ?? "row",
        })),
      ),
    }),
    dialog: new DialogController({ focusableIds: ["dialog.confirm", "dialog.cancel"] }),
    search: new TextInputController({ value: "", maxLength: 80 }),
  });
}

function subscribeToPublicDashboardControllers(
  controllers: PublicDashboardControllers,
  notify: () => void,
): readonly (() => void)[] {
  return [
    controllers.nav.subscribe(notify),
    controllers.sidebar.subscribe(notify),
    controllers.tabs.subscribe(notify),
    controllers.table.subscribe(notify),
    controllers.dialog.subscribe(notify),
    controllers.search.subscribe(notify),
  ];
}

function publicDashboardSnapshot(
  controllers: PublicDashboardControllers,
  target: DashboardTarget,
  status: string,
  searchDisabled: boolean,
): PublicDashboardSnapshot {
  return Object.freeze({
    target,
    status,
    searchDisabled,
    nav: controllers.nav.snapshot,
    sidebar: controllers.sidebar.snapshot,
    tabs: controllers.tabs.snapshot,
    table: controllers.table.snapshot,
    dialog: controllers.dialog.snapshot,
    search: controllers.search.snapshot,
  });
}

function createPublicDashboardSource(
  controllers: PublicDashboardControllers,
  snapshot: () => PublicDashboardSnapshot,
  listeners: Set<() => void>,
  viewport: () => Readonly<{ readonly columns: number; readonly rows: number }>,
  isDisposed: () => boolean,
  dispose: () => void,
): AppSource<PublicDashboardSnapshot> {
  return {
    getSnapshot: snapshot,
    subscribe(listener) {
      if (isDisposed()) return () => undefined;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    render: (state, context?: RenderContext) =>
      renderPublicDashboard(state, controllers, context?.viewport ?? viewport()),
    dispose,
  };
}

function createPublicDashboardActions(
  controllers: PublicDashboardControllers,
  setTarget: (target: DashboardTarget) => void,
): SytuiActionHandlers {
  return Object.freeze({
    "nav.select": (context) => handleAction(context, controllers, setTarget),
    "sidebar.select": (context) => handleAction(context, controllers, setTarget),
    "tabs.select": (context) => handleAction(context, controllers, setTarget),
    "table.select": (context) => handleAction(context, controllers, setTarget),
    "dialog.open": () => {
      setTarget("dialog");
      requireController(controllers.dialog.open("open-run-details"));
    },
    "dialog.close": () => {
      setTarget("dialog");
      requireController(controllers.dialog.close());
    },
    "dialog.cancel": () => {
      setTarget("dialog");
      requireController(controllers.dialog.close());
    },
    "dialog.confirm": () => {
      setTarget("dialog");
      requireController(controllers.dialog.close());
    },
  });
}

/** Create a public-facade terminal app around the independent dashboard source. */
export function createPublicDashboardTerminalApp(
  options: PublicDashboardOptions,
): PublicDashboardTerminalApp {
  const consumer = createPublicDashboardConsumer(publicDashboardViewport(options));
  const app = createApp({
    ...options,
    actions: consumer.actions,
    inputBinding: consumer.inputBinding,
    source: consumer.source,
  });
  const publicApp: PublicDashboardRoot = Object.freeze({
    get snapshot() {
      return app.snapshot;
    },
    start: () => app.start(),
    whenIdle: () => app.whenIdle(),
    close: () => app.close(),
    invalidate: () => app.invalidate(),
    interaction: Object.freeze({
      get artifacts() {
        return app.interaction.artifacts;
      },
      get snapshot() {
        return app.interaction.snapshot;
      },
      dispatch: (event: PublicInputEvent) => app.interaction.dispatch(event),
      dispatchAsync: (event: PublicInputEvent) => app.interaction.dispatchAsync(event),
    }),
  });
  return Object.freeze({
    app: publicApp,
    consumer,
    close: async () => {
      try {
        return await publicApp.close();
      } finally {
        consumer.dispose();
      }
    },
  });
}

/** Run the same independent dashboard through the caller-friendly runApp API. */
export async function runPublicDashboardApp(
  options: PublicDashboardOptions,
): Promise<Awaited<ReturnType<typeof runApp>>> {
  const consumer = createPublicDashboardConsumer(publicDashboardViewport(options));
  try {
    return await runApp({
      ...options,
      actions: consumer.actions,
      inputBinding: consumer.inputBinding,
      source: consumer.source,
    });
  } finally {
    consumer.dispose();
  }
}

function renderPublicDashboard(
  state: PublicDashboardSnapshot,
  controllers: PublicDashboardControllers,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): UIElement {
  const tabItems = publicTabItems(viewport.columns);
  return Stack({
    id: 900n,
    label: "sytui dashboard",
    style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
    children: [
      Navbar({
        id: 901n,
        label: "main navigation",
        children: [
          Text({ text: "sytui", tone: "accent" }),
          Button({
            id: 902n,
            label: "open run details",
            commandId: "dialog.open",
            children: Text({ text: "open run" }),
          }),
        ],
      }),
      ResponsiveShell({
        id: 903n,
        label: "workspace",
        columns: viewport.columns,
        narrowMode: "stack",
        sidebarLabel: "projects",
        sidebarWidth: 24,
        sidebar: List({
          id: 904n,
          label: "project list",
          items: PUBLIC_SIDEBAR_ITEMS.map((item) => ({
            id: item.id,
            label: item.label,
            commandId: "sidebar.select",
          })),
          selectedId: selectedId(state.sidebar),
          controller: controllers.sidebar,
        }),
        children: Panel({
          id: 905n,
          label: "run summary",
          style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
          children: [
            Tabs({
              id: 906n,
              label: "views",
              items: tabItems.map((item) => ({
                id: item.id,
                label: item.label,
                displayLabel: item.displayLabel,
                commandId: "tabs.select",
                panel: Text({ text: `${item.label} view`, tone: "muted" }),
              })),
              activeId: selectedId(state.tabs),
              controller: controllers.tabs,
            }),
            Table({
              id: 907n,
              label: "jobs",
              maxVisibleItems: viewport.columns < TAB_COMPACT_BREAKPOINT ? 2 : undefined,
              columns: [
                { id: "name", label: "name" },
                { id: "state", label: "state" },
                { id: "age", label: "age" },
              ],
              rows: PUBLIC_TABLE_ROWS.map((row) => ({
                id: row.id,
                cells: row.cells,
                commandId: "table.select",
              })),
              selectedId: selectedId(state.table),
              controller: controllers.table,
            }),
            Input({
              id: 908n,
              label: "filter jobs",
              placeholder: "type to filter jobs",
              value: state.search.value,
              disabled: state.searchDisabled,
              multiline: true,
              controller: controllers.search,
              style: { layout: { direction: "column", height: { kind: "cells", value: 3 } } },
            }),
            Dialog({
              id: 909n,
              label: "run details",
              description: "choose an action for the selected run",
              controller: controllers.dialog,
              dismissible: true,
              children: Stack({
                children: [
                  Text({ text: "run actions" }),
                  Button({
                    id: 910n,
                    label: "confirm run",
                    commandId: "dialog.confirm",
                    children: Text({ text: "confirm" }),
                  }),
                  Button({
                    id: 911n,
                    label: "cancel run",
                    commandId: "dialog.cancel",
                    children: Text({ text: "cancel" }),
                  }),
                ],
              }),
            }),
            Text({ text: `status: ${state.status}`, tone: "success" }),
            Text({ text: `focus: ${state.target}`, tone: "muted" }),
          ],
        }),
      }),
    ],
  });
}

function publicTabItems(columns: number): readonly {
  readonly id: bigint;
  readonly label: string;
  readonly displayLabel: string;
}[] {
  const compact = columns < TAB_COMPACT_BREAKPOINT;
  return PUBLIC_TAB_ITEMS.map((item) =>
    Object.freeze({
      id: item.id,
      label: item.label,
      displayLabel: compact ? item.displayLabel : item.label,
    }),
  );
}

function safeViewport(
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): Readonly<{ readonly columns: number; readonly rows: number }> {
  return Object.freeze({
    columns: safeViewportDimension(viewport.columns, DEFAULT_PUBLIC_VIEWPORT.columns),
    rows: safeViewportDimension(viewport.rows, DEFAULT_PUBLIC_VIEWPORT.rows),
  });
}

function publicDashboardViewport(
  options: PublicDashboardOptions,
): Readonly<{ readonly columns: number; readonly rows: number }> {
  const explicitViewport = options.render?.defaultViewport;
  if (explicitViewport !== undefined) return safeViewport(explicitViewport);

  const environmentViewport = options.advanced?.environment?.dimensions;
  if (environmentViewport !== undefined) return safeViewport(environmentViewport);

  const output = options.advanced?.output;
  return safeViewport({
    columns: output?.columns ?? DEFAULT_PUBLIC_VIEWPORT.columns,
    rows: output?.rows ?? DEFAULT_PUBLIC_VIEWPORT.rows,
  });
}

function safeViewportDimension(value: number, fallback: number): number {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function dispatchPublicCommand(
  invocation: PublicCommandInvocation,
  controllers: PublicDashboardControllers,
  setTarget: (target: DashboardTarget) => void,
): ControllerResult<unknown> {
  return dispatchPublicAction(publicActionContext(invocation), controllers, setTarget);
}

function dispatchPublicAction(
  context: UIActionContext,
  controllers: PublicDashboardControllers,
  setTarget: (target: DashboardTarget) => void,
): ControllerResult<unknown> {
  switch (publicCommandId(context.commandId)) {
    case "nav.select":
      setTarget("nav");
      return dispatchControllerAction(controllers.nav, context);
    case "sidebar.select":
      setTarget("sidebar");
      return dispatchControllerAction(controllers.sidebar, context);
    case "tabs.select":
      setTarget("tabs");
      return dispatchControllerAction(controllers.tabs, context);
    case "table.select":
      setTarget("data");
      return dispatchControllerAction(controllers.table, context);
    case "dialog.open":
      setTarget("dialog");
      return controllers.dialog.open("open-run-details");
    case "dialog.close":
    case "dialog.cancel":
      setTarget("dialog");
      return controllers.dialog.close();
    case "dialog.confirm":
      setTarget("dialog");
      return closeDialog(controllers.dialog, {
        commandId: context.commandId,
        activated: true,
      });
    case "input.focus":
    case "editor.focus":
      setTarget("search");
      return controllers.search.dispatch({ kind: "command", commandId: "input.focus" });
    case "editor.save":
    case "editor.cancel":
      setTarget("search");
      return success({
        commandId: context.commandId,
        changed: false,
        activated: true,
        snapshot: controllers.search.snapshot,
      });
    default:
      return failure(publicCommandError(context.commandId));
  }
}

function handleAction(
  context: UIActionContext,
  controllers: PublicDashboardControllers,
  setTarget: (target: DashboardTarget) => void,
): void {
  const result = dispatchPublicAction(context, controllers, setTarget);
  if (!result.ok) throw new Error(result.error.remedy);
}

function closeDialog(
  controller: DialogController,
  action: Readonly<{ readonly commandId: string; readonly activated: boolean }>,
): ControllerResult<unknown> {
  const closed = controller.close();
  if (!closed.ok) return closed;
  return success({
    commandId: action.commandId,
    changed: true,
    activated: action.activated,
    snapshot: closed.value,
  });
}

function publicCommandId(commandId: string): string {
  return commandId.split("@", 1)[0] ?? commandId;
}

function publicActionContext(invocation: PublicCommandInvocation): UIActionContext {
  const nodeId = invocation.targetId?.toString(10) ?? "0";
  if (invocation.inputRoute === "pointer") {
    return {
      actionId: nodeId,
      commandId: invocation.commandId,
      inputRoute: "pointer",
      nodeId,
      gesture: "activate",
      button: "primary",
    };
  }
  if (invocation.inputRoute === "keyboard") {
    return {
      actionId: nodeId,
      commandId: invocation.commandId,
      inputRoute: "keyboard",
      nodeId,
      key: "Enter",
      modifiers: [],
    };
  }
  return {
    actionId: nodeId,
    commandId: invocation.commandId,
    inputRoute: "programmatic",
    nodeId,
  };
}

function controllerItems(
  items: readonly { readonly controllerId: string; readonly label: string }[],
): readonly { readonly id: string; readonly label: string }[] {
  return items.map((item) => ({ id: item.controllerId, label: item.label }));
}

function selectedId(snapshot: SelectionSnapshot): bigint | undefined {
  const item = snapshot.items[snapshot.activeIndex];
  return item === undefined ? undefined : BigInt(item.id);
}

type DashboardControllerError = Extract<ControllerResult<never>, { readonly ok: false }>["error"];

function publicCommandError(commandId: string): DashboardControllerError {
  return {
    code: "controller-invalid-input",
    operation: "dashboard.command",
    expected: ["a command emitted by a public SyTUI widget"],
    received: [commandId],
    remedy: "use a command binding emitted by the public widget package",
    redacted: true,
  };
}

function publicConsumerDisposedError(): DashboardControllerError {
  return {
    code: "controller-disposed",
    operation: "dashboard.command",
    expected: ["an active dashboard consumer"],
    received: ["disposed"],
    remedy: "create a new public dashboard consumer before dispatching input",
    redacted: true,
  };
}

function success<Value>(value: Value): ControllerResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: DashboardControllerError): ControllerResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function requireController<Value>(result: ControllerResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.remedy);
  return result.value;
}
