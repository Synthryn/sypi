import {
  validateFocusScopeReplacement,
  validateTargetReplacement,
} from "./interaction-reconciliation.ts";

type ActionId = bigint;
type NodeId = bigint;

export const MAX_INTERACTION_COMMANDS = 4_096;
export const MAX_INTERACTION_BINDINGS = 8_192;
export const MAX_INTERACTION_TARGETS = 65_536;
export const MAX_INTERACTION_DEPTH = 256;
export const MAX_FOCUS_SCOPES = 256;
export const MAX_ESCAPE_ENTRIES = 256;
export const MAX_COMPOSITE_KEYS = 512;
export const MAX_COMPOSITE_KEY_LENGTH = 8;

export type InteractionErrorCode =
  | "interaction-command-conflict"
  | "interaction-command-invalid"
  | "interaction-command-missing"
  | "interaction-event-failed"
  | "interaction-focus-invalid"
  | "interaction-hit-test-invalid"
  | "interaction-limit-exceeded"
  | "interaction-modal-invalid"
  | "interaction-pointer-invalid"
  | "interaction-target-invalid";

export interface InteractionError {
  readonly code: InteractionErrorCode;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly severity: "error";
  readonly redacted: true;
}

export type InteractionResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: InteractionError }>;

export type KeyModifier = "alt" | "control" | "meta" | "shift";

export interface KeyStroke {
  readonly key: string;
  readonly modifiers?: readonly KeyModifier[];
}

export interface KeyBinding {
  readonly keys?: readonly KeyStroke[];
  readonly sequence?: readonly KeyStroke[];
}

export type PointerGesture = "activate" | "context" | "drag" | "scroll";
export type PointerButton = "auxiliary" | "primary" | "secondary" | null;

export interface PointerBinding {
  readonly gesture: PointerGesture;
  readonly button?: PointerButton;
}

export type CommandSource =
  | "host-safety"
  | "modal-scope"
  | "explicit-user"
  | "focused-component"
  | "ancestor"
  | "application"
  | "library";

export interface CommandContext {
  readonly focusedNodeId: NodeId | null;
  readonly modalScopeId: string | null;
  readonly selectedNodeIds: readonly NodeId[];
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  readonly values?: Readonly<Record<string, boolean | number | string>>;
}

export type CommandArgumentValue = boolean | number | string | null;

export interface CommandArgumentField {
  readonly name: string;
  readonly kind: "boolean" | "number" | "string";
  readonly required: boolean;
  readonly enumValues?: readonly string[];
}

export interface CommandArgumentSchema {
  readonly fields: readonly CommandArgumentField[];
}

export interface CommandDefinition {
  readonly id: string;
  readonly actionId?: ActionId;
  readonly title: string;
  readonly source: CommandSource;
  readonly targetId?: NodeId | null;
  readonly contextDomain?: string;
  readonly contextPredicate?: (context: CommandContext) => boolean;
  readonly argumentSchema?: CommandArgumentSchema;
  readonly keyboardRoutes?: readonly KeyBinding[];
  readonly pointerRoutes?: readonly PointerBinding[];
  readonly disabled?: boolean;
}

export interface CommandRegistration {
  readonly commandId: string;
  readonly bindingCount: number;
}

export interface CommandConflictDiagnostic {
  readonly input: "keyboard" | "pointer";
  readonly signature: string;
  readonly winner: string;
  readonly loser: string;
  readonly winnerSource: CommandSource;
  readonly loserSource: CommandSource;
}

export interface CommandInvocation {
  readonly commandId: string;
  readonly actionId: string | null;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  readonly targetId: NodeId | null;
  readonly arguments: Readonly<Record<string, CommandArgumentValue>>;
}

export type CommandInput =
  | Readonly<{
      readonly kind: "keyboard";
      readonly sequence: readonly KeyStroke[];
      readonly targetId?: NodeId | null;
    }>
  | Readonly<{
      readonly kind: "pointer";
      readonly gesture: PointerGesture;
      readonly button?: PointerButton;
      readonly targetId?: NodeId | null;
    }>
  | Readonly<{
      readonly kind: "programmatic";
      readonly commandId: string;
      readonly targetId?: NodeId | null;
      readonly arguments?: Readonly<Record<string, CommandArgumentValue>>;
    }>;

interface StoredCommand {
  readonly definition: CommandDefinition;
  readonly keyboard: readonly string[];
  readonly pointer: readonly string[];
}

const SOURCE_RANK: Readonly<Record<CommandSource, number>> = Object.freeze({
  "host-safety": 700,
  "modal-scope": 600,
  "explicit-user": 500,
  "focused-component": 400,
  ancestor: 300,
  application: 200,
  library: 100,
});

const MODIFIER_ORDER: readonly KeyModifier[] = ["control", "alt", "shift", "meta"];
const KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  arrowup: "up",
  backspace: "backspace",
  cr: "enter",
  del: "delete",
  esc: "escape",
  escape: "escape",
  linefeed: "enter",
  pagedn: "pagedown",
  pageup: "pageup",
  return: "enter",
  space: "space",
  tab: "tab",
});

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function errorRecord(
  code: InteractionErrorCode,
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): InteractionError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    severity: "error" as const,
    redacted: true as const,
  });
}

function describeUnknown(value: unknown): string {
  if (value instanceof Error) return "handler threw an Error";
  if (typeof value === "string") return "handler threw a string";
  return "handler threw an unknown value";
}

function validIdentifier(value: string): boolean {
  return /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(value);
}

function commandsOverlap(left: CommandDefinition, right: CommandDefinition): boolean {
  const leftTarget = left.targetId;
  const rightTarget = right.targetId;
  const targetOverlap =
    leftTarget === undefined ||
    rightTarget === undefined ||
    leftTarget === null ||
    rightTarget === null ||
    leftTarget === rightTarget;
  if (!targetOverlap) return false;
  return (
    left.contextDomain === undefined ||
    right.contextDomain === undefined ||
    left.contextDomain === right.contextDomain
  );
}

function decimalId(value: bigint): string {
  return value.toString(10);
}

function normalizeModifiers(modifiers: readonly KeyModifier[] | undefined): readonly KeyModifier[] {
  const source = new Set<KeyModifier>(modifiers ?? []);
  return Object.freeze(MODIFIER_ORDER.filter((modifier) => source.has(modifier)));
}

export function normalizeKeyStroke(input: KeyStroke): InteractionResult<KeyStroke> {
  if (input.key.length === 0 || input.key.length > 64) {
    return failure(
      errorRecord(
        "interaction-command-invalid",
        "interaction.key",
        ["a key name between 1 and 64 characters"],
        [input.key],
        "use a normalized terminal key name",
      ),
    );
  }
  const modifiers = input.modifiers ?? [];
  if (modifiers.length > 4 || new Set<KeyModifier>(modifiers).size !== modifiers.length) {
    return failure(
      errorRecord(
        "interaction-command-invalid",
        "interaction.key",
        ["at most four unique key modifiers"],
        [JSON.stringify(modifiers)],
        "remove duplicate or unsupported modifiers",
      ),
    );
  }
  const key = input.key.length === 1 ? input.key.toLowerCase() : input.key;
  const normalizedName = key.toLowerCase();
  const canonical = KEY_ALIASES[normalizedName] ?? normalizedName;
  return success(Object.freeze({ key: canonical, modifiers: normalizeModifiers(modifiers) }));
}

function keySignature(keys: readonly KeyStroke[]): InteractionResult<string> {
  if (keys.length === 0 || keys.length > MAX_COMPOSITE_KEY_LENGTH) {
    return failure(
      errorRecord(
        "interaction-command-invalid",
        "interaction.key-sequence",
        [`between 1 and ${MAX_COMPOSITE_KEY_LENGTH} key strokes`],
        [String(keys.length)],
        "register a bounded composite key sequence",
      ),
    );
  }
  const normalized: string[] = [];
  for (const key of keys) {
    const checked = normalizeKeyStroke(key);
    if (!checked.ok) return checked;
    const modifiers = checked.value.modifiers ?? [];
    normalized.push(`${modifiers.join("+")}${modifiers.length > 0 ? "+" : ""}${checked.value.key}`);
  }
  return success(normalized.join(">"));
}

