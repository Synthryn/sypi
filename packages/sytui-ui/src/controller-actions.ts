import {
  ControllerSet,
  type Controller,
  type ControllerDispatch,
  type ControllerError,
  type ControllerResult,
  type ControllerSetMap,
  type ControllerSnapshot,
} from "@sytui/controllers";
import type { UIActionContext, UIActionHandler } from "@sytui/jsx";
import { dispatchControllerAction, type ControllerActionOptions } from "./controllers.ts";

export { ControllerSet };

/** Stable public command IDs mapped to caller-owned controller names. */
export type ControllerActionMap<Controllers extends ControllerSetMap> = Readonly<
  Record<string, Extract<keyof Controllers, string>>
>;

export type ControllerSetActionMap<Controllers extends ControllerSetMap> =
  ControllerActionMap<Controllers>;

/** A registry handler that reports failed controller dispatches as action failures. */
export type ControllerSetActionHandler = UIActionHandler;

/**
 * Dispatches one public action through the named controller selected by its
 * command ID. The existing action-to-controller conversion is shared by
 * keyboard, pointer, and programmatic routes.
 */
export function dispatchControllerSetAction<Controllers extends ControllerSetMap>(
  set: ControllerSet<Controllers>,
  actions: ControllerActionMap<Controllers>,
  context: UIActionContext,
  options?: ControllerActionOptions,
): ControllerResult<ControllerDispatch<ControllerSnapshot>> {
  const name = ownMappedControllerName(actions, context.commandId);
  if (name === undefined) {
    return failure(
      "controller-action.route",
      context.commandId,
      "a command ID mapped to a named controller",
      "map the public command ID before dispatching the action",
    );
  }
  const registeredController = controllerForName(set, name);
  if (registeredController === undefined) {
    return failure(
      "controller-action.controller",
      name,
      "a controller registered under the mapped name",
      "register the mapped controller before dispatching the action",
    );
  }
  const controller = controllerSetProxy(set, name, registeredController);
  try {
    return dispatchControllerAction(controller, context, options);
  } catch {
    return failure(
      "controller-action.dispatch",
      context.commandId,
      "a controller that returns a typed dispatch result",
      "repair the mapped controller before dispatching the action",
    );
  }
}

/** Creates a registry-compatible handler without duplicating route plumbing. */
export function createControllerSetActionHandler<Controllers extends ControllerSetMap>(
  set: ControllerSet<Controllers>,
  actions: ControllerActionMap<Controllers>,
): ControllerSetActionHandler {
  return (context) => {
    const result = dispatchControllerSetAction(set, actions, context);
    if (!result.ok) throw new ControllerSetActionError(result.error);
  };
}

class ControllerSetActionError extends Error {
  readonly controllerError: ControllerError;

  constructor(error: ControllerError) {
    super(`controller action dispatch failed: ${error.code}`);
    this.name = "ControllerSetActionError";
    this.controllerError = error;
  }
}

function controllerSetProxy<Controllers extends ControllerSetMap>(
  set: ControllerSet<Controllers>,
  name: string,
  registeredController: Controller<ControllerSnapshot>,
): Controller<ControllerSnapshot> {
  return {
    get snapshot() {
      return registeredController.snapshot;
    },
    get listenerFailure() {
      return set.listenerFailure;
    },
    subscribe: () => () => undefined,
    dispatch: (input) => set.dispatch(name, input),
    dispose: () => Object.freeze({ ok: true as const, value: null }),
  };
}

function failure(
  operation: string,
  received: string,
  expected: string,
  remedy: string,
): ControllerResult<never> {
  const error: ControllerError = Object.freeze({
    code: "controller-invalid-input",
    operation,
    expected: Object.freeze([expected]),
    received: Object.freeze([received]),
    remedy,
    redacted: true,
  });
  return Object.freeze({ ok: false as const, error });
}

function ownMappedControllerName(actions: unknown, commandId: string): string | undefined {
  if ((typeof actions !== "object" && typeof actions !== "function") || actions === null) {
    return undefined;
  }
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = Object.getOwnPropertyDescriptor(actions, commandId);
  } catch {
    return undefined;
  }
  if (descriptor === undefined || !("value" in descriptor)) return undefined;
  return typeof descriptor.value === "string" ? descriptor.value : undefined;
}

function controllerForName<Controllers extends ControllerSetMap>(
  set: ControllerSet<Controllers>,
  name: string,
): Controller<ControllerSnapshot> | undefined {
  // The map-shaped view exposes the runtime lookup overload without weakening
  // the caller's concrete controller map or trusting a forged mapped name.
  const mapSet: ControllerSet = set;
  return mapSet.controller(name);
}
