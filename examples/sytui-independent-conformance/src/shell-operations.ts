import type {
  InputInteractionHost,
  InputInteractionReceipt,
  InputParserEvent,
} from "@sytui/host-node";
import type { UIActionRegistry, UIActionResult } from "@sytui/jsx";

import { isSelectionCommand } from "./shell-actions.js";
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
  appendInputText,
  focusTraversalDirection,
  invalidParserEventError,
  isTextInputKey,
  isTextInputTarget,
  normalizeActionInput,
  normalizeParserEvent,
} from "./shell-input.js";
import type { ShellHostController } from "./shell-host.js";
import type { ShellDispatch, ShellTerminalDispatch } from "./shell.js";
import type { ShellRender } from "./shell-renderer.js";
import {
  MAX_SHELL_INPUT_CODE_POINTS,
  type MutableShellState,
  type ShellInput,
  type ShellTarget,
} from "./shell-state.js";

export interface ShellOperationContext {
  readonly actions: UIActionRegistry;
  readonly host: InputInteractionHost;
  readonly hostController: ShellHostController;
  readonly state: MutableShellState;
  readonly getCurrent: () => ShellRender;
  readonly rerenderSafely: () => UIActionResult<ShellRender>;
  readonly notify: () => void;
  readonly clearPending: () => void;
  readonly takePending: () => readonly Promise<UIActionResult<unknown>>[];
}

export interface ShellOperations {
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
  readonly settleTerminalInput: (
    events?: readonly InputInteractionReceipt[],
  ) => Promise<UIActionResult<null>>;
}

export function createShellOperations(context: ShellOperationContext): ShellOperations {
  const dispatchText = createDispatchText(context);
  const dispatch = createDispatch(context, dispatchText);
  const settleTerminalInput = createSettleTerminalInput(context);
  const dispatchTerminal = createDispatchTerminal(context, settleTerminalInput);
  return Object.freeze({ dispatch, dispatchText, dispatchTerminal, settleTerminalInput });
}

