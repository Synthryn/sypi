import { createActionRegistry, type UIActionResult } from "@sytui/jsx";
import {
  type InputInteractionHost,
  type InputInteractionReceipt,
  type InputParserEvent,
} from "@sytui/host-node";

import { registerActions } from "./shell-actions.js";
import { failure, reportFailure, shellOperationError, success } from "./shell-errors.js";
import { createHost } from "./shell-host.js";
import { createShellOperations } from "./shell-operations.js";
import { renderShell, type ShellRender } from "./shell-renderer.js";
import { type MutableShellState, type ShellInput, type ShellTarget } from "./shell-state.js";
export type { ShellTarget } from "./shell-state.js";

export interface ShellSnapshot {
  readonly target: ShellTarget;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly navbarIndex: number;
  readonly sidebarIndex: number;
  readonly tabIndex: number;
  readonly jobOffset: number;
  readonly searchValue: string;
  readonly modalValue: string;
  readonly statusMessage: string;
  readonly dialogOpen: boolean;
  readonly focusedNodeId: string | null;
  readonly modalInvokerNodeId: string | null;
  readonly revision: bigint;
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
}

export interface ShellTerminalDispatch {
  readonly route: string;
  /** Whether the host accepted the event as an active interaction. */
  readonly handled: boolean;
  readonly render: ShellRender;
  readonly event: InputParserEvent;
}

export interface ShellDemo {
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

export function createShellDemo(): ShellDemo {
  const state: MutableShellState = {
    target: "tabs",
    viewport: { columns: 80, rows: 24 },
    navbarIndex: 0,
    sidebarIndex: 0,
    tabIndex: 0,
    jobOffset: 0,
    searchValue: "",
    modalValue: "",
    statusMessage: "ready",
    dialogOpen: false,
    focusedNodeId: null,
    modalInvokerNodeId: null,
    revision: 1n,
  };
  const actions = createActionRegistry();
  registerActions(actions, state);
  const listeners = new Set<() => void>();
  let current = requireRender(state);
  let pending: Promise<UIActionResult<unknown>>[] = [];
  const hostController = createHost(current, actions, state, (task) => pending.push(task));
  const host = hostController.host;

  const snapshot = (): ShellSnapshot => Object.freeze({ ...state });

  const rerender = (): ShellRender => {
    current = requireRender(state);
    const previousFocus = state.focusedNodeId;
    hostController.update(current);
    if (state.focusedNodeId !== previousFocus) {
      current = requireRender(state);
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
    options: ShellRenderOptions = {},
  ) => {
    const result = renderShell(
      viewport,
      Object.freeze({ ...state, viewport: Object.freeze({ ...viewport }) }),
    );
    if (!result.ok) return result;
    state.viewport = Object.freeze({ ...viewport });
    const previousFocus = state.focusedNodeId;
    if (options.publishInteraction !== false) {
      hostController.update(result.value);
      if (state.focusedNodeId !== previousFocus) {
        current = requireRender(state);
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
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot,
    render,
    commitRender,
    ...operations,
    openModal,
  });
}

function requireRender(state: MutableShellState): ShellRender {
  const result = renderShell(state.viewport, Object.freeze({ ...state }));
  if (!result.ok) throw new Error(`${result.error.code}:${result.error.remedy}`);
  return result.value;
}
