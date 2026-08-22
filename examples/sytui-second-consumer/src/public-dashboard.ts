import {
  DialogController,
  MenuController,
  TableController,
  TabsController,
  TextInputController,
  type ControllerError,
  type ControllerResult,
  type DialogSnapshot,
  type SelectionSnapshot,
  type TextInputSnapshot,
} from "@sytui/controllers";
import type {
  InputKeyEvent,
  InputPasteEvent,
  InputResizeEvent,
  InputTextEvent,
} from "@sytui/host-node";
import { View as NativeView } from "@sytui/jsx";
import {
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  type CommandInvocation,
} from "@sytui/core";
import {
  Button,
  createActionBinding,
  Dialog,
  Input,
  List,
  Navbar,
  Panel,
  ResponsiveShell,
  Stack,
  Table,
  Text,
  UI_THEME_GLYPHS,
  selectionIndexForAction,
} from "@sytui/ui";
import {
  createApp,
  type AppSource,
  type RenderContext,
  type SytuiApp,
  type SytuiAppOptions,
  type UIElement,
} from "sytui";
import type { DashboardTarget } from "./index.ts";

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
  { controllerId: "301", id: 301n, label: "overview", narrowLabel: "ovw" },
  { controllerId: "302", id: 302n, label: "activity", narrowLabel: "act" },
  { controllerId: "303", id: 303n, label: "output", narrowLabel: "out" },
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
  readonly nav: SelectionSnapshot;
  readonly sidebar: SelectionSnapshot;
  readonly tabs: SelectionSnapshot;
  readonly table: SelectionSnapshot;
  readonly dialog: DialogSnapshot;
  readonly search: TextInputSnapshot;
}

export interface PublicDashboardControllers {
  readonly nav: MenuController;
  readonly sidebar: MenuController;
  readonly tabs: TabsController;
  readonly table: TableController;
  readonly dialog: DialogController;
  readonly search: TextInputController;
}

export interface PublicDashboardConsumer {
  readonly controllers: PublicDashboardControllers;
  readonly interactionOptions: NonNullable<
    SytuiAppOptions<PublicDashboardSnapshot>["interactionOptions"]
  >;
  readonly snapshot: () => PublicDashboardSnapshot;
  readonly source: AppSource<PublicDashboardSnapshot>;
  readonly dispatch: (invocation: CommandInvocation) => ControllerResult<unknown>;
  readonly dispose: () => void;
}

