import type { StyleEnvironment } from "@sytui/core";
import { createActionRegistry, type UIActionResult } from "@sytui/jsx";
import {
  type InputInteractionHost,
  type InputInteractionReceipt,
  type InputParserEvent,
} from "@sytui/host-node";
import {
  DialogController,
  ListController,
  TableController,
  TabsController,
  TextInputController,
  type Controller,
  type SelectionSnapshot,
} from "@sytui/ui";

import { registerActions } from "./shell-actions.js";
import { failure, reportFailure, shellOperationError, success } from "./shell-errors.js";
import { createHost } from "./shell-host.js";
import { createShellOperations } from "./shell-operations.js";
import { renderShell, type ShellRender } from "./shell-renderer.js";
import {
  freezeShellDataState,
  type MutableShellState,
  type ShellDataState,
  type ShellInput,
  type ShellTarget,
} from "./shell-state.js";
export type { ShellDataState, ShellTarget } from "./shell-state.js";

const CLOSED_DIALOG_TARGET = "0";

export interface ShellSnapshot {
  readonly target: ShellTarget;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly navbarIndex: number;
  readonly sidebarIndex: number;
  readonly tabIndex: number;
  readonly jobOffset: number;
  readonly searchValue: string;
  readonly modalValue: string;
  readonly dataState: ShellDataState;
  readonly statusMessage: string;
  readonly dialogOpen: boolean;
  readonly focusedNodeId: string | null;
  readonly modalInvokerNodeId: string | null;
  readonly revision: bigint;
}

/** Stable headless state shared by the showcase's public UI primitives. */
export interface ShellWidgetControllers {
  readonly sidebar: ListController;
  readonly tabs: TabsController;
  readonly jobs: TableController;
  readonly search: TextInputController;
  readonly dialog: DialogController;
  readonly popover: DialogController;
}

export interface ShellDispatch {
  readonly target: ShellTarget;
  readonly commandId: string;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic" | "text";
  readonly render: ShellRender;
}

export interface ShellRenderOptions {
  /** Keep interaction registries unchanged until TerminalApp commits the frame. */
  readonly publishInteraction?: boolean;
  /** Style capabilities supplied by a standalone caller or terminal host. */
  readonly styleEnvironment?: Readonly<StyleEnvironment>;
}

export interface ShellDemoOptions {
  /** Initial style capabilities for direct, host-free renders. */
  readonly styleEnvironment?: Readonly<StyleEnvironment>;
  /** Initial data state used by the independent shell's jobs surface. */
  readonly dataState?: ShellDataState;
}

export interface ShellTerminalDispatch {
  readonly route: string;
  /** Whether the host accepted the event as an active interaction. */
  readonly handled: boolean;
  readonly render: ShellRender;
  readonly event: InputParserEvent;
}

export interface ShellDemo {
  readonly widgets: ShellWidgetControllers;
  /** Replace the style capabilities used by subsequent default renders. */
  readonly setStyleEnvironment: (environment: Readonly<StyleEnvironment>) => void;
  /** Replace the jobs state and publish the corresponding authored view. */
  readonly setDataState: (dataState: ShellDataState) => UIActionResult<ShellRender>;
  /** The one interaction host used by direct dispatch and TerminalApp. */
  readonly interaction: InputInteractionHost;
  /** Subscribe to state changes initiated through the public shell API. */
  readonly subscribe: (listener: () => void) => () => void;
  readonly snapshot: () => ShellSnapshot;
  readonly render: (
    viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
    options?: ShellRenderOptions,
  ) => ReturnType<typeof renderShell>;
  /** Publish callback metadata after TerminalApp accepts the matching frame. */
  readonly commitRender: (rendered: ShellRender) => void;
  readonly dispatch: (
    target: ShellTarget,
    input: ShellInput,
  ) => Promise<UIActionResult<ShellDispatch>>;
  readonly dispatchText: (
    target: "search" | "dialog",
    text: string,
  ) => UIActionResult<ShellDispatch>;
  readonly dispatchTerminal: (
    event: InputParserEvent,
  ) => Promise<UIActionResult<ShellTerminalDispatch>>;
  /** Wait for commands routed by an already-dispatched TerminalApp batch. */
  readonly settleTerminalInput: (
    events?: readonly InputInteractionReceipt[],
  ) => Promise<UIActionResult<null>>;
  readonly openModal: () => Promise<UIActionResult<ShellDispatch>>;
}

