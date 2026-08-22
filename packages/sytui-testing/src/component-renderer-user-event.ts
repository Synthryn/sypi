import type { ComponentTestRenderer } from "./component-renderer.ts";
import type { ComponentTestUserEvent } from "./component-renderer-types.ts";

export function createUserEvent(renderer: ComponentTestRenderer): ComponentTestUserEvent {
  const events: ComponentTestUserEvent = {
    click: (column: number, row: number, options) => renderer.dispatchClick(column, row, options),
    flush: () => renderer.flush(),
    idle: () => renderer.idle(),
    keyboard: (input) => renderer.dispatchKey(input),
    paste: (text) => renderer.dispatchPaste(text),
    pointer: (input) => renderer.dispatchPointer(input),
    resize: (input, rows) => renderer.dispatchResize(input, rows),
    text: (text) => renderer.dispatchText(text),
  };
  return Object.freeze(events);
}

export const userEvent = createUserEvent;
