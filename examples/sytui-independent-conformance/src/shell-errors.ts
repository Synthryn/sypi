import type { InteractionError } from "@sytui/core";
import type { UIActionError, UIActionResult } from "@sytui/jsx";

import { MAX_SHELL_INPUT_CODE_POINTS, type MutableShellState } from "./shell-state.js";

export function success<Value>(value: Value): UIActionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

export function failure<Value>(error: UIActionError): UIActionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

export function reportFailure(state: MutableShellState, error: UIActionError): void {
  const message =
    error.code === "action-invalid-input"
      ? "shell: input rejected"
      : error.code === "action-not-found"
        ? "shell: control unavailable"
        : error.code === "action-disabled"
          ? "shell: control disabled"
          : error.code === "action-handler-missing"
            ? "shell: action unavailable"
            : "shell: action failed";
  setStatus(state, message);
}

export function setStatus(state: MutableShellState, message: string): void {
  if (state.statusMessage === message) return;
  state.statusMessage = message;
  state.revision += 1n;
}

export function shellOperationError(operation: string, cause: unknown): UIActionError {
  return {
    code: "action-handler-failed",
    operation,
    expected: ["a shell operation that completes without throwing"],
    received: [
      cause instanceof Error ? "handler threw an Error" : "handler threw an unknown value",
    ],
    remedy: "repair the shell operation before dispatching input again",
    redacted: true,
  };
}

export function hostFailureError(error: InteractionError): UIActionError {
  return {
    code: "action-handler-failed",
    operation: error.operation,
    expected: error.expected,
    received: error.received,
    remedy: error.remedy,
    redacted: true,
  };
}

export function missingModalError(): UIActionError {
  return {
    code: "action-invalid-input",
    operation: "shell.text",
    expected: ["an open dialog"],
    received: ["closed"],
    remedy: "open the dialog before entering modal text",
    redacted: true,
  };
}

export function inputLimitError(): UIActionError {
  return {
    code: "action-invalid-input",
    operation: "shell.text",
    expected: [`at most ${MAX_SHELL_INPUT_CODE_POINTS} characters`],
    received: ["input exceeds the limit"],
    remedy: "send a shorter text value",
    redacted: true,
  };
}
