import {
  createActionRegistry,
  UIActionRegistry,
  type UIActionBinding,
  type UIActionContext,
  type UIActionDispatch,
  type UIActionError,
  type UIActionErrorCode,
  type UIActionHandler,
  type UIActionInput,
  type UIActionLinkMetadata,
  type UIActionRegistryOptions,
  type UIActionResult,
  type UIKey,
  type UIKeyboardRoute,
  type UIPointerActionMetadata,
  type UIPointerRoute,
} from "@sytui/jsx";

export { createActionRegistry, UIActionRegistry };
export type {
  UIActionContext,
  UIActionDispatch,
  UIActionError,
  UIActionErrorCode,
  UIActionHandler,
  UIActionInput,
  UIActionLinkMetadata,
  UIActionRegistryOptions,
  UIActionResult,
  UIPointerActionMetadata,
};

/** Options for a portable action shared by keyboard and pointer input. */
export interface ActionBindingOptions {
  readonly actionId?: UIKey;
  readonly commandId: string;
  readonly title?: string;
  readonly disabled?: boolean;
  readonly keyboardRoutes?: readonly UIKeyboardRoute[];
  readonly pointerRoutes?: readonly UIPointerRoute[];
}

/**
 * Creates an immutable binding that the scene projector and action registry
 * can consume without carrying executable callbacks in scene props.
 */
export function createActionBinding(options: ActionBindingOptions): UIActionBinding {
  return Object.freeze({
    ...(options.actionId === undefined ? {} : { actionId: options.actionId }),
    commandId: options.commandId,
    title: options.title ?? options.commandId,
    disabled: options.disabled ?? false,
    keyboardRoutes: freezeKeyboardRoutes(options.keyboardRoutes),
    pointerRoutes: freezePointerRoutes(options.pointerRoutes),
  });
}

function freezeKeyboardRoutes(
  routes: readonly UIKeyboardRoute[] | undefined,
): readonly UIKeyboardRoute[] {
  const source = routes === undefined ? [{ keys: ["Enter"] }] : routes;
  return Object.freeze(
    source.map((route) => Object.freeze({ keys: Object.freeze([...route.keys]) })),
  );
}

function freezePointerRoutes(
  routes: readonly UIPointerRoute[] | undefined,
): readonly UIPointerRoute[] {
  return Object.freeze(
    (routes ?? [{ gesture: "activate", button: "primary" }]).map((route) =>
      Object.freeze({ ...route }),
    ),
  );
}
