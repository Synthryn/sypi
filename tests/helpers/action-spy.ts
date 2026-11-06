import { sypiTheme } from "../../apps/tui/src/presentation/theme.ts";
import assert from "node:assert/strict";
import { createRoot, type ReactRoot } from "@sytui/react";
import { UIActionRegistry, type UIActionContext, type UIActionHandler } from "@sytui/jsx";
import {
  testRender,
  type ComponentTestRenderer,
  type ComponentTestRendererOptions,
} from "@sytui/testing";
import { createElement, type ReactNode } from "react";
import type { EmbeddableView } from "../../apps/tui/src/presentation/react-bridge.tsx";

/** Replaces the handler a mounted view owns for `commandId`. */
export type HandlerWrap = (commandId: string, handler: UIActionHandler) => UIActionHandler;

/**
 * A registry whose handlers are wrapped when they register. The root's real dispatch path reads
 * its private handler table, so only a registration-time wrap sees every activation (clicks,
 * keys and direct `getHandler` lookups alike).
 */
class WrappedActionRegistry extends UIActionRegistry {
  readonly #wrap: HandlerWrap;
  /** Every id ever registered; `mountedAction` finds the live id of a base id among them. */
  readonly registeredIds = new Set<string>();

  constructor(wrap: HandlerWrap) {
    super();
    this.#wrap = wrap;
  }

  override register(commandId: string, handler: UIActionHandler) {
    this.registeredIds.add(commandId);
    return super.register(commandId, this.#wrap(commandId, handler));
  }

  override registerLease(commandId: string, handler: UIActionHandler) {
    this.registeredIds.add(commandId);
    return super.registerLease(commandId, this.#wrap(commandId, handler));
  }
}

/** `commandId` without the `:g<n>` generation a view bound it to and the `@<node>.<action>` scope a dispatch adds. */
export function baseCommandId(commandId: string | null | undefined): string | undefined {
  return commandId?.replace(/:g\d+(?:@.*)?$|@.*$/u, "");
}

/** The id `registry` currently serves for `baseId`: the id itself, or its newest `:g<n>` binding. */
export function liveCommandId(registry: UIActionRegistry, baseId: string): string {
  if (registry.getHandler(baseId)) return baseId;
  const ids =
    registry instanceof WrappedActionRegistry ? registry.registeredIds : new Set<string>();
  let best: { id: string; generation: number } | undefined;
  for (const id of ids) {
    const match = /^(.*):g(\d+)$/u.exec(id);
    if (match?.[1] !== baseId || !registry.getHandler(id)) continue;
    const generation = Number(match[2]);
    if (!best || generation > best.generation) best = { id, generation };
  }
  return best?.id ?? baseId;
}

/** Every id `registry` serves a handler for right now, oldest registration first. */
export function liveCommandIds(registry: UIActionRegistry): string[] {
  if (!(registry instanceof WrappedActionRegistry)) return [];
  return [...registry.registeredIds].filter((id) => registry.getHandler(id));
}

/** A registry whose dispatch resolves every mounted handler through `wrap`. */
export class SpyActionRegistry extends WrappedActionRegistry {}

/**
 * Starts the named commands without awaiting them, as a press does not wait for the read it
 * starts. A held read would otherwise stall the renderer's serialized dispatch queue.
 */
export function detached(...baseIds: readonly string[]): HandlerWrap {
  const ids = new Set(baseIds);
  return (commandId, handler) =>
    ids.has(baseCommandId(commandId) ?? commandId)
      ? (context) => {
          // A read still held at teardown is refused by the root; anything else stays unhandled.
          void Promise.resolve(handler(context)).catch((error: unknown) => {
            if (
              !(error instanceof Error && Reflect.get(error, "code") === "react-adapter-disposed")
            )
              throw error;
          });
        }
      : handler;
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
  return {
    renderer: testRender(root, { theme: sypiTheme(), ...rest, actionRegistry: registry }),
    registry,
  };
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
 * The handler `registry` has for `baseId` (or its live generation-bound id) right now, captured so it can be invoked after the
 * control is gone. The default context is a direct activation of that command.
 */
export function mountedAction(
  registry: UIActionRegistry,
  baseId: string,
): (context?: UIActionContext) => void | Promise<void> {
  const commandId = liveCommandId(registry, baseId);
  const handler = registry.getHandler(commandId);
  if (!handler) throw new Error(`no mounted handler for ${commandId}`);
  return (context = keyboardContext(commandId)) => handler(context);
}

/**
 * Dispatches `call` the way a late or foreign caller would. The refusal is either the owner's
 * own check or, once the control left the tree, the root's `react-adapter-disposed` rejection;
 * any other failure propagates. A call that returns normally is only a refusal if it had no
 * effect, so `effect` must read what the call would have changed (a count or a plain-data
 * snapshot): it is compared, serialised, before and after.
 */
export async function dispatchRefused(
  call: () => void | Promise<void>,
  effect: () => unknown,
): Promise<void> {
  const before = JSON.stringify(effect());
  try {
    await call();
  } catch (error) {
    if (!(error instanceof Error && Reflect.get(error, "code") === "react-adapter-disposed")) {
      throw error;
    }
  }
  assert.equal(JSON.stringify(effect()), before, "a refused dispatch must have no effect");
}

/**
 * Dispatches a handler a control registered before it was replaced. The control's registration
 * is gone, so the root must reject the call; running the owner's closure (even to a silent
 * no-op) is not a refusal.
 */
export async function dispatchStale(call: () => void | Promise<void>): Promise<void> {
  await assert.rejects(
    async () => call(),
    (error: unknown) =>
      error instanceof Error && Reflect.get(error, "code") === "react-adapter-disposed",
    "a stale registration must be refused by the root",
  );
}

/** Decides what runs when `commandId` is dispatched: the registered `handler`, or a wrapper. */
export type ActionObserver = HandlerWrap;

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
  const actionRegistry = new WrappedActionRegistry(observe ?? ((_commandId, handler) => handler));
  const root = createRoot({ ...(actions ? { actions } : {}), actionRegistry });
  root.render(element);
  return {
    renderer: testRender(root, { theme: sypiTheme(), ...rest, actionRegistry }),
    registry: actionRegistry,
  };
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
