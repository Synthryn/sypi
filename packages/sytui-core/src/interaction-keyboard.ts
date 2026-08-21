import { keySignature, normalizeKeyStroke, type CommandRegistry } from "./interaction-commands.ts";
import {
  errorRecord,
  failure,
  MAX_COMPOSITE_KEYS,
  success,
  validIdentifier,
  type CommandContext,
  type CommandInvocation,
  type InteractionResult,
  type KeyStroke,
  type NodeId,
} from "./interaction-shared.ts";
import type {
  EventDispatchResult,
  EventDispatcher,
  InteractionInput,
} from "./interaction-events.ts";

export interface KeyboardOutcome {
  readonly targetId: NodeId | null;
  readonly command: CommandInvocation | null;
  readonly event: EventDispatchResult | null;
  readonly handled: boolean;
}

/** Routes a normalized key sequence through the shared command and event paths. */
export class KeyboardRouter {
  readonly #commands: CommandRegistry;
  readonly #dispatcher: EventDispatcher;

  constructor(commands: CommandRegistry, dispatcher: EventDispatcher) {
    this.#commands = commands;
    this.#dispatcher = dispatcher;
  }

  dispatch(
    input: Extract<InteractionInput, { readonly kind: "keyboard" }>,
    context: CommandContext,
  ): InteractionResult<KeyboardOutcome> {
    const focusedNodeId = context.focusedNodeId;
    if (focusedNodeId !== null) {
      const focused = this.#dispatcher.getTarget(focusedNodeId);
      if (focused === undefined || !focused.visible || !focused.focusable || focused.disabled) {
        return success(
          Object.freeze({
            targetId: focusedNodeId,
            command: null,
            event: null,
            handled: false,
          }),
        );
      }
    }
    const normalized: KeyStroke[] = [];
    for (const stroke of input.sequence) {
      const result = normalizeKeyStroke(stroke);
      if (!result.ok) return result;
      normalized.push(result.value);
    }
    const command = this.#commands.dispatch(
      { kind: "keyboard", sequence: normalized, targetId: context.focusedNodeId },
      { ...context, inputRoute: "keyboard" },
    );
    if (!command.ok) {
      if (command.error.code === "interaction-command-missing") {
        return success(
          Object.freeze({
            targetId: context.focusedNodeId,
            command: null,
            event: null,
            handled: false,
          }),
        );
      }
      return command;
    }
    const targetId = command.value.targetId;
    if (targetId === null) {
      return success(
        Object.freeze({ targetId: null, command: command.value, event: null, handled: true }),
      );
    }
    const event = this.#dispatcher.dispatch(targetId, {
      kind: "keyboard",
      sequence: normalized,
    });
    if (!event.ok) return event;
    return success(
      Object.freeze({
        targetId,
        command: command.value,
        event: event.value,
        handled: true,
      }),
    );
  }
}

export interface CompositeKeyContract {
  readonly id: string;
  readonly sequence: readonly KeyStroke[];
  readonly commandId: string;
}

export type CompositeKeyResolution =
  | Readonly<{ readonly status: "none" }>
  | Readonly<{ readonly status: "prefix"; readonly contractId: string }>
  | Readonly<{ readonly status: "match"; readonly contractId: string; readonly commandId: string }>;

export class CompositeKeyRouter {
  readonly #contracts = new Map<
    string,
    Readonly<{ readonly contract: CompositeKeyContract; readonly signature: string }>
  >();
  readonly #maxContracts: number;

  constructor(options: Readonly<{ readonly maxContracts?: number }> = {}) {
    this.#maxContracts = Math.min(
      MAX_COMPOSITE_KEYS,
      Math.max(1, Math.floor(options.maxContracts ?? MAX_COMPOSITE_KEYS)),
    );
  }

  register(contract: CompositeKeyContract): InteractionResult<boolean> {
    if (!validIdentifier(contract.id) || contract.commandId.length === 0) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.composite.register",
          ["valid composite and command identifiers"],
          [contract.id, contract.commandId],
          "use bounded stable identifiers",
        ),
      );
    }
    if (this.#contracts.has(contract.id) || this.#contracts.size >= this.#maxContracts) {
      return failure(
        errorRecord(
          this.#contracts.has(contract.id)
            ? "interaction-command-invalid"
            : "interaction-limit-exceeded",
          "interaction.composite.register",
          [
            this.#contracts.has(contract.id)
              ? "an unused contract ID"
              : `at most ${this.#maxContracts} contracts`,
          ],
          [contract.id],
          "remove an existing contract or use a bounded registry",
        ),
      );
    }
    const signature = keySignature(contract.sequence);
    if (!signature.ok) return signature;
    for (const existing of this.#contracts.values()) {
      if (existing.signature === signature.value) {
        return failure(
          errorRecord(
            "interaction-command-conflict",
            "interaction.composite.register",
            ["unique composite key sequences"],
            [signature.value],
            "choose a distinct key sequence",
          ),
        );
      }
    }
    this.#contracts.set(
      contract.id,
      Object.freeze({
        contract: Object.freeze({ ...contract, sequence: Object.freeze([...contract.sequence]) }),
        signature: signature.value,
      }),
    );
    return success(true);
  }

  resolve(sequence: readonly KeyStroke[]): CompositeKeyResolution {
    const signature = keySignature(sequence);
    if (!signature.ok) return Object.freeze({ status: "none" });
    const exact = [...this.#contracts.values()].find(
      (entry) => entry.signature === signature.value,
    );
    if (exact !== undefined) {
      return Object.freeze({
        status: "match",
        contractId: exact.contract.id,
        commandId: exact.contract.commandId,
      });
    }
    const prefix = [...this.#contracts.values()].find((entry) =>
      entry.signature.startsWith(`${signature.value}>`),
    );
    return prefix === undefined
      ? Object.freeze({ status: "none" })
      : Object.freeze({ status: "prefix", contractId: prefix.contract.id });
  }

  clear(): void {
    this.#contracts.clear();
  }
}