function bindingKeys(binding: KeyBinding): readonly KeyStroke[] {
  return binding.sequence ?? binding.keys ?? [];
}

function pointerSignature(binding: PointerBinding): string {
  return `${binding.gesture}:${binding.button ?? "all"}`;
}

function sourceRank(source: CommandSource): number {
  return SOURCE_RANK[source];
}

function actionIdValue(actionId: ActionId | undefined): string | null {
  return actionId === undefined ? null : decimalId(actionId);
}

function validateArguments(
  schema: CommandArgumentSchema | undefined,
  values: Readonly<Record<string, CommandArgumentValue>> | undefined,
): InteractionResult<Readonly<Record<string, CommandArgumentValue>>> {
  const input = values ?? {};
  if (schema === undefined) return success(Object.freeze({ ...input }));
  const fields = new Map<string, CommandArgumentField>(
    schema.fields.map((field) => [field.name, field]),
  );
  if (fields.size !== schema.fields.length || schema.fields.length > 128) {
    return failure(
      errorRecord(
        "interaction-command-invalid",
        "interaction.command.arguments",
        ["unique argument fields within the 128-field limit"],
        [String(schema.fields.length)],
        "define each command argument once",
      ),
    );
  }
  for (const [name, value] of Object.entries(input)) {
    const field = fields.get(name);
    if (field === undefined) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.command.arguments",
          ["only declared argument names"],
          [name],
          "remove the undeclared argument",
        ),
      );
    }
    const valid =
      (field.kind === "string" && typeof value === "string") ||
      (field.kind === "number" && typeof value === "number" && Number.isFinite(value)) ||
      (field.kind === "boolean" && typeof value === "boolean");
    if (!valid || (field.enumValues !== undefined && !field.enumValues.includes(String(value)))) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.command.arguments",
          [`${field.name} must be a ${field.kind} accepted by its schema`],
          [String(value)],
          "send arguments matching the registered command schema",
        ),
      );
    }
  }
  for (const field of schema.fields) {
    if (field.required && !(field.name in input)) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.command.arguments",
          [`required argument ${field.name}`],
          ["missing"],
          "provide every required command argument",
        ),
      );
    }
  }
  return success(Object.freeze({ ...input }));
}

export class CommandRegistry {
  readonly #commands = new Map<string, StoredCommand>();
  readonly #conflicts: CommandConflictDiagnostic[] = [];
  readonly #maxCommands: number;
  readonly #maxBindings: number;

