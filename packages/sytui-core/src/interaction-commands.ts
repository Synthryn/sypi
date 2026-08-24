import {
  KEY_ALIASES,
  type CommandConflictDiagnostic,
  type CommandContext,
  type CommandDefinition,
  type CommandInput,
  type CommandInvocation,
  type CommandRegistration,
  type InteractionResult,
  type KeyModifier,
  type KeyStroke,
  type PointerEventMetadata,
  type StoredCommand,
  actionIdValue,
  bindingKeys,
  commandsOverlap,
  describeUnknown,
  errorRecord,
  failure,
  normalizeModifiers,
  pointerSignature,
  sourceRank,
  success,
  validateArguments,
  validIdentifier,
  MAX_COMPOSITE_KEY_LENGTH,
  MAX_INTERACTION_BINDINGS,
  MAX_INTERACTION_COMMANDS,
} from "./interaction-shared.ts";
import {
  createKeymapLayers,
  createLegendMetadata,
  inspectKeymap,
  type CommandKeymapInspection,
  type CommandKeymapLayer,
  type CommandLegendMetadata,
} from "./interaction-keymap.ts";
import { normalizePointerMetadata } from "./interaction-pointer-metadata.ts";
import { hasPointerRoute as hasStructuralPointerRoute } from "./interaction-pointer-routes.ts";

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
  const sourceModifiers = input.modifiers ?? [];
  const modifiers: KeyModifier[] = [];
  for (const modifier of sourceModifiers) {
    const normalized = normalizeModifierAlias(modifier);
    if (normalized === undefined) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.key",
          ["known key modifiers (alt, control, meta, or shift)"],
          [typeof modifier === "string" ? modifier : "<non-string>"],
          "use a supported modifier or its command/option alias",
        ),
      );
    }
    modifiers.push(normalized);
  }
  if (modifiers.length > 4 || new Set<KeyModifier>(modifiers).size !== modifiers.length) {
    return failure(
      errorRecord(
        "interaction-command-invalid",
        "interaction.key",
        ["at most four unique key modifiers"],
        [JSON.stringify(sourceModifiers)],
        "remove duplicate or unsupported modifiers",
      ),
    );
  }
  const key = input.key.length === 1 ? input.key.toLowerCase() : input.key;
  const normalizedName = key.toLowerCase();
  const canonical = KEY_ALIASES[normalizedName] ?? normalizedName;
  return success(Object.freeze({ key: canonical, modifiers: normalizeModifiers(modifiers) }));
}

function normalizeModifierAlias(modifier: unknown): KeyModifier | undefined {
  const name = typeof modifier === "string" ? modifier.toLowerCase() : "";
  switch (name) {
    case "alt":
    case "option":
      return "alt";
    case "control":
    case "ctrl":
      return "control";
    case "meta":
    case "cmd":
    case "command":
    case "super":
      return "meta";
    case "shift":
      return "shift";
    default:
      return undefined;
  }
}

