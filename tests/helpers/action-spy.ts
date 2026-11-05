import { createRoot, type ReactRoot } from "@sytui/react";
import { UIActionRegistry, type UIActionHandler } from "@sytui/jsx";
import {
  testRender,
  type ComponentTestRenderer,
  type ComponentTestRendererOptions,
} from "@sytui/testing";
import { createElement, type ReactNode } from "react";
import type { EmbeddableView } from "../../apps/tui/src/presentation/react-bridge.tsx";

/** Decides what runs when `commandId` is dispatched: the registered `handler`, or a wrapper. */
export type ActionObserver = (commandId: string, handler: UIActionHandler) => UIActionHandler;

class ObservedActionRegistry extends UIActionRegistry {
  readonly #observe: ActionObserver;

  constructor(observe: ActionObserver) {
    super();
    this.#observe = observe;
  }

  override getHandler(commandId: string): UIActionHandler | undefined {
    const handler = super.getHandler(commandId);
    return handler && this.#observe(commandId, handler);
  }
}

/** A renderer together with the registry its root dispatches through. */
export interface MountedNode {
  readonly renderer: ComponentTestRenderer;
  readonly registry: ReactRoot["actionRegistry"];
}

/**
 * Renders `element` in its own root and returns the root's registry, so a test can dispatch to or
 * look up the handlers that mounted controls own. Every handler passes through `observe` when
 * one is given.
 */
export function mountNode(
  element: ReactNode,
  options: Omit<ComponentTestRendererOptions, "actionRegistry">,
  observe?: ActionObserver,
): MountedNode {
  const { actions, ...rest } = options;
  const actionRegistry = observe ? new ObservedActionRegistry(observe) : new UIActionRegistry();
  const root = createRoot({ ...(actions ? { actions } : {}), actionRegistry });
  root.render(element);
  return { renderer: testRender(root, { ...rest, actionRegistry }), registry: actionRegistry };
}

export function mountView(
  view: EmbeddableView,
  options: Omit<ComponentTestRendererOptions, "actionRegistry">,
  observe?: ActionObserver,
): MountedNode {
  return mountNode(createElement(view.Component, {}), options, observe);
}

export function renderViewObserved(
  view: EmbeddableView,
  options: Omit<ComponentTestRendererOptions, "actionRegistry">,
  observe: ActionObserver,
): ComponentTestRenderer {
  return mountView(view, options, observe).renderer;
}