export interface PublicDashboardTerminalApp {
  readonly app: SytuiApp<PublicDashboardSnapshot>;
  readonly consumer: PublicDashboardConsumer;
  readonly close: () => ReturnType<SytuiApp<PublicDashboardSnapshot>["close"]>;
}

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
  const controllers: PublicDashboardControllers = Object.freeze({
    nav: new MenuController({ items: controllerItems(PUBLIC_NAV_ITEMS) }),
    sidebar: new MenuController({ items: controllerItems(PUBLIC_SIDEBAR_ITEMS) }),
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
  const listeners = new Set<() => void>();
  const subscriptions = [
    controllers.nav.subscribe(notify),
    controllers.sidebar.subscribe(notify),
    controllers.tabs.subscribe(notify),
    controllers.table.subscribe(notify),
    controllers.dialog.subscribe(notify),
    controllers.search.subscribe(notify),
  ];
  let target: DashboardTarget = "tabs";
  let viewport = safeViewport(initialViewport);
  let disposed = false;

  function notify(): void {
    for (const listener of listeners) listener();
  }

  const snapshot = (): PublicDashboardSnapshot =>
    Object.freeze({
      target,
      nav: controllers.nav.snapshot,
      sidebar: controllers.sidebar.snapshot,
      tabs: controllers.tabs.snapshot,
      table: controllers.table.snapshot,
      dialog: controllers.dialog.snapshot,
      search: controllers.search.snapshot,
    });

  const source: AppSource<PublicDashboardSnapshot> = {
    getSnapshot: snapshot,
    subscribe(listener) {
      if (disposed) return () => undefined;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    render: (state, context?: RenderContext) =>
      renderPublicDashboard(state, controllers, context?.viewport ?? viewport),
    dispose: () => dispose(),
  };

  const dispatch = (invocation: CommandInvocation): ControllerResult<unknown> => {
    if (disposed) return failure(publicConsumerDisposedError());
    const result = dispatchPublicCommand(invocation, controllers, (nextTarget) => {
      target = nextTarget;
    });
    if (!result.ok) return result;
    notify();
    return result;
  };

  const interactionOptions = {
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
    onKey: (event: InputKeyEvent): boolean => {
      if (!isSearchTarget(target) || !isSearchKey(event)) return false;
      const result = controllers.search.dispatch({
        kind: "keyboard",
        key: event.key,
        modifiers: event.modifiers.map((modifier) => (modifier === "ctrl" ? "control" : modifier)),
      });
      return result.ok;
    },
    onText: (event: InputTextEvent): boolean => {
      if (!isSearchTarget(target)) return false;
      return controllers.search.dispatch({
        kind: "command",
        commandId: "input.insert",
        text: event.text,
      }).ok;
    },
    onPaste: (event: InputPasteEvent): boolean => {
      if (!isSearchTarget(target)) return false;
      return controllers.search.dispatch({
        kind: "command",
        commandId: "input.insert",
        text: event.text,
      }).ok;
    },
    onResize: (event: InputResizeEvent): void => {
      viewport = safeViewport(event);
      notify();
    },
    onCommand: (invocation: CommandInvocation): undefined => {
      dispatch(invocation);
      return undefined;
    },
  };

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

  return Object.freeze({ controllers, interactionOptions, snapshot, source, dispatch, dispose });
}

/** Create a public-facade terminal app around the independent dashboard source. */
export function createPublicDashboardTerminalApp(
  options: Omit<SytuiAppOptions<PublicDashboardSnapshot>, "interactionOptions" | "source">,
): PublicDashboardTerminalApp {
  const consumer = createPublicDashboardConsumer({
    columns: options.output?.columns ?? DEFAULT_PUBLIC_VIEWPORT.columns,
    rows: options.output?.rows ?? DEFAULT_PUBLIC_VIEWPORT.rows,
  });
  const app = createApp({
    ...options,
    interactionOptions: consumer.interactionOptions,
    source: consumer.source,
  });
  return Object.freeze({
    app,
    consumer,
    close: async () => {
      try {
        return await app.close();
      } finally {
        consumer.dispose();
      }
    },
  });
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
            publicTabs({
              id: 906n,
              label: "views",
              items: tabItems,
              activeId: selectedId(state.tabs),
              controller: controllers.tabs,
            }),
            Table({
              id: 907n,
              label: "jobs",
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
              multiline: true,
              controller: controllers.search,
              style: {
                layout: { direction: "column", height: { kind: "cells", value: 3 } },
              },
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
            Text({ text: `focus: ${state.target}`, tone: "muted" }),
          ],
        }),
      }),
    ],
  });
}

interface PublicRenderedTab {
  readonly id: bigint;
  readonly label: string;
  readonly fullLabel: string;
}

interface PublicTabsProps {
  readonly id: bigint;
  readonly label: string;
  readonly items: readonly PublicRenderedTab[];
  readonly activeId?: bigint;
  readonly controller: TabsController;
}

function publicTabs(props: PublicTabsProps): UIElement {
  const { id, label, items, activeId, controller } = props;
  const activeIndex = publicTabIndex(items, activeId, controller.snapshot.activeIndex);
  const active = activeIndex < 0 ? undefined : items[activeIndex];
  const tabChildren = items.map((item, index) => {
    const selected = activeIndex === index;
    return NativeView({
      id: item.id,
      bindings: [
        createActionBinding({
          actionId: item.id,
          commandId: "tabs.select",
          title: `select ${item.fullLabel}`,
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        }),
      ],
      label: item.fullLabel,
      children: selected
        ? [
            Text({ text: UI_THEME_GLYPHS.selection.unicode, glyph: "selection" }),
            Text({ text: item.label }),
          ]
        : Text({ text: item.label }),
      style: {
        layout: { direction: "row", width: { kind: "fraction", weight: 1 }, overflow: "clip" },
        interaction: { disabled: false, focusable: true },
      },
      semantics: {
        role: "tab",
        name: item.fullLabel,
        state: { disabled: false, selected },
      },
    });
  });
  const tabList = NativeView({
    label: `${label} list`,
    children: tabChildren,
    style: { layout: { direction: "row", gap: 1, overflow: "scroll" } },
    semantics: {
      role: "tablist",
      name: `${label} list`,
      value: active?.fullLabel ?? "no tabs",
    },
  });
  const panel = NativeView({
    id: `${String(id)}:panel`,
    label: active?.fullLabel ?? `${label} panel`,
    children:
      active === undefined
        ? Text({ text: "no tabs", tone: "muted" })
        : Text({ text: `${active.fullLabel} view`, tone: "muted" }),
    style: { layout: { overflow: "clip" } },
    semantics: {
      role: "tabpanel",
      name: active?.fullLabel ?? `${label} panel`,
      value: active?.fullLabel ?? "no tabs",
    },
  });
  return NativeView({
    id,
    label,
    children: [tabList, panel],
    style: { layout: { direction: "column", overflow: "clip" } },
    semantics: { role: "region", name: label },
  });
}