export function createShellDemo(options: ShellDemoOptions = {}): ShellDemo {
  const state = createInitialShellState(options);
  let styleEnvironment = freezeStyleEnvironment(options.styleEnvironment ?? {});
  const setStyleEnvironment = (environment: Readonly<StyleEnvironment>): void => {
    styleEnvironment = freezeStyleEnvironment(environment);
  };
  const widgets = createShellWidgetControllers(state);
  syncShellWidgetControllers(widgets, state);
  const actions = createActionRegistry();
  registerActions(actions, state);
  const listeners = new Set<() => void>();
  let current = requireRender(state, widgets, styleEnvironment);
  let pending: Promise<UIActionResult<unknown>>[] = [];
  const hostController = createHost(current, actions, state, (task) => pending.push(task));
  const host = hostController.host;

  const snapshot = (): ShellSnapshot => Object.freeze({ ...state });

  const rerender = (): ShellRender => {
    normalizeClosedDialogTarget(state);
    reconcileResponsiveState(state, state.viewport.columns);
    syncShellWidgetControllers(widgets, state);
    const previous = current;
    current = requireRender(state, widgets, styleEnvironment);
    const previousFocus = state.focusedNodeId;
    reconcileLogicalFocus(state, current, previous);
    hostController.update(current);
    if (state.focusedNodeId !== previousFocus) {
      syncShellWidgetControllers(widgets, state);
      current = requireRender(state, widgets, styleEnvironment);
      hostController.update(current);
    }
    return current;
  };

  const rerenderSafely = (): UIActionResult<ShellRender> => {
    try {
      return success(rerender());
    } catch (cause: unknown) {
      const error = shellOperationError("shell.render", cause);
      reportFailure(state, error);
      return failure(error);
    }
  };

  const notify = (): void => {
    for (const listener of listeners) listener();
  };

  const render = (
    viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
    renderOptions: ShellRenderOptions = {},
  ) => {
    normalizeClosedDialogTarget(state);
    reconcileResponsiveState(state, viewport.columns);
    syncShellWidgetControllers(widgets, state);
    const result = renderShell(
      viewport,
      Object.freeze({ ...state, viewport: Object.freeze({ ...viewport }) }),
      widgets,
      renderOptions.styleEnvironment ?? styleEnvironment,
    );
    if (!result.ok) return result;
    if (renderOptions.styleEnvironment !== undefined) {
      styleEnvironment = freezeStyleEnvironment(result.value.styleEnvironment);
    }
    state.viewport = Object.freeze({ ...viewport });
    const previous = current;
    current = result.value;
    const previousFocus = state.focusedNodeId;
    if (renderOptions.publishInteraction !== false) {
      reconcileLogicalFocus(state, result.value, previous);
      hostController.update(result.value);
      if (state.focusedNodeId !== previousFocus) {
        syncShellWidgetControllers(widgets, state);
        current = requireRender(state, widgets, styleEnvironment);
        hostController.update(current);
      }
    }
    return result;
  };

  const commitRender = (rendered: ShellRender): void => {
    hostController.commit(rendered);
  };
  const operations = createShellOperations({
    actions,
    host: host,
    hostController,
    state,
    getCurrent: () => current,
    rerenderSafely,
    notify,
    clearPending: () => {
      pending = [];
    },
    takePending: () => {
      const tasks = pending;
      pending = [];
      return tasks;
    },
  });

  const openModal = (): Promise<UIActionResult<ShellDispatch>> =>
    operations.dispatch("navbar", { kind: "programmatic", commandId: "shell.dialog.open" });

  return Object.freeze({
    interaction: host,
    setStyleEnvironment,
    setDataState: (dataState: ShellDataState) =>
      updateDataState(dataState, state, rerenderSafely, notify),
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot,
    widgets,
    render,
    commitRender,
    ...operations,
    openModal,
  });
}

function createInitialShellState(options: ShellDemoOptions): MutableShellState {
  return {
    target: "tabs",
    viewport: { columns: 80, rows: 24 },
    navbarIndex: 0,
    sidebarIndex: 0,
    tabIndex: 0,
    jobOffset: 0,
    searchValue: "",
    modalValue: "",
    dataState: freezeShellDataState(options.dataState ?? { kind: "ready" }),
    statusMessage: "ready",
    dialogOpen: false,
    focusedNodeId: null,
    modalInvokerNodeId: null,
    revision: 1n,
  };
}

