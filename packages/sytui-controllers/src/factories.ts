import { describeCause, failure, invalidInput, success, type ControllerResult } from "./shared.ts";
import { SelectionController, type SelectionControllerOptions } from "./selection.ts";
import { TextInputController, type TextInputControllerOptions } from "./text-input.ts";
import {
  VirtualizationController,
  type VirtualizationControllerOptions,
} from "./virtualization.ts";

export function createSelectionController(
  options: SelectionControllerOptions,
): ControllerResult<SelectionController> {
  try {
    return success(new SelectionController(options));
  } catch (cause: unknown) {
    return failure(
      invalidInput("selection.create", describeCause(cause), "valid bounded selection options"),
    );
  }
}

export function createTextInputController(
  options: TextInputControllerOptions = {},
): ControllerResult<TextInputController> {
  try {
    return success(new TextInputController(options));
  } catch (cause: unknown) {
    return failure(
      invalidInput("input.create", describeCause(cause), "valid bounded input options"),
    );
  }
}

export function createVirtualizationController(
  options: VirtualizationControllerOptions,
): ControllerResult<VirtualizationController> {
  try {
    return success(new VirtualizationController(options));
  } catch (cause: unknown) {
    return failure(
      invalidInput(
        "virtualization.create",
        describeCause(cause),
        "valid bounded virtualization options",
      ),
    );
  }
}
