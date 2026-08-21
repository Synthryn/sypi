import {
  DialogController,
  ListController,
  SelectionController,
  TableController,
  TabsController,
  TextInputController,
  type Controller,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
  type DialogSnapshot,
  type SelectionSnapshot,
  type TextInputSnapshot,
} from "@sytui/controllers";
import type { UIActionContext, UIKey } from "@sytui/jsx";

export {
  DialogController,
  ListController,
  SelectionController,
  TableController,
  TabsController,
  TextInputController,
};
export type {
  Controller,
  ControllerDispatch,
  ControllerInput,
  ControllerResult,
  ControllerSnapshot,
  DialogSnapshot,
  SelectionSnapshot,
  TextInputSnapshot,
};

/** Optional data needed when an action targets one item in a controller. */
export interface ControllerActionOptions {
  readonly index?: number;
  readonly delta?: number;
  readonly text?: string;
}

/**
 * Converts a registry action into the controller input contract. The renderer
 * remains unaware of controllers; applications can use this at the action
 * boundary and re-render from the controller snapshot.
 */
export function dispatchControllerAction<State extends ControllerSnapshot>(
  controller: Controller<State>,
  context: UIActionContext,
  options: ControllerActionOptions = {},
): ControllerResult<ControllerDispatch<State>> {
  return controller.dispatch(controllerInput(context, options));
}

/** Finds the selection index represented by an action's stable item ID. */
export function selectionIndexForAction(
  snapshot: SelectionSnapshot,
  actionId: UIKey,
): number | undefined {
  const index = snapshot.items.findIndex((item) => item.id === String(actionId));
  return index < 0 ? undefined : index;
}

/** Returns a selection snapshot only when its item identity matches the view. */
export function matchingSelectionSnapshot(
  snapshot: SelectionSnapshot,
  itemIds: readonly UIKey[],
): SelectionSnapshot | undefined {
  if (snapshot.items.length !== itemIds.length) return undefined;
  for (let index = 0; index < itemIds.length; index += 1) {
    if (snapshot.items[index]?.id !== String(itemIds[index])) return undefined;
  }
  return snapshot;
}

function controllerInput(
  context: UIActionContext,
  options: ControllerActionOptions,
): ControllerInput {
  if (context.inputRoute === "pointer") {
    return {
      kind: "pointer",
      gesture: context.gesture ?? "activate",
      ...(options.index === undefined ? {} : { index: options.index }),
      ...(options.delta === undefined ? {} : { delta: options.delta }),
    };
  }
  if (context.inputRoute === "keyboard") {
    const stroke = context.sequence?.at(-1);
    return {
      kind: "keyboard",
      key: context.key ?? stroke?.key ?? "",
      modifiers: context.modifiers ?? stroke?.modifiers,
    };
  }
  return {
    kind: "command",
    commandId: controllerCommandId(context.commandId),
    ...(options.index === undefined ? {} : { index: options.index }),
    ...(options.delta === undefined ? {} : { amount: options.delta }),
    ...(options.text === undefined ? {} : { text: options.text }),
  };
}

function controllerCommandId(commandId: string): string {
  switch (commandId) {
    case "tabs.select":
    case "list.select":
    case "table.select":
      return "selection.select";
    default:
      return commandId;
  }
}
