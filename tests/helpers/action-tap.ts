import { createRoot } from "@sytui/react";
import { UIActionRegistry } from "@sytui/jsx";
import {
  testRender,
  type ComponentTestRenderer,
  type ComponentTestRendererOptions,
} from "@sytui/testing";
import type { ReactNode } from "react";
import type { ActionObserver } from "./action-spy.ts";

/**
 * A registry whose handlers are wrapped when a control registers them. The registry dispatches
 * the handler it stored, so only a wrapper installed here sees the activations a person's click
 * or key press delivers; overriding `getHandler` does not.
 */
class TapRegistry extends UIActionRegistry {
  readonly #observe: ActionObserver;

  constructor(observe: ActionObserver) {
    super();
    this.#observe = observe;
  }

  override register(...[commandId, handler]: Parameters<UIActionRegistry["register"]>) {
    return super.register(commandId, this.#observe(commandId, handler));
  }

  override registerLease(...[commandId, handler]: Parameters<UIActionRegistry["registerLease"]>) {
    return super.registerLease(commandId, this.#observe(commandId, handler));
  }
}

/** Renders `element` in its own root whose every delivered activation passes through `observe`. */
export function mountTapped(
  element: ReactNode,
  options: Omit<ComponentTestRendererOptions, "actionRegistry">,
  observe: ActionObserver,
): { readonly renderer: ComponentTestRenderer; readonly registry: UIActionRegistry } {
  const actionRegistry = new TapRegistry(observe);
  const root = createRoot({ actionRegistry });
  root.render(element);
  return { renderer: testRender(root, { ...options, actionRegistry }), registry: actionRegistry };
}
