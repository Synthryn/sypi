import { success, type ControllerDispatch, type ControllerResult } from "./shared.ts";
import type { TextInputSnapshot } from "./text-input.ts";

export function textInputDispatchResult(
  commandId: string,
  before: TextInputSnapshot,
  snapshot: TextInputSnapshot,
): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
  return success(
    Object.freeze({
      commandId,
      changed: snapshot !== before,
      activated: false,
      snapshot,
    }),
  );
}