  constructor(
    options: Readonly<{ readonly maxCommands?: number; readonly maxBindings?: number }> = {},
  ) {
    this.#maxCommands = Math.min(
      MAX_INTERACTION_COMMANDS,
      Math.max(1, Math.floor(options.maxCommands ?? MAX_INTERACTION_COMMANDS)),
    );
    this.#maxBindings = Math.min(
      MAX_INTERACTION_BINDINGS,
      Math.max(1, Math.floor(options.maxBindings ?? MAX_INTERACTION_BINDINGS)),
    );
  }

  get size(): number {
    return this.#commands.size;
  }

  register(definition: CommandDefinition): InteractionResult<CommandRegistration> {
    if (
      !validIdentifier(definition.id) ||
      definition.title.length === 0 ||
      definition.title.length > 256 ||
      (definition.contextDomain !== undefined && !validIdentifier(definition.contextDomain))
    ) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.command.register",
          ["a valid command identifier, title, and context domain"],
          [definition.id, definition.contextDomain ?? "none"],
          "use bounded identifiers and a non-empty title",
        ),
      );
    }
    if (this.#commands.has(definition.id)) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.command.register",
          ["an unused command identifier"],
          [definition.id],
          "remove the existing command or choose a new stable ID",
        ),
      );
    }
    if (this.#commands.size >= this.#maxCommands) {
      return failure(
        errorRecord(
          "interaction-limit-exceeded",
          "interaction.command.register",
          [`at most ${this.#maxCommands} commands`],
          [String(this.#commands.size + 1)],
          "remove an unused command before registering another",
        ),
      );
    }
    const keyboard: string[] = [];
    for (const binding of definition.keyboardRoutes ?? []) {
      const signature = keySignature(bindingKeys(binding));
      if (!signature.ok) return signature;
      keyboard.push(signature.value);
    }
    const pointer = (definition.pointerRoutes ?? []).map(pointerSignature);
    const bindingCount = keyboard.length + pointer.length;
    if (this.totalBindingCount() + bindingCount > this.#maxBindings) {
      return failure(
        errorRecord(
          "interaction-limit-exceeded",
          "interaction.command.register",
          [`at most ${this.#maxBindings} bindings`],
          [String(this.totalBindingCount() + bindingCount)],
          "remove unused bindings before registering another command",
        ),
      );
    }
    const stored = Object.freeze({
      definition: Object.freeze({
        ...definition,
        ...(definition.keyboardRoutes === undefined
          ? {}
          : {
              keyboardRoutes: Object.freeze(
                definition.keyboardRoutes.map((binding) => Object.freeze({ ...binding })),
              ),
            }),
        ...(definition.pointerRoutes === undefined
          ? {}
          : {
              pointerRoutes: Object.freeze(
                definition.pointerRoutes.map((binding) => Object.freeze({ ...binding })),
              ),
            }),
      }),
      keyboard: Object.freeze(keyboard),
      pointer: Object.freeze(pointer),
    });
    const pendingConflicts: CommandConflictDiagnostic[] = [];
    for (const existing of this.#commands.values()) {
      const sameKeyboard = keyboard.filter((signature) => existing.keyboard.includes(signature));
      for (const signature of sameKeyboard) {
        if (
          commandsOverlap(existing.definition, definition) &&
          sourceRank(existing.definition.source) === sourceRank(definition.source)
        ) {
          return failure(
            errorRecord(
              "interaction-command-conflict",
              "interaction.command.register",
              ["one command per equal-precedence keyboard binding"],
              [signature],
              "move one command to a different precedence source or key",
            ),
          );
        }
        if (commandsOverlap(existing.definition, definition)) {
          pendingConflicts.push(
            this.conflict("keyboard", signature, existing.definition, definition),
          );
        }
      }
      const samePointer = pointer.filter((signature) => existing.pointer.includes(signature));
      for (const signature of samePointer) {
        if (
          commandsOverlap(existing.definition, definition) &&
          sourceRank(existing.definition.source) === sourceRank(definition.source)
        ) {
          return failure(
            errorRecord(
              "interaction-command-conflict",
              "interaction.command.register",
              ["one command per equal-precedence pointer binding"],
              [signature],
              "move one command to a different precedence source or gesture",
            ),
          );
        }
        if (commandsOverlap(existing.definition, definition)) {
          pendingConflicts.push(
            this.conflict("pointer", signature, existing.definition, definition),
          );
        }
      }
    }
    this.#conflicts.push(...pendingConflicts);
    this.#commands.set(definition.id, stored);
    return success(Object.freeze({ commandId: definition.id, bindingCount }));
  }

  unregister(commandId: string): InteractionResult<boolean> {
    if (!this.#commands.delete(commandId)) {
      return failure(
        errorRecord(
          "interaction-command-missing",
          "interaction.command.unregister",
          ["an existing command identifier"],
          [commandId],
          "inspect the registry before removing a command",
        ),
      );
    }
    this.#rebuildConflicts();
    return success(true);
  }

  /**
   * Validate and atomically replace the command routes for a rendered scene.
   * The candidate registry is built off to the side, so a malformed route or
   * conflict leaves the currently dispatchable registry untouched.
   */
  replace(definitions: readonly CommandDefinition[]): InteractionResult<boolean> {
    const candidate = new CommandRegistry({
      maxBindings: this.#maxBindings,
      maxCommands: this.#maxCommands,
    });
    for (const definition of definitions) {
      const registered = candidate.register(definition);
      if (!registered.ok) return registered;
    }
    this.#commands.clear();
    for (const [key, command] of candidate.#commands) this.#commands.set(key, command);
    this.#conflicts.length = 0;
    this.#conflicts.push(...candidate.#conflicts);
    return success(true);
  }

  get(commandId: string): CommandDefinition | undefined {
    return this.#commands.get(commandId)?.definition;
  }

  list(): readonly CommandDefinition[] {
    const definitions: CommandDefinition[] = [];
    for (const stored of this.#commands.values()) {
      let index = definitions.length;
      for (let candidate = 0; candidate < definitions.length; candidate += 1) {
        const current = definitions[candidate];
        if (current !== undefined && stored.definition.id.localeCompare(current.id) < 0) {
          index = candidate;
          break;
        }
      }
      definitions.splice(index, 0, stored.definition);
    }
    return Object.freeze(definitions);
  }

  diagnostics(): readonly CommandConflictDiagnostic[] {
    return Object.freeze(this.#conflicts.map((diagnostic) => Object.freeze({ ...diagnostic })));
  }

  dispatch(input: CommandInput, context: CommandContext): InteractionResult<CommandInvocation> {
    const candidates: StoredCommand[] = [];
    for (const stored of this.#commands.values()) {
      if (stored.definition.disabled === true) continue;
      if (!this.matchesInput(stored, input)) continue;
      if (stored.definition.targetId !== undefined && stored.definition.targetId !== input.targetId)
        continue;
      if (stored.definition.contextPredicate !== undefined) {
        try {
          if (!stored.definition.contextPredicate(context)) continue;
        } catch (cause: unknown) {
          return failure(
            errorRecord(
              "interaction-command-invalid",
              "interaction.command.context",
              ["a non-throwing context predicate"],
              [describeUnknown(cause)],
              "repair the command context predicate before dispatch",
            ),
          );
        }
      }
      candidates.push(stored);
    }
    if (candidates.length === 0) {
      return failure(
        errorRecord(
          "interaction-command-missing",
          "interaction.command.dispatch",
          ["one enabled command matching the input and context"],
          [input.kind],
          "register a command route or correct the active focus context",
        ),
      );
    }
    let selected: StoredCommand | undefined;
    for (const candidate of candidates) {
      if (selected === undefined) {
        selected = candidate;
        continue;
      }
      const rank = sourceRank(candidate.definition.source) - sourceRank(selected.definition.source);
      if (
        rank > 0 ||
        (rank === 0 && candidate.definition.id.localeCompare(selected.definition.id) < 0)
      ) {
        selected = candidate;
      }
    }
    if (selected === undefined) {
      return failure(
        errorRecord(
          "interaction-command-missing",
          "interaction.command.dispatch",
          ["a selected command"],
          ["none"],
          "retry after restoring the command registry",
        ),
      );
    }
    const argumentsResult = validateArguments(
      selected.definition.argumentSchema,
      input.kind === "programmatic" ? input.arguments : undefined,
    );
    if (!argumentsResult.ok) return argumentsResult;
    const inputRoute =
      input.kind === "keyboard"
        ? "keyboard"
        : input.kind === "pointer"
          ? "pointer"
          : "programmatic";
    return success(
      Object.freeze({
        commandId: selected.definition.id,
        actionId: actionIdValue(selected.definition.actionId),
        inputRoute,
        targetId: input.targetId ?? selected.definition.targetId ?? null,
        arguments: argumentsResult.value,
      }),
    );
  }

  private matchesInput(stored: StoredCommand, input: CommandInput): boolean {
    if (input.kind === "keyboard") {
      const signature = keySignature(input.sequence);
      return signature.ok && stored.keyboard.includes(signature.value);
    }
    if (input.kind === "pointer") return stored.pointer.includes(pointerSignature(input));
    return stored.definition.id === input.commandId;
  }

  private totalBindingCount(): number {
    let count = 0;
    for (const stored of this.#commands.values())
      count += stored.keyboard.length + stored.pointer.length;
    return count;
  }

  private conflict(
    input: "keyboard" | "pointer",
    signature: string,
    existing: CommandDefinition,
    incoming: CommandDefinition,
  ): CommandConflictDiagnostic {
    const incomingWins = sourceRank(incoming.source) > sourceRank(existing.source);
    return Object.freeze({
      input,
      signature,
      winner: incomingWins ? incoming.id : existing.id,
      loser: incomingWins ? existing.id : incoming.id,
      winnerSource: incomingWins ? incoming.source : existing.source,
      loserSource: incomingWins ? existing.source : incoming.source,
    });
  }

  #rebuildConflicts(): void {
    this.#conflicts.length = 0;
    const values = [...this.#commands.values()];
    for (let leftIndex = 0; leftIndex < values.length; leftIndex += 1) {
      const left = values[leftIndex];
      if (left === undefined) continue;
      for (let rightIndex = leftIndex + 1; rightIndex < values.length; rightIndex += 1) {
        const right = values[rightIndex];
        if (right === undefined) continue;
        for (const signature of left.keyboard) {
          if (
            right.keyboard.includes(signature) &&
            commandsOverlap(left.definition, right.definition)
          ) {
            this.#conflicts.push(
              this.conflict("keyboard", signature, left.definition, right.definition),
            );
          }
        }
        for (const signature of left.pointer) {
          if (
            right.pointer.includes(signature) &&
            commandsOverlap(left.definition, right.definition)
          ) {
            this.#conflicts.push(
              this.conflict("pointer", signature, left.definition, right.definition),
            );
          }
        }
      }
    }
  }
}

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

export type InteractionEventKind = "keyboard" | "pointer" | "programmatic" | "wheel";
export type InteractionEventPhase = "capture" | "target" | "bubble";

export interface InteractionTarget {
  readonly nodeId: NodeId;
  readonly parentId: NodeId | null;
  readonly layer: VisualLayer;
  readonly visible: boolean;
  readonly pointerEvents: "auto" | "none";
  readonly focusable: boolean;
  readonly disabled: boolean;
}

export type InteractionInput =
  | Readonly<{ readonly kind: "keyboard"; readonly sequence: readonly KeyStroke[] }>
  | Readonly<{
      readonly kind: "pointer";
      readonly pointerId: number;
      readonly phase: "cancel" | "move" | "press" | "release";
      readonly column: number;
      readonly row: number;
      readonly gesture: PointerGesture;
      readonly button: PointerButton;
    }>
  | Readonly<{
      readonly kind: "wheel";
      readonly pointerId: number;
      readonly column: number;
      readonly row: number;
      readonly deltaColumn: number;
      readonly deltaRow: number;
    }>
  | Readonly<{ readonly kind: "programmatic"; readonly commandId: string }>;

export interface SyntheticEventSnapshot {
  readonly kind: InteractionEventKind;
  readonly targetId: NodeId;
  readonly currentTargetId: NodeId;
  readonly phase: InteractionEventPhase;
  readonly defaultPrevented: boolean;
  readonly propagationStopped: boolean;
  readonly immediatePropagationStopped: boolean;
}

export class SyntheticInteractionEvent {
  readonly kind: InteractionEventKind;
  readonly targetId: NodeId;
  readonly input: InteractionInput;
  #currentTargetId: NodeId;
  #phase: InteractionEventPhase = "capture";
  #defaultPrevented = false;
  #propagationStopped = false;
  #immediatePropagationStopped = false;

  constructor(kind: InteractionEventKind, targetId: NodeId, input: InteractionInput) {
    this.kind = kind;
    this.targetId = targetId;
    this.input = input;
    this.#currentTargetId = targetId;
  }

  get currentTargetId(): NodeId {
    return this.#currentTargetId;
  }

  get phase(): InteractionEventPhase {
    return this.#phase;
  }

  get defaultPrevented(): boolean {
    return this.#defaultPrevented;
  }

  get propagationStopped(): boolean {
    return this.#propagationStopped;
  }

  get immediatePropagationStopped(): boolean {
    return this.#immediatePropagationStopped;
  }

  preventDefault(): void {
    this.#defaultPrevented = true;
  }

  stopPropagation(): void {
    this.#propagationStopped = true;
  }

  stopImmediatePropagation(): void {
    this.#immediatePropagationStopped = true;
    this.#propagationStopped = true;
  }

  snapshot(): SyntheticEventSnapshot {
    return Object.freeze({
      kind: this.kind,
      targetId: this.targetId,
      currentTargetId: this.currentTargetId,
      phase: this.phase,
      defaultPrevented: this.defaultPrevented,
      propagationStopped: this.propagationStopped,
      immediatePropagationStopped: this.immediatePropagationStopped,
    });
  }

  setCurrentTarget(nodeId: NodeId, phase: InteractionEventPhase): void {
    this.#currentTargetId = nodeId;
    this.#phase = phase;
    this.#immediatePropagationStopped = false;
  }
}

export type InteractionListener = (event: SyntheticInteractionEvent) => void;

interface ListenerBucket {
  readonly capture: InteractionListener[];
  readonly target: InteractionListener[];
  readonly bubble: InteractionListener[];
}

export interface EventDispatchResult {
  readonly event: SyntheticEventSnapshot;
  readonly path: readonly NodeId[];
}

export class EventDispatcher {
  readonly #targets = new Map<string, InteractionTarget>();
  readonly #listeners = new Map<string, ListenerBucket>();
  readonly #maxTargets: number;
  #listenerFailure: InteractionError | null = null;

  constructor(options: Readonly<{ readonly maxTargets?: number }> = {}) {
    this.#maxTargets = Math.min(
      MAX_INTERACTION_TARGETS,
      Math.max(1, Math.floor(options.maxTargets ?? MAX_INTERACTION_TARGETS)),
    );
  }

  registerTarget(target: InteractionTarget): InteractionResult<boolean> {
    const key = decimalId(target.nodeId);
    if (target.nodeId < 0n || this.#targets.has(key)) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.target.register",
          ["a unique non-negative node ID"],
          [key],
          "register each semantic target once",
        ),
      );
    }
    if (this.#targets.size >= this.#maxTargets) {
      return failure(
        errorRecord(
          "interaction-limit-exceeded",
          "interaction.target.register",
          [`at most ${this.#maxTargets} targets`],
          [String(this.#targets.size + 1)],
          "remove an inactive target before registering another",
        ),
      );
    }
    this.#targets.set(key, Object.freeze({ ...target }));
    return success(true);
  }

  unregisterTarget(nodeId: NodeId): InteractionResult<boolean> {
    const deleted = this.#targets.delete(decimalId(nodeId));
    if (!deleted) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.target.unregister",
          ["an existing target"],
          [decimalId(nodeId)],
          "inspect registered targets before removing one",
        ),
      );
    }
    this.#listeners.delete(decimalId(nodeId));
    return success(true);
  }

  /**
   * Validate and atomically replace the target parent graph. Listener buckets
   * for stable node IDs survive the replacement; removed targets lose theirs.
   */
  replaceTargets(targets: readonly InteractionTarget[]): InteractionResult<boolean> {
    const checked = validateTargetReplacement(targets, this.#maxTargets);
    if (!checked.ok) return checked;
    const retainedListeners = new Map<string, ListenerBucket>();
    for (const target of checked.value) {
      const key = decimalId(target.nodeId);
      const bucket = this.#listeners.get(key);
      if (bucket !== undefined) retainedListeners.set(key, bucket);
    }
    this.#targets.clear();
    for (const target of checked.value) this.#targets.set(decimalId(target.nodeId), target);
    this.#listeners.clear();
    for (const [key, bucket] of retainedListeners) this.#listeners.set(key, bucket);
    this.#listenerFailure = null;
    return success(true);
  }

  addListener(
    nodeId: NodeId,
    phase: InteractionEventPhase,
    listener: InteractionListener,
  ): InteractionResult<() => void> {
    if (!this.#targets.has(decimalId(nodeId))) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.listener.add",
          ["a registered target"],
          [decimalId(nodeId)],
          "register the target before adding listeners",
        ),
      );
    }
    const key = decimalId(nodeId);
    const bucket = this.#listeners.get(key) ?? { capture: [], target: [], bubble: [] };
    bucket[phase].push(listener);
    this.#listeners.set(key, bucket);
    return success((): void => {
      const index = bucket[phase].indexOf(listener);
      if (index >= 0) bucket[phase].splice(index, 1);
    });
  }

  dispatch(targetId: NodeId, input: InteractionInput): InteractionResult<EventDispatchResult> {
    this.#listenerFailure = null;
    const targetKey = decimalId(targetId);
    if (!this.#targets.has(targetKey)) {
      return failure(
        errorRecord(
          "interaction-target-invalid",
          "interaction.event.dispatch",
          ["a registered event target"],
          [targetKey],
          "hit-test or focus a visible registered target",
        ),
      );
    }
    const path: NodeId[] = [];
    const seen = new Set<string>();
    let current: NodeId | null = targetId;
    while (current !== null) {
      const key = decimalId(current);
      if (seen.has(key) || path.length >= MAX_INTERACTION_DEPTH) {
        return failure(
          errorRecord(
            "interaction-limit-exceeded",
            "interaction.event.dispatch",
            [`an acyclic target path of at most ${MAX_INTERACTION_DEPTH} nodes`],
            [key],
            "repair the semantic parent chain before dispatch",
          ),
        );
      }
      const target = this.#targets.get(key);
      if (target === undefined) {
        return failure(
          errorRecord(
            "interaction-target-invalid",
            "interaction.event.dispatch",
            ["every parent in the target path to be registered"],
            [key],
            "admit the complete target ancestry before dispatch",
          ),
        );
      }
      seen.add(key);
      path.push(current);
      current = target.parentId;
    }
    const event = new SyntheticInteractionEvent(input.kind, targetId, input);
    const capturePath: NodeId[] = [];
    for (let index = path.length - 1; index >= 0; index -= 1) {
      const nodeId = path[index];
      if (nodeId !== undefined) capturePath.push(nodeId);
    }
    for (const nodeId of capturePath) {
      if (nodeId === targetId) break;
      if (!this.invoke(nodeId, "capture", event)) break;
      if (event.propagationStopped) break;
    }
    if (!event.propagationStopped) this.invoke(targetId, "target", event);
    if (!event.propagationStopped) {
      for (const nodeId of path.slice(1)) {
        if (!this.invoke(nodeId, "bubble", event)) break;
        if (event.propagationStopped) break;
      }
    }
    if (this.#listenerFailure !== null) return failure(this.#listenerFailure);
    return success(Object.freeze({ event: event.snapshot(), path: Object.freeze(path) }));
  }

  getTarget(nodeId: NodeId): InteractionTarget | undefined {
    return this.#targets.get(decimalId(nodeId));
  }

  private invoke(
    nodeId: NodeId,
    phase: InteractionEventPhase,
    event: SyntheticInteractionEvent,
  ): boolean {
    const bucket = this.#listeners.get(decimalId(nodeId));
    if (bucket === undefined) return true;
    event.setCurrentTarget(nodeId, phase);
    for (const listener of bucket[phase]) {
      try {
        listener(event);
      } catch (cause: unknown) {
        this.#listenerFailure = errorRecord(
          "interaction-event-failed",
          "interaction.event.listener",
          ["a listener that completes without throwing"],
          [describeUnknown(cause)],
          "repair the listener before dispatching this event again",
        );
        event.stopImmediatePropagation();
        return false;
      }
      if (event.immediatePropagationStopped) return false;
    }
    return true;
  }
}

