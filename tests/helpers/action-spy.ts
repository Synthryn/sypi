import { createRoot, type ReactRoot } from "@sytui/react";
import { UIActionRegistry, type UIActionContext, type UIActionHandler } from "@sytui/jsx";
import {
  testRender,
  type ComponentTestRenderer,
  type ComponentTestRendererOptions,
} from "@sytui/testing";
import { createElement, type ReactNode } from "react";
import type { EmbeddableView } from "../../apps/tui/src/presentation/react-bridge.tsx";

/** Replaces (or hides, with `undefined`) the handler a mounted view owns for `commandId`. */
export type HandlerWrap = (
  commandId: string,
  handler: UIActionHandler,
) => UIActionHandler | undefined;

/** A registry whose dispatch resolves every mounted handler through `wrap`. */
export class SpyActionRegistry extends UIActionRegistry {
  readonly #wrap: HandlerWrap;

  constructor(wrap: HandlerWrap) {
    super();
    this.#wrap = wrap;
  }

  override getHandler(commandId: string): UIActionHandler | undefined {
    const handler = super.getHandler(commandId);
    return handler && this.#wrap(commandId, handler);
  }
}

export interface SpiedRender {
  readonly renderer: ComponentTestRenderer;
  /** The registry the renderer dispatches through; `getHandler` is `undefined` once unmounted. */
  readonly registry: UIActionRegistry;
}

/** Renders `element` in a fresh root whose registry resolves handlers through `wrap`. */
export function renderNodeSpied(
  element: ReactNode,
  options: Omit<ComponentTestRendererOptions, "actionRegistry">,
  wrap: HandlerWrap = (_commandId, handler) => handler,
): SpiedRender {
  const registry = new SpyActionRegistry(wrap);
  const { actions, ...rest } = options;
  const root = createRoot(
    actions ? { actions, actionRegistry: registry } : { actionRegistry: registry },
  );
  root.render(element);
  return { renderer: testRender(root, { ...rest, actionRegistry: registry }), registry };
}

export function renderViewSpied(
  view: EmbeddableView,
  options: Omit<ComponentTestRendererOptions, "actionRegistry">,
  wrap?: HandlerWrap,
): SpiedRender {
  return renderNodeSpied(createElement(view.Component, {}), options, wrap);
}

/** The direct (keyboard) activation a person's control press delivers to its owner. */
export function keyboardContext(commandId: string): UIActionContext {
  return { nodeId: "", actionId: commandId, commandId, inputRoute: "keyboard" };
}

/**
 * The handler `registry` has for `commandId` right now, captured so it can be invoked after the
 * control is gone. The default context is a direct activation of that command.
 */
export function mountedAction(
  registry: UIActionRegistry,
  commandId: string,
): (context?: UIActionContext) => void | Promise<void> {
  const handler = registry.getHandler(commandId);
  if (!handler) throw new Error(`no mounted handler for ${commandId}`);
  return (context = keyboardContext(commandId)) => handler(context);
}

/**
 * Dispatches `call` the way a late or foreign caller would. The refusal is either the owner's
 * own check or, once the control left the tree, the root's `react-adapter-disposed` rejection;
 * any other failure propagates.
 */
export async function dispatchRefused(call: () => void | Promise<void>): Promise<void> {
  try {
    await call();
  } catch (error) {
    if (!(error instanceof Error && Reflect.get(error, "code") === "react-adapter-disposed")) {
      throw error;
    }
  }
}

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
