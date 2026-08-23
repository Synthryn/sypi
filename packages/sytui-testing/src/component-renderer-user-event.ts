import type { InputInteractionReceipt } from "@sytui/host-node";

import type { ComponentTestRenderer } from "./component-renderer.ts";
import { failure, inputError } from "./component-renderer-errors.ts";
import type {
  ComponentTestResult,
  ComponentTestScreenMatch,
  ComponentTestUserEvent,
} from "./component-renderer-types.ts";

export function createUserEvent(renderer: ComponentTestRenderer): ComponentTestUserEvent {
  const events: ComponentTestUserEvent = {
    click: (column: number, row: number, options) => renderer.dispatchClick(column, row, options),
    clickTarget: (target, options) => clickTarget(renderer, target, options),
    fill: (text) => renderer.dispatchFill(text),
    flush: () => renderer.flush(),
    idle: () => renderer.idle(),
    keyboard: (input) => renderer.dispatchKey(input),
    paste: (text) => renderer.dispatchPaste(text),
    pointer: (input) => renderer.dispatchPointer(input),
    resize: (input, rows) => renderer.dispatchResize(input, rows),
    type: (text) => renderer.dispatchText(text),
    text: (text) => renderer.dispatchText(text),
  };
  return Object.freeze(events);
}

function clickTarget(
  renderer: ComponentTestRenderer,
  target: ComponentTestScreenMatch,
  options: Parameters<ComponentTestUserEvent["clickTarget"]>[1] = {},
): Promise<ComponentTestResult<InputInteractionReceipt>> {
  const bounds = target.node?.bounds;
  if (bounds === null || bounds === undefined || bounds.width < 1 || bounds.height < 1) {
    return Promise.resolve(
      failure(
        inputError(
          "user.clickTarget",
          ["an accessibility match with visible cell bounds"],
          [target.nodeId ?? "unlabelled text"],
          "query a visible semantic node before clicking it",
        ),
      ),
    );
  }
  const column = bounds.column + Math.floor(bounds.width / 2);
  const row = bounds.row + Math.floor(bounds.height / 2);
  return renderer.dispatchClick(column, row, options);
}

export const userEvent = createUserEvent;
