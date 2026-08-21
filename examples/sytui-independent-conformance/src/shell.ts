import { createActionRegistry, type UIActionDispatch, type UIActionResult } from "@sytui/jsx";
import {
  type InputInteractionHost,
  type InputInteractionReceipt,
  type InputParserEvent,
} from "@sytui/host-node";

import { registerActions, isSelectionCommand } from "./shell-actions.js";
import {
  failure,
  hostFailureError,
  inputLimitError,
  missingModalError,
  reportFailure,
  shellOperationError,
  success,
} from "./shell-errors.js";
import {
  focusTraversalDirection,
  appendInputText,
  invalidParserEventError,
  isTextInputKey,
  isTextInputTarget,
  normalizeActionInput,
  normalizeParserEvent,
} from "./shell-input.js";
import { createHost } from "./shell-host.js";
import { renderShell, type ShellRender } from "./shell-renderer.js";
import {
  MAX_SHELL_INPUT_CODE_POINTS,
  type MutableShellState,
  type ShellInput,
  type ShellTarget,
} from "./shell-state.js";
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

  const dispatch = async (
    target: ShellTarget,
    input: ShellInput,
  ): Promise<UIActionResult<ShellDispatch>> => {
    const normalizedInput = normalizeActionInput(input);
    const focusDirection = focusTraversalDirection(normalizedInput);
    const nodeId = current.targets[target];
    let result: UIActionResult<UIActionDispatch>;
    try {
      result = await actions.dispatch(current.scene, nodeId, normalizedInput);
    } catch (cause: unknown) {
      const error = shellOperationError("action.dispatch", cause);
      reportFailure(state, error);
      return failure(error);
    }
    if (!result.ok) {
      if (
        result.error.code !== "action-not-found" ||
        !isTextInputTarget(target) ||
        !isTextInputKey(normalizedInput)
      ) {
        reportFailure(state, result.error);
        return result;
      }
      const text = dispatchText(target, normalizedInput.key);
      if (!text.ok) return text;
      return text;
    }
    state.target = target;
    focusRequestedTarget(state, current, target);
    const firstRender = rerenderSafely();
    if (!firstRender.ok) return firstRender;
    let updated = firstRender.value;
    if (focusDirection !== null) {
      const moved = hostController.focus.move(focusDirection);
      if (!moved.ok) {
        const error = hostFailureError(moved.error);
        reportFailure(state, error);
        return failure(error);
      }
      state.focusedNodeId = moved.value?.toString(10) ?? null;
      const rerendered = rerenderSafely();
      if (!rerendered.ok) return rerendered;
      updated = rerendered.value;
    }
    notify();
    return success({
      target,
      commandId: result.value.commandId,
      inputRoute: result.value.inputRoute,
      render: updated,
    });
  };

  const dispatchText = (
    target: "search" | "dialog",
    text: string,
  ): UIActionResult<ShellDispatch> => {
    if (text.length === 0 || Array.from(text).length > MAX_SHELL_INPUT_CODE_POINTS) {
      const error = {
        code: "action-invalid-input",
        operation: "shell.text",
        expected: ["a bounded non-empty text value"],
        received: [String(text.length)],
        remedy: "send a bounded text event",
        redacted: true,
      } as const;
      reportFailure(state, error);
      return failure(error);
    }
    if (target === "search") {
      const next = appendInputText(state.searchValue, text);
      if (next === null) {
        const error = inputLimitError();
        reportFailure(state, error);
        return failure(error);
      }
      state.target = target;
      state.searchValue = next;
      state.jobOffset = 0;
      state.statusMessage = "filter updated";
      state.focusedNodeId = current.targets.search;
    } else if (state.dialogOpen) {
      const next = appendInputText(state.modalValue, text);
      if (next === null) {
        const error = inputLimitError();
        reportFailure(state, error);
        return failure(error);
      }
      state.target = target;
      state.modalValue = next;
      state.statusMessage = "note edited";
      state.focusedNodeId = current.targets.dialog;
    } else {
      const error = missingModalError();
      reportFailure(state, error);
      return failure(error);
    }
    state.revision += 1n;
    const rerendered = rerenderSafely();
    if (!rerendered.ok) return rerendered;
    notify();
    return success({
      target,
      commandId: "input.insert",
      inputRoute: "text",
      render: rerendered.value,
    });
  };

  const dispatchTerminal = async (
    event: InputParserEvent,
  ): Promise<UIActionResult<ShellTerminalDispatch>> => {
    pending = [];
    const normalizedEvent = normalizeParserEvent(event);
    if (normalizedEvent === null) {
      const error = invalidParserEventError(event);
      reportFailure(state, error);
      return failure(error);
    }
    const statusBefore = state.statusMessage;
    let result: ReturnType<typeof host.dispatch>;
    try {
      result = host.dispatch(normalizedEvent);
    } catch (cause: unknown) {
      const error = shellOperationError("shell.input", cause);
      reportFailure(state, error);
      return failure(error);
    }
    if (!result.ok) {
      const error = hostFailureError(result.error);
      reportFailure(state, error);
      return failure(error);
    }
    if (!result.value.handled && state.statusMessage === statusBefore) {
      return success({
        route: result.value.route,
        handled: false,
        render: current,
        event: normalizedEvent,
      });
    }
    const settled = await settleTerminalInput();
    if (!settled.ok) return settled;
    const rerendered = rerenderSafely();
    if (!rerendered.ok) return rerendered;
    notify();
    return success({
      route: result.value.route,
      handled: result.value.handled,
      render: rerendered.value,
      event: normalizedEvent,
    });
  };

  const settleTerminalInput = async (
    _events: readonly InputInteractionReceipt[] = [],
  ): Promise<UIActionResult<null>> => {
    const tasks = pending;
    pending = [];
    let actionResults: readonly UIActionResult<unknown>[];
    try {
      actionResults = await Promise.all(tasks);
    } catch (cause: unknown) {
      const error = shellOperationError("shell.input", cause);
      reportFailure(state, error);
      return failure(error);
    }
    const failed = actionResults.find((candidate) => !candidate.ok);
    if (failed !== undefined && !failed.ok) {
      reportFailure(state, failed.error);
      return failure(failed.error);
    }
    state.focusedNodeId = hostController.focus.state.focusedNodeId?.toString(10) ?? null;
    const focusedTarget = (
      Object.entries(current.targets) as readonly (readonly [ShellTarget, string])[]
    ).find(([, nodeId]) => nodeId === state.focusedNodeId)?.[0];
    const selectionHandled = actionResults.some(
      (candidate) => candidate.ok && isSelectionCommand(candidate.value),
    );
    if (focusedTarget !== undefined && !selectionHandled) state.target = focusedTarget;
    return success(null);
  };

  const openModal = (): Promise<UIActionResult<ShellDispatch>> =>
    dispatch("navbar", { kind: "programmatic", commandId: "shell.dialog.open" });

  return Object.freeze({
    interaction: host,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot,
    render,
    commitRender,
    dispatch,
    dispatchText,
    dispatchTerminal,
    settleTerminalInput,
    openModal,
  });
}

function focusRequestedTarget(
  state: MutableShellState,
  rendered: ShellRender,
  target: ShellTarget,
): void {
  const nodeId = rendered.targets[target];
  const node = rendered.scene.nodes.find((candidate) => candidate.id === nodeId);
  if (
    node !== undefined &&
    node.style.interaction.focusable &&
    !node.style.interaction.disabled &&
    rendered.focusableNodeIds.includes(nodeId)
  ) {
    state.focusedNodeId = nodeId;
  }
}

function requireRender(state: MutableShellState): ShellRender {
  const result = renderShell(state.viewport, Object.freeze({ ...state }));
  if (!result.ok) throw new Error(`${result.error.code}:${result.error.remedy}`);
  return result.value;
}
