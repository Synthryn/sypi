import type {
  SytuiInputFocusEvent,
  SytuiInputSignalEvent,
  SytuiInputTextEvent,
} from "./public-types.ts";
import type {
  MutablePartial,
  SytuiControllerInput,
  SytuiInputBinding,
  SytuiInputInteractionOptions,
} from "./input-binding.ts";

export interface InputBindingCompositionBridge {
  readonly getFocusedBinding: () => SytuiInputBinding | undefined;
  readonly getInputBindings: () => readonly SytuiInputBinding[];
  readonly dispatchComposition: (binding: SytuiInputBinding, event: SytuiInputTextEvent) => boolean;
  readonly cancelComposition: (binding: SytuiInputBinding) => void;
}

interface CompositionBindingOwner {
  readonly binding: SytuiInputBinding;
  readonly routeGeneration: string;
}

interface CompositionBindingTracker {
  readonly validate: (
    binding: SytuiInputBinding | undefined,
    event: SytuiInputTextEvent,
  ) => boolean;
  readonly dispatch: (
    binding: SytuiInputBinding | undefined,
    event: SytuiInputTextEvent,
  ) => boolean;
  readonly cancelOwner: () => boolean;
}

function sameBinding(left: SytuiInputBinding, right: SytuiInputBinding): boolean {
  return left.nodeId === right.nodeId && left.controller === right.controller;
}

function createCompositionBindingTracker(
  bridge: InputBindingCompositionBridge,
): CompositionBindingTracker {
  let owner: CompositionBindingOwner | null = null;
  let rejectedOwner: CompositionBindingOwner | null = null;
  const cancelOwner = (): boolean => {
    if (owner === null) return false;
    bridge.cancelComposition(owner.binding);
    rejectedOwner = owner;
    owner = null;
    return true;
  };
  const validate = (
    binding: SytuiInputBinding | undefined,
    event: SytuiInputTextEvent,
  ): boolean => {
    if (owner === null) {
      if (rejectedOwner === null || event.composition === "start") {
        if (event.composition === "start") rejectedOwner = null;
        return true;
      }
      return false;
    }
    if (
      binding !== undefined &&
      sameBinding(owner.binding, binding) &&
      owner.routeGeneration === event.routeGeneration
    ) {
      return true;
    }
    cancelOwner();
    return event.composition === "start";
  };
  const dispatch = (
    binding: SytuiInputBinding | undefined,
    event: SytuiInputTextEvent,
  ): boolean => {
    if (binding === undefined) return false;
    if (!validate(binding, event)) return false;
    if (event.composition === "start" || event.composition === "update") {
      rejectedOwner = null;
      owner = { binding, routeGeneration: event.routeGeneration };
    }
    const handled = bridge.dispatchComposition(binding, event);
    if (event.composition === "end" || event.composition === "cancel") {
      owner = null;
      rejectedOwner = null;
    }
    return handled;
  };
  return {
    validate,
    dispatch,
    cancelOwner,
  };
}

export function installInputCompositionInteractionOptions(
  options: MutablePartial<SytuiInputInteractionOptions>,
  existing: SytuiInputInteractionOptions | undefined,
  bridge: InputBindingCompositionBridge,
): void {
  const tracker = createCompositionBindingTracker(bridge);
  const cancelTrackedComposition = (): void => {
    if (!tracker.cancelOwner()) {
      cancelInputCompositions(bridge.getInputBindings(), bridge.cancelComposition);
    }
  };
  options.onComposition = (event) => {
    const binding = bridge.getFocusedBinding();
    if (!tracker.validate(binding, event)) return false;
    const existingResult = existing?.onComposition?.(event);
    const textResult = existing?.onText?.(event);
    return existingResult === true || textResult === true || tracker.dispatch(binding, event);
  };
  options.onFocus = (event) => {
    if (!event.focused) cancelTrackedComposition();
    existing?.onFocus?.(event);
  };
  options.onSignal = (event) => {
    if (event.signal === "suspend") cancelTrackedComposition();
    existing?.onSignal?.(event);
  };
  if (existing?.onCompositionAsync !== undefined || existing?.onTextAsync !== undefined) {
    options.onCompositionAsync = (event, context) =>
      dispatchCompositionAsync(event, existing, bridge, tracker, context);
  }
  if (existing?.onFocusAsync !== undefined) {
    options.onFocusAsync = async (event: SytuiInputFocusEvent, context) => {
      if (!event.focused) cancelTrackedComposition();
      await existing.onFocusAsync?.(event, context);
    };
  }
  if (existing?.onSignalAsync !== undefined) {
    options.onSignalAsync = async (event: SytuiInputSignalEvent, context) => {
      if (event.signal === "suspend") cancelTrackedComposition();
      await existing.onSignalAsync?.(event, context);
    };
  }
}

export function textControllerInput(event: SytuiInputTextEvent): SytuiControllerInput {
  if (event.composition !== undefined) {
    return {
      kind: "command",
      commandId: `input.composition-${event.composition}`,
      ...(event.composition === "cancel" ? {} : { text: event.preedit ?? event.text }),
      ...(event.compositionCursor === undefined
        ? {}
        : { compositionCursor: event.compositionCursor }),
      ...(event.selectionStart === undefined
        ? {}
        : { compositionSelectionStart: event.selectionStart }),
      ...(event.selectionEnd === undefined ? {} : { compositionSelectionEnd: event.selectionEnd }),
    };
  }
  return { kind: "command", commandId: "input.insert", text: event.text };
}

export function cancelInputCompositions(
  bindings: readonly SytuiInputBinding[],
  cancel: (binding: SytuiInputBinding) => void,
): void {
  for (const binding of bindings) {
    cancel(binding);
  }
}

async function dispatchCompositionAsync(
  event: SytuiInputTextEvent,
  existing: SytuiInputInteractionOptions,
  bridge: InputBindingCompositionBridge,
  tracker: CompositionBindingTracker,
  context?: Parameters<NonNullable<SytuiInputInteractionOptions["onCompositionAsync"]>>[1],
): Promise<boolean | void> {
  const binding = bridge.getFocusedBinding();
  if (!tracker.validate(binding, event)) return false;
  const compositionResult =
    existing.onCompositionAsync === undefined
      ? existing.onComposition?.(event)
      : await existing.onCompositionAsync(event, context);
  const textResult =
    existing.onTextAsync === undefined
      ? existing.onText?.(event)
      : await existing.onTextAsync(event, context);
  if (compositionResult === true || textResult === true) return true;
  return tracker.dispatch(binding, event);
}
