import type { UIElement } from "./types.ts";

/** Private metadata retained for facade-owned automatic input discovery. */
export interface UIInputControllerMetadata {
  readonly controller: object;
  readonly multiline?: boolean;
}

const metadataByElement = new WeakMap<UIElement, UIInputControllerMetadata>();

/**
 * Retain a controller on an unkeyed input without serializing it into scene
 * props. The facade may then assign its own bounded scene identity.
 */
export function retainInputController(
  element: UIElement,
  controller: object,
  multiline = false,
): UIElement {
  if (element.kind !== "input") throw new TypeError("input controller metadata requires an input");
  if (element.props.id !== undefined) return element;
  metadataByElement.set(
    element,
    Object.freeze({ controller, ...(multiline ? { multiline: true } : {}) }),
  );
  return element;
}

/** Read non-serialized input metadata while constructing the facade bindings. */
export function inputControllerMetadataFor(
  element: UIElement,
): UIInputControllerMetadata | undefined {
  return metadataByElement.get(element);
}
