import type { InputInteractionReceipt } from "@sytui/host-node";
import type { SemanticEvent } from "@sytui/spec";

import type { ComponentTestOutput } from "./component-renderer-types.ts";
import { modifierToCoreModifier, mouseGesture } from "./component-renderer-actions.ts";
import { semanticFor } from "./component-renderer-helpers.ts";

const MAX_SEMANTIC_TRACE = 4_096;

/** Owns the bounded event projection kept alongside a component test render. */
export class ComponentTestSemanticTrace {
  readonly #events: SemanticEvent[] = [];
  #sequence = 0n;

  snapshot(): readonly SemanticEvent[] {
    return this.#events;
  }

  recordReceipt(receipt: InputInteractionReceipt): void {
    const event = receipt.event;
    if (event.type === "key") {
      this.#append({
        kind: "keyboard",
        key: event.key,
        modifiers: event.modifiers.map((modifier) => modifierToCoreModifier(modifier)),
        sequence: this.#nextSequence(),
        targetId: (receipt.targetId ?? 0n).toString(10),
      });
    } else if (event.type === "mouse") {
      this.#append({
        column: event.column,
        gesture: mouseGesture(event),
        kind: "pointer",
        row: event.row,
        sequence: this.#nextSequence(),
        targetId: (receipt.targetId ?? 0n).toString(10),
      });
    }
    if (receipt.command !== null) {
      this.#append({
        actionId: (receipt.command.actionId ?? 0n).toString(10),
        commandId: receipt.command.commandId,
        inputRoute: receipt.command.inputRoute,
        kind: "action",
        outcome: "completed",
        sequence: this.#nextSequence(),
        targetId: (receipt.command.targetId ?? receipt.targetId ?? 0n).toString(10),
      });
    }
  }

  applyToOutput(output: ComponentTestOutput, focusedNodeId: bigint | null): ComponentTestOutput {
    const semantic = semanticFor(output.scene, this.#events, focusedNodeId);
    return Object.freeze({
      ...output,
      semantic,
      semanticSnapshot: semantic,
    });
  }

  #append(event: SemanticEvent): void {
    if (this.#events.length >= MAX_SEMANTIC_TRACE) this.#events.shift();
    this.#events.push(Object.freeze(event));
  }

  #nextSequence(): string {
    this.#sequence += 1n;
    return this.#sequence.toString(10);
  }
}