function publicTabIndex(
  items: readonly PublicRenderedTab[],
  activeId: bigint | undefined,
  controllerIndex: number,
): number {
  if (controllerIndex >= 0 && controllerIndex < items.length) return controllerIndex;
  if (activeId === undefined) return items.length === 0 ? -1 : 0;
  return items.findIndex((item) => item.id === activeId);
}

function publicTabItems(columns: number): readonly PublicRenderedTab[] {
  const narrow = columns < TAB_COMPACT_BREAKPOINT;
  return PUBLIC_TAB_ITEMS.map((item) =>
    Object.freeze({
      id: item.id,
      label: narrow ? item.narrowLabel : item.label,
      fullLabel: item.label,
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

function safeViewportDimension(value: number, fallback: number): number {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function dispatchPublicCommand(
  invocation: CommandInvocation,
  controllers: PublicDashboardControllers,
  setTarget: (target: DashboardTarget) => void,
): ControllerResult<unknown> {
  switch (publicCommandId(invocation.commandId)) {
    case "nav.select":
      setTarget("nav");
      return selectByInvocation(controllers.nav, invocation);
    case "sidebar.select":
      setTarget("sidebar");
      return selectByInvocation(controllers.sidebar, invocation);
    case "tabs.select":
      setTarget("tabs");
      return selectByInvocation(controllers.tabs, invocation);
    case "table.select":
      setTarget("data");
      return selectByInvocation(controllers.table, invocation);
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
        commandId: invocation.commandId,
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
        commandId: invocation.commandId,
        changed: false,
        activated: true,
        snapshot: controllers.search.snapshot,
      });
    default:
      return failure(publicCommandError(invocation.commandId));
  }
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

function isSearchTarget(target: DashboardTarget): boolean {
  return target === "search";
}

function isSearchKey(event: InputKeyEvent): boolean {
  if (event.modifiers.length > 0) return false;
  return (
    event.key === "Backspace" ||
    event.key === "Delete" ||
    event.key === "ArrowLeft" ||
    event.key === "ArrowRight" ||
    event.key === "Home" ||
    event.key === "End" ||
    Array.from(event.key).length === 1
  );
}

function publicCommandId(commandId: string): string {
  return commandId.split("@", 1)[0] ?? commandId;
}

function selectByInvocation(
  controller: MenuController | TableController | TabsController,
  invocation: CommandInvocation,
): ControllerResult<unknown> {
  const index =
    invocation.targetId === null
      ? undefined
      : selectionIndexForAction(controller.snapshot, invocation.targetId);
  if (index === undefined) return failure(publicTargetError(invocation.commandId));
  return controller.dispatch({ kind: "command", commandId: "selection.select", index });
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

function publicCommandError(commandId: string): ControllerError {
  return {
    code: "controller-invalid-input",
    operation: "dashboard.command",
    expected: ["a command emitted by a public SyTUI widget"],
    received: [commandId],
    remedy: "use a command binding emitted by the public widget package",
    redacted: true,
  };
}

function publicTargetError(commandId: string): ControllerError {
  return {
    code: "controller-invalid-input",
    operation: "dashboard.command.target",
    expected: ["a current widget target ID"],
    received: [commandId],
    remedy: "dispatch against the current rendered widget tree",
    redacted: true,
  };
}

function publicConsumerDisposedError(): ControllerError {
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

function failure<Value>(error: ControllerError): ControllerResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