function updateDataState(
  dataState: ShellDataState,
  state: MutableShellState,
  rerenderSafely: () => UIActionResult<ShellRender>,
  notify: () => void,
): UIActionResult<ShellRender> {
  state.dataState = freezeShellDataState(dataState);
  state.revision += 1n;
  const result = rerenderSafely();
  if (result.ok) notify();
  return result;
}

function reconcileResponsiveState(state: MutableShellState, columns: number): void {
  if (columns < 80 && state.tabIndex > 1) state.tabIndex = 1;
}

function reconcileLogicalFocus(
  state: MutableShellState,
  rendered: ShellRender,
  previous: ShellRender,
): void {
  if (state.dialogOpen) return;
  const previousTargetId = previous.targets[state.target];
  if (state.focusedNodeId !== null && state.focusedNodeId !== previousTargetId) return;
  const targetId = rendered.targets[state.target];
  if (targetId !== CLOSED_DIALOG_TARGET) state.focusedNodeId = targetId;
}

function normalizeClosedDialogTarget(state: MutableShellState): void {
  if (!state.dialogOpen && state.target === "dialog") state.target = "navbar";
}

function freezeStyleEnvironment(
  environment: Readonly<StyleEnvironment>,
): Readonly<StyleEnvironment> {
  return Object.freeze({ ...environment });
}

function requireRender(
  state: MutableShellState,
  widgets: ShellWidgetControllers,
  styleEnvironment: Readonly<StyleEnvironment>,
): ShellRender {
  const result = renderShell(
    state.viewport,
    Object.freeze({ ...state }),
    widgets,
    styleEnvironment,
  );
  if (!result.ok) throw new Error(`${result.error.code}:${result.error.remedy}`);
  return result.value;
}

function createShellWidgetControllers(state: MutableShellState): ShellWidgetControllers {
  return Object.freeze({
    sidebar: new ListController({
      items: [
        { id: "sidebar-workspace", label: "workspace" },
        { id: "sidebar-components", label: "components" },
        { id: "sidebar-docs", label: "docs" },
      ],
      selectedIndex: state.sidebarIndex,
    }),
    tabs: new TabsController({
      items: [
        { id: "summary", label: "summary" },
        { id: "activity", label: "activity" },
        { id: "output", label: "output" },
      ],
      selectedIndex: state.tabIndex,
      loop: true,
    }),
    jobs: new TableController({
      items: [
        { id: "job-0", label: "jobs: build ready" },
        { id: "job-1", label: "tests running" },
        { id: "job-2", label: "release queued" },
      ],
      selectedIndex: state.jobOffset,
    }),
    search: new TextInputController({ value: state.searchValue, maxLength: 1024 }),
    dialog: new DialogController(),
    popover: new DialogController(),
  });
}

function syncShellWidgetControllers(
  widgets: ShellWidgetControllers,
  state: MutableShellState,
): void {
  syncSelection(widgets.sidebar, state.sidebarIndex);
  syncSelection(widgets.tabs, state.tabIndex);
  syncSelection(widgets.jobs, state.jobOffset);
  if (widgets.search.snapshot.value !== state.searchValue) {
    const result = widgets.search.setValue(state.searchValue);
    if (!result.ok) throw new Error(`${result.error.code}:${result.error.remedy}`);
  }
  if (state.dialogOpen && !widgets.dialog.snapshot.open) {
    const result = widgets.dialog.open(state.modalInvokerNodeId);
    if (!result.ok) throw new Error(`${result.error.code}:${result.error.remedy}`);
  } else if (!state.dialogOpen && widgets.dialog.snapshot.open) {
    const result = widgets.dialog.close();
    if (!result.ok) throw new Error(`${result.error.code}:${result.error.remedy}`);
  }
  const popoverOpen = !state.dialogOpen && state.target === "navbar" && state.navbarIndex === 1;
  if (popoverOpen && !widgets.popover.snapshot.open) {
    const result = widgets.popover.open("open-run");
    if (!result.ok) throw new Error(`${result.error.code}:${result.error.remedy}`);
  } else if (!popoverOpen && widgets.popover.snapshot.open) {
    const result = widgets.popover.close();
    if (!result.ok) throw new Error(`${result.error.code}:${result.error.remedy}`);
  }
}

function syncSelection(controller: Controller<SelectionSnapshot>, index: number): void {
  if (controller.snapshot.activeIndex === index) return;
  const result = controller.dispatch({
    kind: "command",
    commandId: "selection.select",
    index,
  });
  if (!result.ok) throw new Error(`${result.error.code}:${result.error.remedy}`);
}
