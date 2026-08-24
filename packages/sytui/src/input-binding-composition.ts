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

export function installInputCompositionInteractionOptions(
  options: MutablePartial<SytuiInputInteractionOptions>,
  existing: SytuiInputInteractionOptions | undefined,
  bridge: InputBindingCompositionBridge,
): void {
  options.onComposition = (event) => {
    const existingResult = existing?.onComposition?.(event);
    const textResult = existing?.onText?.(event);
    const binding = bridge.getFocusedBinding();
    return (
      existingResult === true ||
      textResult === true ||
      (binding !== undefined && bridge.dispatchComposition(binding, event))
    );
  };
  options.onFocus = (event) => {
    if (!event.focused)
      cancelInputCompositions(bridge.getInputBindings(), bridge.cancelComposition);
    existing?.onFocus?.(event);
  };
  options.onSignal = (event) => {
    if (event.signal === "suspend")
      cancelInputCompositions(bridge.getInputBindings(), bridge.cancelComposition);
    existing?.onSignal?.(event);
  };
  if (existing?.onCompositionAsync !== undefined || existing?.onTextAsync !== undefined) {
    options.onCompositionAsync = (event) => dispatchCompositionAsync(event, existing, bridge);
  }
  if (existing?.onFocusAsync !== undefined) {
    options.onFocusAsync = async (event: SytuiInputFocusEvent) => {
      if (!event.focused)
        cancelInputCompositions(bridge.getInputBindings(), bridge.cancelComposition);
      await existing.onFocusAsync?.(event);
    };
  }
  if (existing?.onSignalAsync !== undefined) {
    options.onSignalAsync = async (event: SytuiInputSignalEvent) => {
      if (event.signal === "suspend")
        cancelInputCompositions(bridge.getInputBindings(), bridge.cancelComposition);
      await existing.onSignalAsync?.(event);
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
): Promise<boolean | void> {
  const binding = bridge.getFocusedBinding();
  const compositionResult =
    existing.onCompositionAsync === undefined
      ? existing.onComposition?.(event)
      : await existing.onCompositionAsync(event);
  const textResult =
    existing.onTextAsync === undefined
      ? existing.onText?.(event)
      : await existing.onTextAsync(event);
  return (
    compositionResult === true ||
    textResult === true ||
    (binding !== undefined && bridge.dispatchComposition(binding, event))
  );
}
