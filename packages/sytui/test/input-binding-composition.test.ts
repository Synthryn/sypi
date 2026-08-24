import { describe, expect, it } from "vitest";
import { TextInputController } from "@sytui/controllers";

import {
  dispatchInputController,
  type SytuiInputBinding,
  type SytuiTextInputController,
} from "../src/input-binding.ts";
import {
  installInputCompositionInteractionOptions,
  textControllerInput,
} from "../src/input-binding-composition.ts";
import type {
  SytuiInputFocusEvent,
  SytuiInputSignalEvent,
  SytuiInputTextEvent,
} from "../src/public-types.ts";

function publicController(controller: TextInputController): SytuiTextInputController {
  return {
    get snapshot(): TextInputController["snapshot"] {
      return controller.snapshot;
    },
    dispatch: (input) => controller.dispatch(input),
  };
}

function binding(nodeId: bigint, controller: TextInputController): SytuiInputBinding {
  return { nodeId, controller: publicController(controller) };
}

function compositionEvent(
  composition: SytuiInputTextEvent["composition"],
  routeGeneration: string,
): SytuiInputTextEvent {
  return {
    type: "text",
    text: composition === "cancel" ? "" : "かな",
    composition,
    routeGeneration,
  };
}

describe("public composition binding ownership", () => {
  it("rejects a stale update or end after controller focus transfer", () => {
    const first = new TextInputController();
    const second = new TextInputController();
    const firstBinding = binding(1n, first);
    const secondBinding = binding(2n, second);
    const bindings = [firstBinding, secondBinding] as const;
    let focused = firstBinding;
    const options: {
      onComposition?: (event: SytuiInputTextEvent) => boolean | void;
    } = {};
    installInputCompositionInteractionOptions(options, undefined, {
      getFocusedBinding: () => focused,
      getInputBindings: () => bindings,
      dispatchComposition: (current, event) =>
        dispatchInputController(current.controller, textControllerInput(event)),
      cancelComposition: (current) =>
        dispatchInputController(current.controller, { kind: "command", commandId: "input.blur" }),
    });

    expect(options.onComposition?.(compositionEvent("start", "1"))).toBe(true);
    expect(first.snapshot.composition).not.toBeNull();
    focused = secondBinding;
    expect(options.onComposition?.(compositionEvent("end", "1"))).toBe(false);
    expect(first.snapshot.composition).toBeNull();
    expect(second.snapshot.composition).toBeNull();
    expect(options.onComposition?.(compositionEvent("update", "1"))).toBe(false);

    expect(options.onComposition?.(compositionEvent("start", "1"))).toBe(true);
    expect(options.onComposition?.(compositionEvent("end", "1"))).toBe(true);
    expect(second.snapshot.composition).toBeNull();
  });

  it("cancels the owned controller on blur and suspend for sync callbacks", () => {
    const controller = new TextInputController();
    const current = binding(1n, controller);
    const options: {
      onComposition?: (event: SytuiInputTextEvent) => boolean | void;
      onFocus?: (event: SytuiInputFocusEvent) => void;
      onSignal?: (event: SytuiInputSignalEvent) => void;
    } = {};
    installInputCompositionInteractionOptions(options, undefined, {
      getFocusedBinding: () => current,
      getInputBindings: () => [current],
      dispatchComposition: (bindingValue, event) =>
        dispatchInputController(bindingValue.controller, textControllerInput(event)),
      cancelComposition: (bindingValue) =>
        dispatchInputController(bindingValue.controller, {
          kind: "command",
          commandId: "input.blur",
        }),
    });
    expect(options.onComposition?.(compositionEvent("start", "1"))).toBe(true);
    options.onFocus?.({ type: "focus", focused: false, routeGeneration: "1" });
    expect(controller.snapshot.composition).toBeNull();
    expect(options.onComposition?.(compositionEvent("end", "1"))).toBe(false);

    expect(options.onComposition?.(compositionEvent("start", "1"))).toBe(true);
    options.onSignal?.({ type: "signal", signal: "suspend", routeGeneration: "1" });
    expect(controller.snapshot.composition).toBeNull();
    expect(options.onComposition?.(compositionEvent("end", "1"))).toBe(false);
  });

  it("cancels the owned controller on blur and suspend for async callbacks", async () => {
    const controller = new TextInputController();
    const current = binding(1n, controller);
    const existing = {
      onCompositionAsync: async () => {
        await Promise.resolve();
      },
      onFocusAsync: async () => {
        await Promise.resolve();
      },
      onSignalAsync: async () => {
        await Promise.resolve();
      },
    };
    const options: {
      onCompositionAsync?: (event: SytuiInputTextEvent) => boolean | void | Promise<boolean | void>;
      onFocusAsync?: (event: SytuiInputFocusEvent) => void | Promise<void>;
      onSignalAsync?: (event: SytuiInputSignalEvent) => void | Promise<void>;
    } = {};
    installInputCompositionInteractionOptions(options, existing, {
      getFocusedBinding: () => current,
      getInputBindings: () => [current],
      dispatchComposition: (bindingValue, event) =>
        dispatchInputController(bindingValue.controller, textControllerInput(event)),
      cancelComposition: (bindingValue) =>
        dispatchInputController(bindingValue.controller, {
          kind: "command",
          commandId: "input.blur",
        }),
    });
    await expect(options.onCompositionAsync?.(compositionEvent("start", "1"))).resolves.toBe(true);
    await options.onFocusAsync?.({ type: "focus", focused: false, routeGeneration: "1" });
    expect(controller.snapshot.composition).toBeNull();
    await expect(options.onCompositionAsync?.(compositionEvent("end", "1"))).resolves.toBe(false);

    await expect(options.onCompositionAsync?.(compositionEvent("start", "1"))).resolves.toBe(true);
    await options.onSignalAsync?.({ type: "signal", signal: "suspend", routeGeneration: "1" });
    expect(controller.snapshot.composition).toBeNull();
    await expect(options.onCompositionAsync?.(compositionEvent("end", "1"))).resolves.toBe(false);
  });
});
