import { ModeLeaseError, type ModeLeaseRequest, type TerminalMode } from "./mode-lease-types.ts";

export function closedModeError(received: string): ModeLeaseError {
  return new ModeLeaseError(
    "SYTUI_MODE_CLOSED",
    "an open mode manager",
    received,
    "create a new terminal session",
  );
}

export function pendingModeOperationError(): ModeLeaseError {
  return new ModeLeaseError(
    "SYTUI_MODE_CONTROLLER_FAILURE",
    "an idle mode manager",
    "an asynchronous mode operation is pending",
    "await the pending mode operation before using the synchronous boundary",
  );
}

export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  if (typeof value !== "object" || value === null) return false;
  try {
    const then = (value as { readonly then?: unknown }).then;
    return typeof then === "function";
  } catch {
    return false;
  }
}

export function validateRequest(mode: TerminalMode, request: ModeLeaseRequest): void {
  if (request.surfaceId.length === 0 || request.surfaceId.length > 128) {
    throw new ModeLeaseError(
      "SYTUI_MODE_INVALID_SURFACE",
      "a bounded non-empty surface ID",
      "invalid surface ID",
      "provide a surface ID of at most 128 characters",
    );
  }
  if (mode === "alternate-screen" && request.surfaceKind !== "fullscreen") {
    throw new ModeLeaseError(
      "SYTUI_MODE_INVALID_SURFACE",
      "alternate screen owned by a fullscreen surface",
      request.surfaceKind,
      "use a fullscreen surface or keep the surface inline",
    );
  }
}

export function toModeError(cause: unknown, operation: string, mode: TerminalMode): ModeLeaseError {
  if (cause instanceof ModeLeaseError) return cause;
  return new ModeLeaseError(
    "SYTUI_MODE_CONTROLLER_FAILURE",
    `a successful mode ${operation}`,
    cause instanceof Error ? `${mode}: ${cause.message}` : `${mode}: unknown controller failure`,
    "report the mode failure and restore through a fresh terminal route",
  );
}