export type FocusDirection = "down" | "left" | "next" | "previous" | "right" | "up";

export interface FocusScopeDefinition {
  readonly id: string;
  readonly nodeIds: readonly NodeId[];
  readonly modal?: boolean;
  readonly parentId?: string | null;
  readonly invokerId?: NodeId | null;
  readonly directional?: Readonly<Record<string, NodeId>>;
}

export type EscapeEntryKind =
  | "back"
  | "cancellable-operation"
  | "drag"
  | "editing"
  | "modal"
  | "transient";

export interface EscapeEntry {
  readonly id: string;
  readonly kind: EscapeEntryKind;
  readonly scopeId?: string;
}

export interface FocusState {
  readonly focusedNodeId: NodeId | null;
  readonly selectedNodeIds: readonly NodeId[];
  readonly activeScopeId: string;
  readonly modalScopeIds: readonly string[];
  readonly escapeIds: readonly string[];
}

export interface EscapeOutcome {
  readonly handled: boolean;
  readonly action: EscapeEntry | null;
}

const ESCAPE_RANK: Readonly<Record<EscapeEntryKind, number>> = Object.freeze({
  editing: 600,
  drag: 500,
  transient: 400,
  modal: 300,
  "cancellable-operation": 200,
  back: 100,
});

export class FocusManager {
  readonly #scopes = new Map<string, FocusScopeDefinition>();
  readonly #modalStack: string[] = [];
  readonly #escapeStack: EscapeEntry[] = [];
  readonly #selected = new Set<string>();
  readonly #maxScopes: number;
  readonly #maxEscapeEntries: number;
  readonly #rootScopeId: string;
  #focusedNodeId: NodeId | null = null;
  #activeScopeId: string;