function createDispatchText(context: ShellOperationContext): ShellOperations["dispatchText"] {
  return (target, text) => {
    const { state } = context;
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
    const current = context.getCurrent();
    if (target === "search") {
      const next = appendInputText(state.searchValue, text);
      if (next === null) return inputFailure(state);
      state.target = target;
      state.searchValue = next;
      state.jobOffset = 0;
      state.statusMessage = "filter updated";
      state.focusedNodeId = current.targets.search;
    } else if (state.dialogOpen) {
      const next = appendInputText(state.modalValue, text);
      if (next === null) return inputFailure(state);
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
    const rerendered = context.rerenderSafely();
    if (!rerendered.ok) return rerendered;
    context.notify();
    return success({
      target,
      commandId: "input.insert",
      inputRoute: "text",
      render: rerendered.value,
    });
  };
}

function createDispatch(
  context: ShellOperationContext,
  dispatchText: ShellOperations["dispatchText"],
): ShellOperations["dispatch"] {
  return async (target, input) => {
    const normalizedInput = normalizeActionInput(input);
    const focusDirection = focusTraversalDirection(normalizedInput);
    const current = context.getCurrent();
    const nodeId = current.targets[target];
    let result: UIActionResult<UIActionDispatchLike>;
    try {
      result = await context.actions.dispatch(current.scene, nodeId, normalizedInput);
    } catch (cause: unknown) {
      const error = shellOperationError("action.dispatch", cause);
      reportFailure(context.state, error);
      return failure(error);
    }
    if (!result.ok) {
      if (
        result.error.code !== "action-not-found" ||
        !isTextInputTarget(target) ||
        !isTextInputKey(normalizedInput)
      ) {
        reportFailure(context.state, result.error);
        return result;
      }
      return dispatchText(target, normalizedInput.key);
    }
    context.state.target = target;
    focusRequestedTarget(context.state, current, target);
    const firstRender = context.rerenderSafely();
    if (!firstRender.ok) return firstRender;
    let updated = firstRender.value;
    if (focusDirection !== null) {
      const moved = context.hostController.focus.move(focusDirection);
      if (!moved.ok) {
        const error = hostFailureError(moved.error);
        reportFailure(context.state, error);
        return failure(error);
      }
      context.state.focusedNodeId = moved.value?.toString(10) ?? null;
      const rerendered = context.rerenderSafely();
      if (!rerendered.ok) return rerendered;
      updated = rerendered.value;
    }
    context.notify();
    return success({
      target,
      commandId: result.value.commandId,
      inputRoute: result.value.inputRoute,
      render: updated,
    });
  };
}

function createSettleTerminalInput(
  context: ShellOperationContext,
): ShellOperations["settleTerminalInput"] {
  return async (_events = []) => {
    const tasks = context.takePending();
    let actionResults: readonly UIActionResult<unknown>[];
    try {
      actionResults = await Promise.all(tasks);
    } catch (cause: unknown) {
      const error = shellOperationError("shell.input", cause);
      reportFailure(context.state, error);
      return failure(error);
    }
    const failed = actionResults.find((candidate) => !candidate.ok);
    if (failed !== undefined && !failed.ok) {
      reportFailure(context.state, failed.error);
      return failure(failed.error);
    }
    context.state.focusedNodeId =
      context.hostController.focus.state.focusedNodeId?.toString(10) ?? null;
    const focusedTarget = Object.entries(context.getCurrent().targets).find(
      ([, nodeId]) => nodeId === context.state.focusedNodeId,
    )?.[0];
    const selectionHandled = actionResults.some(
      (candidate) => candidate.ok && isSelectionCommand(candidate.value),
    );
    if (focusedTarget !== undefined && isShellTarget(focusedTarget) && !selectionHandled) {
      context.state.target = focusedTarget;
    }
    return success(null);
  };
}

function createDispatchTerminal(
  context: ShellOperationContext,
  settleTerminalInput: ShellOperations["settleTerminalInput"],
): ShellOperations["dispatchTerminal"] {
  return async (event) => {
    context.clearPending();
    const normalizedEvent = normalizeParserEvent(event);
    if (normalizedEvent === null) {
      const error = invalidParserEventError(event);
      reportFailure(context.state, error);
      return failure(error);
    }
    const statusBefore = context.state.statusMessage;
    let result: ReturnType<InputInteractionHost["dispatch"]>;
    try {
      result = context.host.dispatch(normalizedEvent);
    } catch (cause: unknown) {
      const error = shellOperationError("shell.input", cause);
      reportFailure(context.state, error);
      return failure(error);
    }
    if (!result.ok) {
      const error = hostFailureError(result.error);
      reportFailure(context.state, error);
      return failure(error);
    }
    if (!result.value.handled && context.state.statusMessage === statusBefore) {
      return success({
        route: result.value.route,
        handled: false,
        render: context.getCurrent(),
        event: normalizedEvent,
      });
    }
    const settled = await settleTerminalInput();
    if (!settled.ok) return settled;
    const rerendered = context.rerenderSafely();
    if (!rerendered.ok) return rerendered;
    context.notify();
    return success({
      route: result.value.route,
      handled: result.value.handled,
      render: rerendered.value,
      event: normalizedEvent,
    });
  };
}

type UIActionDispatchLike = {
  readonly commandId: string;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic" | "text";
};

function inputFailure(state: MutableShellState): UIActionResult<ShellDispatch> {
  const error = inputLimitError();
  reportFailure(state, error);
  return failure(error);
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

function isShellTarget(value: string): value is ShellTarget {
  switch (value) {
    case "navbar":
    case "sidebar":
    case "tabs":
    case "search":
    case "jobs":
    case "dialog":
      return true;
    default:
      return false;
  }
}
