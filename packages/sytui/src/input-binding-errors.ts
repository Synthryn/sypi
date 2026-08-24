import { SytuiAppError } from "./errors.ts";
import type { UIActionContext } from "./public-types.ts";

export function missingActionHandler(context: UIActionContext): SytuiAppError {
  return new SytuiAppError({
    code: "SYTUI_APP_ACTION_HANDLER_MISSING",
    message: `no action handler is registered for ${context.commandId}`,
    remedy: 'register the command in actions or set actionPolicy to "allow-unmanaged"',
    cause: context.commandId,
  });
}

export function inputFailure(expected: string, received: string, remedy: string): SytuiAppError {
  return new SytuiAppError({
    code: "SYTUI_APP_INPUT_FAILURE",
    message: received,
    remedy,
    cause: `expected ${expected}; received ${received}`,
  });
}