export function keySignature(keys: readonly KeyStroke[]): InteractionResult<string> {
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

function matchedKeyboardInput(sequence: readonly KeyStroke[]): InteractionResult<
  Readonly<{
    readonly key: string;
    readonly modifiers: readonly KeyModifier[];
    readonly sequence: readonly KeyStroke[];
  }>
> {
  const signature = keySignature(sequence);
  if (!signature.ok) return signature;
  const normalized: KeyStroke[] = [];
  for (const stroke of sequence) {
    const checked = normalizeKeyStroke(stroke);
    if (!checked.ok) return checked;
    normalized.push(checked.value);
  }
  const frozenSequence = Object.freeze(normalized);
  const last = frozenSequence.at(-1);
  if (last === undefined) {
    return failure(
      errorRecord(
        "interaction-command-invalid",
        "interaction.key-sequence",
        ["at least one key stroke"],
        ["empty"],
        "register and dispatch a non-empty key sequence",
      ),
    );
  }
  return success(
    Object.freeze({
      key: last.key,
      modifiers: last.modifiers ?? Object.freeze([]),
      sequence: frozenSequence,
    }),
  );
}

export class CommandRegistry {
  readonly #commands = new Map<string, StoredCommand>();
  readonly #conflicts: CommandConflictDiagnostic[] = [];
  readonly #maxCommands: number;
  readonly #maxBindings: number;
  #revision = 0;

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

  get limits(): Readonly<{ readonly maxBindings: number; readonly maxCommands: number }> {
    return Object.freeze({
      maxBindings: this.#maxBindings,
      maxCommands: this.#maxCommands,
    });
  }

  get size(): number {
    return this.#commands.size;
  }

  /** Monotonic route revision used by hosts that cache derived dispatch state. */
  get revision(): number {
    return this.#revision;
  }

  register(definition: CommandDefinition): InteractionResult<CommandRegistration> {
    const invalid = invalidCommandDefinition(definition);
    if (invalid !== null) return failure(invalid);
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
    const keyboardSequences: KeyStroke[][] = [];
    for (const binding of definition.keyboardRoutes ?? []) {
      const sequence: KeyStroke[] = [];
      for (const stroke of bindingKeys(binding)) {
        const normalized = normalizeKeyStroke(stroke);
        if (!normalized.ok) return normalized;
        sequence.push(normalized.value);
      }
      const signature = keySignature(sequence);
      if (!signature.ok) return signature;
      keyboard.push(signature.value);
      keyboardSequences.push(sequence);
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
      keyboardSequences: Object.freeze(
        keyboardSequences.map((sequence) => Object.freeze(sequence)),
      ),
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
      pendingConflicts.push(
        ...this.keyboardPrefixConflicts(existing.definition, definition, keyboard),
      );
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
    this.commit(definition.id, stored);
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
    this.#revision += 1;
    return success(true);
  }

  private commit(commandId: string, command: StoredCommand): void {
    this.#commands.set(commandId, command);
    this.#revision += 1;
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
    this.#revision += 1;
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

  /** Return deterministic keyboard entries suitable for a visible shortcut legend. */
  legend(): readonly Readonly<{
    readonly commandId: string;
    readonly label: string;
    readonly keys: readonly string[];
    readonly disabled: boolean;
  }>[] {
    const entries: Readonly<{
      readonly commandId: string;
      readonly label: string;
      readonly keys: readonly string[];
      readonly disabled: boolean;
    }>[] = [];
    for (const stored of this.#commands.values()) {
      if (stored.keyboard.length === 0) continue;
      entries.push(
        Object.freeze({
          commandId: stored.definition.id,
          label: stored.definition.title,
          keys: stored.keyboard,
          disabled: stored.definition.disabled === true,
        }),
      );
    }
    entries.sort((left, right) => left.commandId.localeCompare(right.commandId));
    return Object.freeze(entries);
  }

  legendMetadata(context?: CommandContext): readonly CommandLegendMetadata[] {
    return createLegendMetadata([...this.#commands.values()], context);
  }

  layers(context?: CommandContext): readonly CommandKeymapLayer[] {
    return createKeymapLayers([...this.#commands.values()], context);
  }

  inspect(context?: CommandContext): CommandKeymapInspection {
    return inspectKeymap(this.#revision, [...this.#commands.values()], this.diagnostics(), context);
  }

  keymap(context?: CommandContext): CommandKeymapInspection {
    return this.inspect(context);
  }

  /**
   * Return whether a pointer route is structurally available for a target.
   *
   * Pointer capture uses this before the first motion sample so a drag can
   * leave its original hit region without making a speculative command
   * invocation. Dynamic context predicates remain deferred to dispatch.
   */
  hasPointerRoute(
    gesture: Parameters<typeof hasStructuralPointerRoute>[1],
    button: Parameters<typeof hasStructuralPointerRoute>[2],
    targetId: Parameters<typeof hasStructuralPointerRoute>[3],
    context: CommandContext,
  ): boolean {
    return hasStructuralPointerRoute(
      this.#commands.values(),
      gesture,
      button,
      targetId,
      context,
      allowedInCommandContext,
    );
  }

  diagnostics(): readonly CommandConflictDiagnostic[] {
    return Object.freeze(this.#conflicts.map((diagnostic) => Object.freeze({ ...diagnostic })));
  }

  /**
   * Return commands that can participate in a keyboard route for this focus
   * context. Dynamic predicates remain part of dispatch so they are evaluated
   * exactly once when a complete sequence resolves.
   */
  eligibleKeyboardCommandIds(context: CommandContext): readonly string[] {
    const ids: string[] = [];
    for (const stored of this.#commands.values()) {
      const definition = stored.definition;
      if (
        definition.disabled === true ||
        stored.keyboard.length === 0 ||
        !allowedInCommandContext(definition, context) ||
        (definition.targetId !== undefined && definition.targetId !== context.focusedNodeId)
      ) {
        continue;
      }
      ids.push(definition.id);
    }
    ids.sort((left, right) => left.localeCompare(right));
    return Object.freeze(ids);
  }

  /** Resolve keyboard predicates once so composite prefix routing and dispatch share one receipt. */
  resolveEligibleKeyboardCommandIds(
    context: CommandContext,
    sequences: readonly (readonly KeyStroke[])[] = [],
    allowPrefixes = false,
  ): InteractionResult<readonly string[]> {
    const signatures: string[] = [];
    for (const sequence of sequences) {
      const signature = keySignature(sequence);
      if (!signature.ok) return signature;
      signatures.push(signature.value);
    }
    const ids: string[] = [];
    for (const stored of this.#commands.values()) {
      const definition = stored.definition;
      if (
        definition.disabled === true ||
        stored.keyboard.length === 0 ||
        !allowedInCommandContext(definition, context) ||
        (definition.targetId !== undefined && definition.targetId !== context.focusedNodeId)
      ) {
        continue;
      }
      // Route matching must happen before the dynamic predicate. Besides
      // avoiding needless work, this keeps a faulty command on another key
      // from poisoning the route currently being resolved.
      if (!keyboardRouteMatches(stored.keyboard, signatures, allowPrefixes)) continue;
      if (definition.contextPredicate !== undefined) {
        try {
          if (!definition.contextPredicate(context)) continue;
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
      ids.push(definition.id);
    }
    ids.sort((left, right) => left.localeCompare(right));
    return success(Object.freeze(ids));
  }

  dispatch(
    input: CommandInput,
    context: CommandContext,
    options: Readonly<{ readonly eligibleCommandIds?: ReadonlySet<string> }> = {},
  ): InteractionResult<CommandInvocation> {
    let pointer: PointerEventMetadata | undefined;
    if (input.kind === "pointer" && input.pointer !== undefined) {
      const normalized = normalizePointerMetadata(input.pointer);
      if (!normalized.ok) return failure(normalized.error);
      pointer = normalized.value;
    }
    const candidates: StoredCommand[] = [];
    for (const stored of this.#commands.values()) {
      if (
        stored.definition.disabled === true ||
        !commandIncluded(stored, options.eligibleCommandIds)
      )
        continue;
      if (!allowedInCommandContext(stored.definition, context)) continue;
      if (!this.matchesInput(stored, input)) continue;
      if (stored.definition.targetId !== undefined && stored.definition.targetId !== input.targetId)
        continue;
      candidates.push(stored);
    }

    candidates.sort(compareStoredCommandPriority);
    let selected: StoredCommand | undefined;
    for (const candidate of candidates) {
      if (
        options.eligibleCommandIds === undefined &&
        candidate.definition.contextPredicate !== undefined
      ) {
        try {
          if (!candidate.definition.contextPredicate(context)) continue;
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
      selected = candidate;
      break;
    }
    if (selected === undefined) {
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
    const argumentsResult = validateArguments(
      selected.definition.argumentSchema,
      input.kind === "programmatic" ? input.arguments : undefined,
    );
    if (!argumentsResult.ok) return argumentsResult;
    const inputRoute: CommandInvocation["inputRoute"] =
      input.kind === "keyboard"
        ? "keyboard"
        : input.kind === "pointer"
          ? "pointer"
          : "programmatic";
    const base: Pick<
      CommandInvocation,
      "commandId" | "actionId" | "inputRoute" | "targetId" | "arguments"
    > = {
      commandId: selected.definition.id,
      actionId: actionIdValue(selected.definition.actionId),
      inputRoute,
      targetId: input.targetId ?? selected.definition.targetId ?? null,
      arguments: argumentsResult.value,
    };
    if (input.kind === "keyboard") {
      const matched = matchedKeyboardInput(input.sequence);
      if (!matched.ok) return matched;
      return success(Object.freeze({ ...base, ...matched.value }));
    }
    if (input.kind === "pointer") {
      return success(
        Object.freeze({
          ...base,
          button: input.button ?? null,
          gesture: input.gesture,
          ...(pointer === undefined
            ? {}
            : {
                modifiers: pointer.modifiers,
                pointer,
              }),
        }),
      );
    }
    return success(Object.freeze(base));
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

  private prefixConflict(
    signature: string,
    conflictingSignature: string,
    existing: CommandDefinition,
    incoming: CommandDefinition,
  ): CommandConflictDiagnostic {
    const incomingWins =
      sourceRank(incoming.source) > sourceRank(existing.source) ||
      (sourceRank(incoming.source) === sourceRank(existing.source) &&
        incoming.id.localeCompare(existing.id) < 0);
    return Object.freeze({
      input: "keyboard",
      signature,
      conflictingSignature,
      kind: "prefix" as const,
      winner: incomingWins ? incoming.id : existing.id,
      loser: incomingWins ? existing.id : incoming.id,
      winnerSource: incomingWins ? incoming.source : existing.source,
      loserSource: incomingWins ? existing.source : incoming.source,
    });
  }

  private keyboardPrefixConflicts(
    existing: CommandDefinition,
    incoming: CommandDefinition,
    incomingKeyboard: readonly string[],
  ): readonly CommandConflictDiagnostic[] {
    if (!commandsOverlap(existing, incoming)) return [];
    const conflicts: CommandConflictDiagnostic[] = [];
    for (const existingSignature of this.#commands.get(existing.id)?.keyboard ?? []) {
      for (const incomingSignature of incomingKeyboard) {
        if (existingSignature === incomingSignature) continue;
        const shorter = shorterPrefix(existingSignature, incomingSignature);
        if (shorter === null) continue;
        conflicts.push(
          this.prefixConflict(
            shorter,
            shorter === existingSignature ? incomingSignature : existingSignature,
            existing,
            incoming,
          ),
        );
      }
    }
    return conflicts;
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
        if (commandsOverlap(left.definition, right.definition)) {
          for (const leftSignature of left.keyboard) {
            for (const rightSignature of right.keyboard) {
              if (leftSignature === rightSignature) continue;
              const shorter = shorterPrefix(leftSignature, rightSignature);
              if (shorter === null) continue;
              this.#conflicts.push(
                this.prefixConflict(
                  shorter,
                  shorter === leftSignature ? rightSignature : leftSignature,
                  left.definition,
                  right.definition,
                ),
              );
            }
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

function commandIncluded(
  stored: StoredCommand,
  eligibleCommandIds: ReadonlySet<string> | undefined,
): boolean {
  return eligibleCommandIds === undefined || eligibleCommandIds.has(stored.definition.id);
}

function compareStoredCommandPriority(left: StoredCommand, right: StoredCommand): number {
  const rank = sourceRank(right.definition.source) - sourceRank(left.definition.source);
  return rank === 0 ? compareStableText(left.definition.id, right.definition.id) : rank;
}

function keyboardRouteMatches(
  routes: readonly string[],
  signatures: readonly string[],
  allowPrefixes: boolean,
): boolean {
  if (signatures.length === 0) return true;
  for (const route of routes) {
    for (const signature of signatures) {
      if (route === signature || (allowPrefixes && route.startsWith(`${signature}>`))) {
        return true;
      }
    }
  }
  return false;
}

function invalidCommandDefinition(
  definition: CommandDefinition,
): ReturnType<typeof errorRecord> | null {
  if (
    validIdentifier(definition.id) &&
    definition.title.length > 0 &&
    definition.title.length <= 256 &&
    (definition.contextDomain === undefined || validIdentifier(definition.contextDomain)) &&
    (definition.layer === undefined || validIdentifier(definition.layer)) &&
    (definition.focusScopeId === undefined ||
      definition.focusScopeId === null ||
      validIdentifier(definition.focusScopeId))
  ) {
    return null;
  }
  return errorRecord(
    "interaction-command-invalid",
    "interaction.command.register",
    ["valid command, layer, and focus-scope identifiers with a non-empty title"],
    [definition.id, definition.layer ?? "default", definition.focusScopeId ?? "none"],
    "use bounded identifiers and a non-empty title",
  );
}

function allowedInCommandContext(definition: CommandDefinition, context: CommandContext): boolean {
  return allowedInModal(definition, context) && allowedInFocusScope(definition, context);
}

function allowedInFocusScope(definition: CommandDefinition, context: CommandContext): boolean {
  if (definition.focusScopeId === undefined) return true;
  const activeScope = context.focusScopeId ?? context.modalScopeId;
  return activeScope === definition.focusScopeId;
}

function allowedInModal(definition: CommandDefinition, context: CommandContext): boolean {
  if (context.modalScopeId === null) return true;
  if (definition.source === "host-safety" || definition.source === "modal-scope") return true;
  if (
    context.inputRoute === "pointer" &&
    definition.targetId !== undefined &&
    definition.targetId !== null
  ) {
    return true;
  }
  return (
    definition.targetId !== undefined &&
    definition.targetId !== null &&
    definition.targetId === context.focusedNodeId
  );
}

function shorterPrefix(left: string, right: string): string | null {
  if (right.startsWith(`${left}>`)) return left;
  if (left.startsWith(`${right}>`)) return right;
  return null;
}

function compareStableText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