  constructor(
    options: Readonly<{
      readonly maxScopes?: number;
      readonly maxEscapeEntries?: number;
      readonly rootScopeId?: string;
    }> = {},
  ) {
    this.#maxScopes = Math.min(
      MAX_FOCUS_SCOPES,
      Math.max(1, Math.floor(options.maxScopes ?? MAX_FOCUS_SCOPES)),
    );
    this.#maxEscapeEntries = Math.min(
      MAX_ESCAPE_ENTRIES,
      Math.max(1, Math.floor(options.maxEscapeEntries ?? MAX_ESCAPE_ENTRIES)),
    );
    this.#rootScopeId = options.rootScopeId ?? "root";
    this.#activeScopeId = this.#rootScopeId;
    this.#scopes.set(
      this.#activeScopeId,
      Object.freeze({ id: this.#activeScopeId, nodeIds: Object.freeze([]) }),
    );
  }

  get state(): FocusState {
    return Object.freeze({
      focusedNodeId: this.#focusedNodeId,
      selectedNodeIds: Object.freeze([...this.#selected].map((value) => BigInt(value))),
      activeScopeId: this.#activeScopeId,
      modalScopeIds: Object.freeze([...this.#modalStack]),
      escapeIds: Object.freeze(this.#escapeStack.map((entry) => entry.id)),
    });
  }

  /**
   * Validate and atomically replace the focus scopes emitted by a scene.
   * Stable scope IDs retain modal, selection, and focus state when their node
   * remains available; removed nodes fall back to the first node in the active
   * scope instead of leaving an invalid focus target behind.
   */
  replaceScopes(scopes: readonly FocusScopeDefinition[]): InteractionResult<boolean> {
    const currentRoot = this.#scopes.get(this.#rootScopeId);
    if (currentRoot === undefined) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.scope.replace",
          ["a registered root scope"],
          [this.#rootScopeId],
          "restore the configured root scope before replacing focus scopes",
        ),
      );
    }
    const checked = validateFocusScopeReplacement(
      scopes,
      this.#rootScopeId,
      currentRoot,
      MAX_INTERACTION_TARGETS,
      this.#maxScopes,
    );
    if (!checked.ok) return checked;

    const nextModalStack = this.#modalStack.filter((scopeId) => {
      const scope = checked.value.get(scopeId);
      return scope !== undefined && scope.modal === true;
    });
    const previousActiveScope = this.#scopes.get(this.#activeScopeId);
    const activeScopeId =
      nextModalStack.at(-1) ??
      (checked.value.has(this.#activeScopeId)
        ? this.#activeScopeId
        : (this.scopeForNodeIn(checked.value, this.#focusedNodeId)?.id ?? this.#rootScopeId));
    const activeScope = checked.value.get(activeScopeId) ?? checked.value.get(this.#rootScopeId);
    const previousInvoker = previousActiveScope?.invokerId ?? null;
    const focusedNodeId =
      activeScope !== undefined &&
      this.#focusedNodeId !== null &&
      activeScope.nodeIds.includes(this.#focusedNodeId)
        ? this.#focusedNodeId
        : activeScope !== undefined &&
            previousInvoker !== null &&
            activeScope.nodeIds.includes(previousInvoker)
          ? previousInvoker
          : (activeScope?.nodeIds[0] ?? null);
    const available = new Set<string>();
    for (const scope of checked.value.values()) {
      for (const nodeId of scope.nodeIds) available.add(decimalId(nodeId));
    }
    const nextSelected = [...this.#selected].filter((nodeId) => available.has(nodeId));
    const nextEscapeStack = this.#escapeStack.filter((entry) => {
      if (entry.scopeId !== undefined && !checked.value.has(entry.scopeId)) return false;
      return entry.kind !== "modal" || nextModalStack.includes(entry.scopeId ?? "");
    });

    this.#scopes.clear();
    for (const [scopeId, scope] of checked.value) this.#scopes.set(scopeId, scope);
    this.#modalStack.length = 0;
    this.#modalStack.push(...nextModalStack);
    this.#escapeStack.length = 0;
    this.#escapeStack.push(...nextEscapeStack);
    this.#selected.clear();
    for (const nodeId of nextSelected) this.#selected.add(nodeId);
    this.#activeScopeId = activeScopeId;
    this.#focusedNodeId = focusedNodeId;
    return success(true);
  }

  registerScope(scope: FocusScopeDefinition): InteractionResult<boolean> {
    if (!validIdentifier(scope.id) || scope.nodeIds.length > MAX_INTERACTION_TARGETS) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.scope",
          ["a valid scope ID and bounded focusable node list"],
          [scope.id, String(scope.nodeIds.length)],
          "register a bounded semantic focus scope",
        ),
      );
    }
    if (this.#scopes.has(scope.id) || this.#scopes.size >= this.#maxScopes) {
      return failure(
        errorRecord(
          this.#scopes.has(scope.id) ? "interaction-focus-invalid" : "interaction-limit-exceeded",
          "interaction.focus.scope",
          [this.#scopes.has(scope.id) ? "an unused scope ID" : `at most ${this.#maxScopes} scopes`],
          [scope.id],
          "remove an inactive scope or use a bounded scope registry",
        ),
      );
    }
    const unique = new Set<string>(scope.nodeIds.map(decimalId));
    if (unique.size !== scope.nodeIds.length) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.scope",
          ["unique focusable node IDs"],
          [scope.id],
          "list each focusable node once in semantic source order",
        ),
      );
    }
    this.#scopes.set(
      scope.id,
      Object.freeze({
        ...scope,
        nodeIds: Object.freeze([...scope.nodeIds]),
        ...(scope.parentId === undefined ? {} : { parentId: scope.parentId }),
        ...(scope.invokerId === undefined ? {} : { invokerId: scope.invokerId }),
      }),
    );
    return success(true);
  }

  removeScope(scopeId: string): InteractionResult<boolean> {
    if (scopeId === this.#activeScopeId || this.#modalStack.includes(scopeId)) {
      return failure(
        errorRecord(
          "interaction-modal-invalid",
          "interaction.focus.scope.remove",
          ["an inactive scope"],
          [scopeId],
          "pop the active modal and restore focus before removing it",
        ),
      );
    }
    if (!this.#scopes.delete(scopeId)) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.scope.remove",
          ["an existing scope"],
          [scopeId],
          "inspect registered scopes before removing one",
        ),
      );
    }
    return success(true);
  }

  pushModal(scopeId: string, invokerId?: NodeId | null): InteractionResult<NodeId | null> {
    const scope = this.#scopes.get(scopeId);
    if (scope === undefined || scope.modal !== true || this.#modalStack.includes(scopeId)) {
      return failure(
        errorRecord(
          "interaction-modal-invalid",
          "interaction.focus.modal.push",
          ["a registered, modal, inactive scope"],
          [scopeId],
          "register a modal scope before pushing it",
        ),
      );
    }
    if (this.#escapeStack.length >= this.#maxEscapeEntries) {
      return failure(
        errorRecord(
          "interaction-limit-exceeded",
          "interaction.focus.modal.push",
          [`at most ${this.#maxEscapeEntries} Escape entries`],
          [String(this.#escapeStack.length + 1)],
          "dismiss an existing Escape action before opening another modal",
        ),
      );
    }
    this.#modalStack.push(scopeId);
    this.#activeScopeId = scopeId;
    const restore = invokerId ?? scope.invokerId ?? this.#focusedNodeId;
    const first = scope.nodeIds[0] ?? null;
    this.#focusedNodeId = first;
    this.#escapeStack.push(Object.freeze({ id: `modal:${scopeId}`, kind: "modal", scopeId }));
    return success(restore);
  }

  popModal(): InteractionResult<NodeId | null> {
    const scopeId = this.#modalStack.pop();
    if (scopeId === undefined) {
      return failure(
        errorRecord(
          "interaction-modal-invalid",
          "interaction.focus.modal.pop",
          ["an active modal scope"],
          ["none"],
          "ignore Escape or close only when a modal is active",
        ),
      );
    }
    const modalEntry = this.#escapeStack.findIndex((entry) => entry.id === `modal:${scopeId}`);
    if (modalEntry >= 0) this.#escapeStack.splice(modalEntry, 1);
    const scope = this.#scopes.get(scopeId);
    this.#activeScopeId = this.#modalStack.at(-1) ?? scope?.parentId ?? this.#rootScopeId;
    const active = this.#scopes.get(this.#activeScopeId);
    const invoker = scope?.invokerId;
    const restore =
      invoker !== undefined && invoker !== null && active?.nodeIds.includes(invoker) === true
        ? invoker
        : (active?.nodeIds[0] ?? null);
    this.#focusedNodeId = restore;
    return success(restore);
  }

  focus(nodeId: NodeId | null): InteractionResult<NodeId | null> {
    if (nodeId === null) {
      this.#focusedNodeId = null;
      return success(null);
    }
    const scope = this.scopeForNode(nodeId);
    if (scope === undefined || !this.allowedInActiveModal(scope.id)) {
      return failure(
        errorRecord(
          "interaction-focus-invalid",
          "interaction.focus.set",
          ["a focusable node in the active scope"],
          [decimalId(nodeId)],
          "focus a visible node in the current modal scope",
        ),
      );
    }
    this.#focusedNodeId = nodeId;
    this.#activeScopeId = scope.id;
    return success(nodeId);
  }

  move(direction: FocusDirection): InteractionResult<NodeId | null> {
    const scope = this.#scopes.get(this.#activeScopeId);
    if (scope === undefined)
      return failure(this.focusError("interaction.focus.move", this.#activeScopeId));
    const directionalTarget =
      scope.directional?.[`${this.#focusedNodeId?.toString() ?? "none"}:${direction}`];
    if (
      directionalTarget !== undefined &&
      scope.nodeIds.some((nodeId) => nodeId === directionalTarget)
    ) {
      this.#focusedNodeId = directionalTarget;
      return success(directionalTarget);
    }
    const nodes = [...scope.nodeIds].filter(
      (nodeId) => this.allowedInActiveModal(scope.id) && nodeId >= 0n,
    );
    if (nodes.length === 0) return success(null);
    const current = this.#focusedNodeId === null ? -1 : nodes.indexOf(this.#focusedNodeId);
    const forward = direction === "next" || direction === "down" || direction === "right";
    const offset = forward ? 1 : -1;
    const index =
      current < 0
        ? forward
          ? 0
          : nodes.length - 1
        : (current + offset + nodes.length) % nodes.length;
    this.#focusedNodeId = nodes[index] ?? null;
    return success(this.#focusedNodeId);
  }

  select(nodeId: NodeId, selected: boolean): InteractionResult<readonly NodeId[]> {
    if (this.scopeForNode(nodeId) === undefined) {
      return failure(this.focusError("interaction.focus.select", decimalId(nodeId)));
    }
    const key = decimalId(nodeId);
    if (selected) this.#selected.add(key);
    else this.#selected.delete(key);
    return success(Object.freeze([...this.#selected].map((value) => BigInt(value))));
  }

  registerEscape(entry: EscapeEntry): InteractionResult<() => void> {
    if (
      !validIdentifier(entry.id) ||
      this.#escapeStack.some((candidate) => candidate.id === entry.id)
    ) {
      return failure(
        errorRecord(
          "interaction-modal-invalid",
          "interaction.escape.register",
          ["a unique escape entry ID"],
          [entry.id],
          "register each Escape action once",
        ),
      );
    }
    if (this.#escapeStack.length >= this.#maxEscapeEntries) {
      return failure(
        errorRecord(
          "interaction-limit-exceeded",
          "interaction.escape.register",
          [`at most ${this.#maxEscapeEntries} Escape entries`],
          [String(this.#escapeStack.length + 1)],
          "remove a completed Escape action before registering another",
        ),
      );
    }
    const frozen = Object.freeze({ ...entry });
    this.#escapeStack.push(frozen);
    return success((): void => {
      const index = this.#escapeStack.indexOf(frozen);
      if (index >= 0) this.#escapeStack.splice(index, 1);
    });
  }

  handleEscape(): InteractionResult<EscapeOutcome> {
    let selected: EscapeEntry | undefined;
    for (const entry of this.#escapeStack) {
      if (
        selected === undefined ||
        ESCAPE_RANK[entry.kind] > ESCAPE_RANK[selected.kind] ||
        (ESCAPE_RANK[entry.kind] === ESCAPE_RANK[selected.kind] &&
          entry.id.localeCompare(selected.id) < 0)
      ) {
        selected = entry;
      }
    }
    if (selected === undefined) return success(Object.freeze({ handled: false, action: null }));
    const index = this.#escapeStack.indexOf(selected);
    if (index >= 0) this.#escapeStack.splice(index, 1);
    if (selected.kind === "modal" && selected.scopeId !== undefined) {
      const popped = this.popModal();
      if (!popped.ok) return failure(popped.error);
    }
    return success(Object.freeze({ handled: true, action: selected }));
  }

  private scopeForNode(nodeId: NodeId): FocusScopeDefinition | undefined {
    return this.scopeForNodeIn(this.#scopes, nodeId);
  }

  private scopeForNodeIn(
    scopes: ReadonlyMap<string, FocusScopeDefinition>,
    nodeId: NodeId | null,
  ): FocusScopeDefinition | undefined {
    if (nodeId === null) return undefined;
    for (const scope of scopes.values()) {
      if (scope.nodeIds.some((candidate) => candidate === nodeId)) return scope;
    }
    return undefined;
  }

  private allowedInActiveModal(scopeId: string): boolean {
    const activeModal = this.#modalStack.at(-1);
    return activeModal === undefined || activeModal === scopeId;
  }

  private focusError(operation: string, value: string): InteractionError {
    return errorRecord(
      "interaction-focus-invalid",
      operation,
      ["a registered focusable node"],
      [value],
      "register the semantic focus scope before changing focus",
    );
  }
}

export type VisualLayer = "chrome" | "content" | "modal" | "popover" | "system";

const LAYER_RANK: Readonly<Record<VisualLayer, number>> = Object.freeze({
  content: 0,
  chrome: 1,
  popover: 2,
  modal: 3,
  system: 4,
});

export function visualLayerRank(layer: VisualLayer): number {
  return LAYER_RANK[layer];
}

export interface InteractionRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface HitRegion {
  readonly targetId: NodeId;
  readonly ownerId: NodeId;
  readonly rect: InteractionRect;
  readonly clipRect?: InteractionRect | null;
  readonly ownerSpan?: InteractionRect | null;
  readonly scrollOffset?: Readonly<{ readonly column: number; readonly row: number }>;
  readonly layer: VisualLayer;
  readonly paintOrder: number;
  readonly visible: boolean;
  readonly pointerEvents: "auto" | "none";
  readonly disabled?: boolean;
}

export interface HitTestResult {
  readonly targetId: NodeId;
  readonly ownerId: NodeId;
  readonly column: number;
  readonly row: number;
  readonly visibleRect: InteractionRect;
  readonly layer: VisualLayer;
}

function finiteInteger(value: number): boolean {
  return Number.isFinite(value) && Number.isInteger(value);
}

export function quantizeInteractionRect(rect: InteractionRect): InteractionResult<InteractionRect> {
  if (
    !finiteInteger(rect.column) ||
    !finiteInteger(rect.row) ||
    !finiteInteger(rect.width) ||
    !finiteInteger(rect.height) ||
    rect.width < 0 ||
    rect.height < 0
  ) {
    return failure(
      errorRecord(
        "interaction-hit-test-invalid",
        "interaction.rect",
        ["finite integer coordinates and non-negative dimensions"],
        [JSON.stringify(rect)],
        "quantize layout geometry before registering hit regions",
      ),
    );
  }
  return success(Object.freeze({ ...rect }));
}

function translateRect(
  rect: InteractionRect,
  offset: Readonly<{ readonly column: number; readonly row: number }>,
): InteractionRect {
  return {
    column: rect.column - offset.column,
    row: rect.row - offset.row,
    width: rect.width,
    height: rect.height,
  };
}

function intersectRect(left: InteractionRect, right: InteractionRect): InteractionRect {
  const column = Math.max(left.column, right.column);
  const row = Math.max(left.row, right.row);
  const rightColumn = Math.min(left.column + left.width, right.column + right.width);
  const bottomRow = Math.min(left.row + left.height, right.row + right.height);
  return {
    column,
    row,
    width: Math.max(0, rightColumn - column),
    height: Math.max(0, bottomRow - row),
  };
}

function contains(rect: InteractionRect, column: number, row: number): boolean {
  return (
    column >= rect.column &&
    row >= rect.row &&
    column < rect.column + rect.width &&
    row < rect.row + rect.height
  );
}

function isHigherHit(
  candidate: { readonly region: HitRegion; readonly visibleRect: InteractionRect },
  current: { readonly region: HitRegion; readonly visibleRect: InteractionRect },
): boolean {
  const layer = visualLayerRank(candidate.region.layer) - visualLayerRank(current.region.layer);
  if (layer !== 0) return layer > 0;
  const order = candidate.region.paintOrder - current.region.paintOrder;
  if (order !== 0) return order > 0;
  return decimalId(candidate.region.targetId).localeCompare(decimalId(current.region.targetId)) > 0;
}

export class HitTester {
  readonly #regions: HitRegion[] = [];
  readonly #maxRegions: number;

  constructor(options: Readonly<{ readonly maxRegions?: number }> = {}) {
    this.#maxRegions = Math.min(
      MAX_INTERACTION_TARGETS,
      Math.max(1, Math.floor(options.maxRegions ?? MAX_INTERACTION_TARGETS)),
    );
  }

  replace(regions: readonly HitRegion[]): InteractionResult<boolean> {
    if (regions.length > this.#maxRegions) {
      return failure(
        errorRecord(
          "interaction-limit-exceeded",
          "interaction.hit-map.replace",
          [`at most ${this.#maxRegions} hit regions`],
          [String(regions.length)],
          "virtualize or split the hit map before replacing it",
        ),
      );
    }
    const checked: HitRegion[] = [];
    for (const region of regions) {
      if (region.targetId < 0n || region.ownerId < 0n) {
        return failure(
          errorRecord(
            "interaction-hit-test-invalid",
            "interaction.hit-map.replace",
            ["non-negative target and owner IDs"],
            [decimalId(region.targetId), decimalId(region.ownerId)],
            "derive hit ownership from admitted semantic nodes",
          ),
        );
      }
      const rect = quantizeInteractionRect(region.rect);
      if (!rect.ok) return rect;
      const clip =
        region.clipRect === undefined || region.clipRect === null
          ? null
          : quantizeInteractionRect(region.clipRect);
      if (clip !== null && !clip.ok) return clip;
      const ownerSpan =
        region.ownerSpan === undefined || region.ownerSpan === null
          ? null
          : quantizeInteractionRect(region.ownerSpan);
      if (ownerSpan !== null && !ownerSpan.ok) return ownerSpan;
      if (!Number.isSafeInteger(region.paintOrder) || region.paintOrder < 0) {
        return failure(
          errorRecord(
            "interaction-hit-test-invalid",
            "interaction.hit-map.replace",
            ["a non-negative safe integer paint order"],
            [String(region.paintOrder)],
            "use final paint traversal order instead of arbitrary z-index",
          ),
        );
      }
      if (
        region.scrollOffset !== undefined &&
        (!finiteInteger(region.scrollOffset.column) || !finiteInteger(region.scrollOffset.row))
      ) {
        return failure(
          errorRecord(
            "interaction-hit-test-invalid",
            "interaction.hit-map.replace",
            ["finite integer scroll offsets"],
            [JSON.stringify(region.scrollOffset)],
            "provide final quantized scroll offsets",
          ),
        );
      }
      checked.push(
        Object.freeze({
          ...region,
          rect: rect.value,
          clipRect: clip === null ? null : clip.value,
          ownerSpan: ownerSpan === null ? null : ownerSpan.value,
          ...(region.scrollOffset === undefined
            ? {}
            : { scrollOffset: Object.freeze({ ...region.scrollOffset }) }),
        }),
      );
    }
    this.#regions.length = 0;
    this.#regions.push(...checked);
    return success(true);
  }

  hitTest(column: number, row: number): InteractionResult<HitTestResult | null> {
    if (!finiteInteger(column) || !finiteInteger(row) || column < 0 || row < 0) {
      return failure(
        errorRecord(
          "interaction-hit-test-invalid",
          "interaction.hit-test",
          ["non-negative integer cell coordinates"],
          [String(column), String(row)],
          "send final quantized terminal cell coordinates",
        ),
      );
    }
    const matches: Array<{ readonly region: HitRegion; readonly visibleRect: InteractionRect }> =
      [];
    for (const region of this.#regions) {
      if (!region.visible || region.pointerEvents === "none" || region.disabled === true) continue;
      const translated =
        region.scrollOffset === undefined
          ? region.rect
          : translateRect(region.rect, region.scrollOffset);
      let visibleRect =
        region.clipRect === null || region.clipRect === undefined
          ? translated
          : intersectRect(translated, region.clipRect);
      if (region.ownerSpan !== null && region.ownerSpan !== undefined)
        visibleRect = intersectRect(visibleRect, region.ownerSpan);
      if (visibleRect.width > 0 && visibleRect.height > 0 && contains(visibleRect, column, row)) {
        matches.push({ region, visibleRect });
      }
    }
    let selected: { readonly region: HitRegion; readonly visibleRect: InteractionRect } | undefined;
    for (const candidate of matches) {
      if (selected === undefined || isHigherHit(candidate, selected)) selected = candidate;
    }
    return success(
      selected === undefined
        ? null
        : Object.freeze({
            targetId: selected.region.targetId,
            ownerId: selected.region.ownerId,
            column,
            row,
            visibleRect: Object.freeze(selected.visibleRect),
            layer: selected.region.layer,
          }),
    );
  }
}

export interface PointerOutcome {
  readonly targetId: NodeId | null;
  readonly ownerId: NodeId | null;
  readonly activated: boolean;
  readonly cancelled: boolean;
  readonly captured: boolean;
  readonly event: EventDispatchResult | null;
}

interface PointerState {
  readonly pressedTargetId: NodeId;
  readonly pressedOwnerId: NodeId;
  readonly button: PointerButton;
  capturedTargetId: NodeId | null;
}

export class PointerRouter {
  readonly #hitTester: HitTester;
  readonly #dispatcher: EventDispatcher;
  readonly #pointers = new Map<number, PointerState>();

  constructor(hitTester: HitTester, dispatcher: EventDispatcher) {
    this.#hitTester = hitTester;
    this.#dispatcher = dispatcher;
  }

  press(
    input: Extract<InteractionInput, { readonly kind: "pointer" }>,
  ): InteractionResult<PointerOutcome> {
    if (input.phase !== "press") return failure(this.pointerError("press", input.phase));
    if (!validPointerId(input.pointerId) || this.#pointers.has(input.pointerId)) {
      return failure(this.pointerError("press", String(input.pointerId)));
    }
    const hit = this.#hitTester.hitTest(input.column, input.row);
    if (!hit.ok) return hit;
    if (hit.value === null) return success(this.emptyPointerOutcome(false));
    this.#pointers.set(input.pointerId, {
      pressedTargetId: hit.value.targetId,
      pressedOwnerId: hit.value.ownerId,
      button: input.button,
      capturedTargetId: null,
    });
    const event = this.#dispatcher.dispatch(hit.value.targetId, input);
    if (!event.ok) {
      this.#pointers.delete(input.pointerId);
      return event;
    }
    return success(
      Object.freeze({
        targetId: hit.value.targetId,
        ownerId: hit.value.ownerId,
        activated: false,
        cancelled: false,
        captured: false,
        event: event.value,
      }),
    );
  }

  release(
    input: Extract<InteractionInput, { readonly kind: "pointer" }>,
  ): InteractionResult<PointerOutcome> {
    if (input.phase !== "release") return failure(this.pointerError("release", input.phase));
    if (!validPointerId(input.pointerId)) {
      return failure(this.pointerError("release", String(input.pointerId)));
    }
    const state = this.#pointers.get(input.pointerId);
    if (state === undefined) return success(this.emptyPointerOutcome(true));
    this.#pointers.delete(input.pointerId);
    const hit = this.#hitTester.hitTest(input.column, input.row);
    if (!hit.ok) return hit;
    const targetId = state.capturedTargetId ?? hit.value?.targetId ?? null;
    const ownerId =
      state.capturedTargetId === null ? (hit.value?.ownerId ?? null) : state.pressedOwnerId;
    const activated =
      targetId === state.pressedTargetId &&
      input.button === state.button &&
      hit.value?.targetId === state.pressedTargetId;
    if (targetId === null)
      return success(Object.freeze({ ...this.emptyPointerOutcome(true), cancelled: !activated }));
    const event = this.#dispatcher.dispatch(targetId, input);
    if (!event.ok) return event;
    return success(
      Object.freeze({
        targetId,
        ownerId,
        activated,
        cancelled: !activated,
        captured: state.capturedTargetId !== null,
        event: event.value,
      }),
    );
  }

  move(
    input: Extract<InteractionInput, { readonly kind: "pointer" }>,
  ): InteractionResult<PointerOutcome> {
    if (input.phase !== "move") return failure(this.pointerError("move", input.phase));
    if (!validPointerId(input.pointerId)) {
      return failure(this.pointerError("move", String(input.pointerId)));
    }
    const state = this.#pointers.get(input.pointerId);
    const hit = this.#hitTester.hitTest(input.column, input.row);
    if (!hit.ok) return hit;
    const targetId = state?.capturedTargetId ?? hit.value?.targetId ?? null;
    if (targetId === null) return success(this.emptyPointerOutcome(false));
    const ownerId =
      state?.capturedTargetId === null || state === undefined
        ? (hit.value?.ownerId ?? null)
        : state.pressedOwnerId;
    const event = this.#dispatcher.dispatch(targetId, input);
    if (!event.ok) return event;
    return success(
      Object.freeze({
        targetId,
        ownerId,
        activated: false,
        cancelled: false,
        captured: state?.capturedTargetId !== null && state !== undefined,
        event: event.value,
      }),
    );
  }

  capture(pointerId: number, targetId: NodeId): InteractionResult<boolean> {
    const state = validPointerId(pointerId) ? this.#pointers.get(pointerId) : undefined;
    if (state === undefined || this.#dispatcher.getTarget(targetId) === undefined) {
      return failure(this.pointerError("capture", "missing pointer or target"));
    }
    state.capturedTargetId = targetId;
    return success(true);
  }

  releaseCapture(pointerId: number): InteractionResult<boolean> {
    const state = validPointerId(pointerId) ? this.#pointers.get(pointerId) : undefined;
    if (state === undefined)
      return failure(this.pointerError("release-capture", "missing pointer"));
    state.capturedTargetId = null;
    return success(true);
  }

  cancel(pointerId: number): InteractionResult<PointerOutcome> {
    if (!validPointerId(pointerId)) return failure(this.pointerError("cancel", String(pointerId)));
    const state = this.#pointers.get(pointerId);
    if (state === undefined) return success(this.emptyPointerOutcome(true));
    this.#pointers.delete(pointerId);
    const event = this.#dispatcher.dispatch(state.capturedTargetId ?? state.pressedTargetId, {
      kind: "pointer",
      pointerId,
      phase: "cancel",
      column: 0,
      row: 0,
      gesture: "activate",
      button: state.button,
    });
    if (!event.ok) return event;
    return success(
      Object.freeze({
        targetId: state.capturedTargetId ?? state.pressedTargetId,
        ownerId: state.pressedOwnerId,
        activated: false,
        cancelled: true,
        captured: state.capturedTargetId !== null,
        event: event.value,
      }),
    );
  }

  wheel(
    input: Extract<InteractionInput, { readonly kind: "wheel" }>,
  ): InteractionResult<PointerOutcome> {
    if (!validPointerId(input.pointerId)) {
      return failure(this.pointerError("wheel", String(input.pointerId)));
    }
    const hit = this.#hitTester.hitTest(input.column, input.row);
    if (!hit.ok) return hit;
    if (hit.value === null) return success(this.emptyPointerOutcome(false));
    const event = this.#dispatcher.dispatch(hit.value.targetId, input);
    if (!event.ok) return event;
    return success(
      Object.freeze({
        targetId: hit.value.targetId,
        ownerId: hit.value.ownerId,
        activated: false,
        cancelled: false,
        captured: false,
        event: event.value,
      }),
    );
  }

  private emptyPointerOutcome(cancelled: boolean): PointerOutcome {
    return Object.freeze({
      targetId: null,
      ownerId: null,
      activated: false,
      cancelled,
      captured: false,
      event: null,
    });
  }

  private pointerError(operation: string, value: string): InteractionError {
    return errorRecord(
      "interaction-pointer-invalid",
      `interaction.pointer.${operation}`,
      ["a valid pointer lifecycle transition"],
      [value],
      "press a visible target before capture, release, or cancel",
    );
  }
}

function validPointerId(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}
