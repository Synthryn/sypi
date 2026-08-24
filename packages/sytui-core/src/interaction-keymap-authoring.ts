import { CommandRegistry, normalizeKeyStroke } from "./interaction-commands.ts";
import {
  errorRecord,
  failure,
  MAX_COMPOSITE_KEY_LENGTH,
  MAX_INTERACTION_BINDINGS,
  MAX_INTERACTION_COMMANDS,
  validIdentifier,
  success,
  type CommandContext,
  type CommandDefinition,
  type InteractionResult,
  type KeyModifier,
  type KeyStroke,
} from "./interaction-shared.ts";
import { displayKeySequence, type CommandKeymapInspection } from "./interaction-keymap.ts";

/** Maximum characters accepted by the human keymap syntax. */
export const MAX_KEYMAP_SOURCE_LENGTH = 256;
/** Maximum characters accepted by one human key token. */
export const MAX_KEYMAP_TOKEN_LENGTH = 64;
/** Maximum number of named layers accepted by the keymap document form. */
export const MAX_KEYMAP_LAYERS = 256;

/** A command definition with human-readable key strings instead of wire strokes. */
export type KeymapCommandSpec = Omit<CommandDefinition, "keyboardRoutes"> & {
  readonly keys: string | readonly string[];
};

/** A named group of commands for editor, modal, or application keymaps. */
export interface KeymapLayerSpec {
  readonly id: string;
  readonly commands: readonly KeymapCommandSpec[];
}

/** Object form for keymaps that want explicit, stable layer boundaries. */
export interface KeymapDocument {
  readonly layers: readonly KeymapLayerSpec[];
}

export type KeymapInput = readonly KeymapCommandSpec[] | KeymapDocument;

type RegistryInspectionContext = Parameters<CommandRegistry["inspect"]>[0];

export interface KeymapCompileOptions {
  readonly maxCommands?: number;
  readonly maxBindings?: number;
  readonly maxLayers?: number;
  /** Prefix conflicts are useful for chords, but can be rejected at admission. */
  readonly prefixConflicts?: "allow" | "diagnose" | "reject";
}

export interface CompiledKeymap {
  readonly commands: readonly CommandDefinition[];
  readonly inspection: CommandKeymapInspection;
  /** Recompute the inspection against the caller's current focus context. */
  readonly inspect: (context?: CommandContext) => CommandKeymapInspection;
}

/**
 * Parse a bounded human key sequence such as `ctrl+x ctrl+s` or `g g`.
 * Modifier aliases intentionally stay small and map to the normalized host
 * vocabulary so every adapter dispatches the same sequence.
 */
export function parseKeySequence(source: string): InteractionResult<readonly KeyStroke[]> {
  if (typeof source !== "string" || source.trim().length === 0) {
    return invalidKeymap("a non-empty key sequence", source);
  }
  if (source.length > MAX_KEYMAP_SOURCE_LENGTH) {
    return invalidKeymap(`at most ${MAX_KEYMAP_SOURCE_LENGTH} characters`, source);
  }
  const tokens = tokenizeKeySequence(source.trim());
  if (tokens === null) return invalidKeymap("key strokes separated by spaces or >", source);
  if (tokens.length > MAX_COMPOSITE_KEY_LENGTH) {
    return invalidKeymap(`at most ${MAX_COMPOSITE_KEY_LENGTH} key strokes`, String(tokens.length));
  }
  const sequence: KeyStroke[] = [];
  for (const token of tokens) {
    if (token.length === 0 || token.length > MAX_KEYMAP_TOKEN_LENGTH) {
      return invalidKeymap(`key tokens between 1 and ${MAX_KEYMAP_TOKEN_LENGTH} characters`, token);
    }
    const parts = token.split("+");
    const sourceKey = parts.pop();
    if (sourceKey === undefined || sourceKey.length === 0) {
      return invalidKeymap("a key after any modifiers", token);
    }
    const modifiers: KeyModifier[] = [];
    for (const part of parts) {
      const modifier = parseModifier(part);
      if (modifier === undefined) {
        return invalidKeymap("ctrl, alt, meta, mod, or shift modifiers", part);
      }
      if (modifiers.includes(modifier)) {
        return invalidKeymap("unique key modifiers", token);
      }
      modifiers.push(modifier);
    }
    if (hasControlCharacter(sourceKey)) {
      return invalidKeymap("printable key names", token);
    }
    const normalized = normalizeKeyStroke({ key: parseKeyAlias(sourceKey), modifiers });
    if (!normalized.ok) return normalized;
    sequence.push(normalized.value);
  }
  return success(Object.freeze(sequence));
}

/** Format a parsed sequence for legends, menus, and command-palette rows. */
export function formatKeySequence(sequence: readonly KeyStroke[]): InteractionResult<string> {
  if (!isKeyStrokeArray(sequence)) {
    return invalidKeymap("an array of key strokes", typeof sequence);
  }
  if (sequence.length === 0 || sequence.length > MAX_COMPOSITE_KEY_LENGTH) {
    return invalidKeymap(
      `between 1 and ${MAX_COMPOSITE_KEY_LENGTH} key strokes`,
      String(sequence.length),
    );
  }
  const parsed: KeyStroke[] = [];
  for (const stroke of sequence) {
    const normalized = normalizeKeyStroke(stroke);
    if (!normalized.ok) return normalized;
    parsed.push(normalized.value);
  }
  return success(displayKeySequence(parsed));
}

/**
 * Compile application keymaps atomically. The returned commands are already
 * validated against the same conflict and resource limits used by dispatch.
 */
export function compileKeymap(
  input: KeymapInput,
  options: KeymapCompileOptions = {},
): InteractionResult<CompiledKeymap> {
  if (!isKeymapCompileOptions(options)) {
    return invalidKeymap("bounded keymap compile options", describeReceived(options));
  }
  const flattened = flattenKeymapInput(input, options.maxLayers);
  if (!flattened.ok) return flattened;
  const specs = flattened.value;
  if (specs.length > MAX_INTERACTION_COMMANDS) {
    return invalidKeymap(`at most ${MAX_INTERACTION_COMMANDS} commands`, String(specs.length));
  }
  const commands: CommandDefinition[] = [];
  let bindingCount = 0;
  const ids = new Set<string>();
  for (const spec of specs) {
    if (!isKeymapCommandSpec(spec)) {
      return invalidKeymap("well-formed keymap command specifications", describeReceived(spec));
    }
    if (ids.has(spec.id)) {
      return invalidKeymap("unique command identifiers", spec.id);
    }
    ids.add(spec.id);
    const rawKeys = typeof spec.keys === "string" ? [spec.keys] : spec.keys;
    if (rawKeys.length === 0) return invalidKeymap("at least one key route", spec.id);
    const keyboardRoutes = [] as { readonly sequence: readonly KeyStroke[] }[];
    for (const rawKey of rawKeys) {
      const parsed = parseKeySequence(rawKey);
      if (!parsed.ok) return parsed;
      keyboardRoutes.push(Object.freeze({ sequence: parsed.value }));
      bindingCount += 1;
      if (bindingCount > MAX_INTERACTION_BINDINGS) {
        return invalidKeymap(`at most ${MAX_INTERACTION_BINDINGS} bindings`, String(bindingCount));
      }
    }
    commands.push(Object.freeze(commandFromSpec(spec, Object.freeze(keyboardRoutes))));
  }
  const registry = new CommandRegistry(options);
  const replaced = registry.replace(commands);
  if (!replaced.ok) return replaced;
  const inspection = registry.inspect();
  const prefixConflict = inspection.diagnostics.find(
    (diagnostic) => diagnostic.input === "keyboard" && diagnostic.kind === "prefix",
  );
  if (options.prefixConflicts === "reject" && prefixConflict !== undefined) {
    return failure(
      errorRecord(
        "interaction-command-conflict",
        "interaction.keymap.compile",
        ["routes without an exact/prefix overlap"],
        [prefixConflict.signature, prefixConflict.conflictingSignature ?? ""],
        "choose a distinct route or set prefixConflicts to diagnose",
      ),
    );
  }
  return success(
    Object.freeze({
      commands: registry.list(),
      inspection,
      inspect: (context?: RegistryInspectionContext): CommandKeymapInspection =>
        registry.inspect(context),
    }),
  );
}

function tokenizeKeySequence(source: string): readonly string[] | null {
  const tokens: string[] = [];
  let token = "";
  let angleDepth = 0;
  const push = (): boolean => {
    if (token.length === 0) return false;
    tokens.push(token);
    token = "";
    return true;
  };
  for (const character of source) {
    if (/\s/u.test(character)) {
      if (token.length > 0 && !push()) return null;
      continue;
    }
    if (character === "<") {
      angleDepth += 1;
      if (angleDepth > 1) return null;
      token += character;
      continue;
    }
    if (character === ">") {
      if (angleDepth > 0) {
        angleDepth = 0;
        token += character;
        continue;
      }
      if (!push()) return null;
      continue;
    }
    token += character;
    if (token.length > MAX_KEYMAP_TOKEN_LENGTH) return null;
  }
  if (angleDepth !== 0 || !push()) return null;
  return Object.freeze(tokens);
}

function flattenKeymapInput(
  input: KeymapInput,
  requestedMaxLayers: number | undefined,
): InteractionResult<readonly KeymapCommandSpec[]> {
  if (isKeymapCommandArray(input)) {
    return success(Object.freeze([...input]));
  }
  if (!isKeymapDocument(input) || input.layers.length > MAX_KEYMAP_LAYERS) {
    return invalidKeymap(`at most ${MAX_KEYMAP_LAYERS} named layers`, describeReceived(input));
  }
  const maxLayers = boundedLayerLimit(requestedMaxLayers);
  if (input.layers.length > maxLayers) {
    return invalidKeymap(`at most ${maxLayers} named layers`, String(input.layers.length));
  }
  const ids = new Set<string>();
  const specs: KeymapCommandSpec[] = [];
  for (const layer of input.layers) {
    if (
      layer === null ||
      typeof layer !== "object" ||
      typeof layer.id !== "string" ||
      !validIdentifier(layer.id) ||
      !isReadonlyArray(layer.commands)
    ) {
      return invalidKeymap(
        "named layers with valid IDs and command arrays",
        describeReceived(layer),
      );
    }
    if (ids.has(layer.id)) return invalidKeymap("unique named layer identifiers", layer.id);
    ids.add(layer.id);
    for (const command of layer.commands) {
      if (!isKeymapCommandSpec(command)) {
        return invalidKeymap(
          "well-formed keymap command specifications",
          describeReceived(command),
        );
      }
      if (command.layer !== undefined && command.layer !== layer.id) {
        return invalidKeymap("commands whose layer matches the containing layer", command.id);
      }
      specs.push(
        Object.freeze({
          ...command,
          layer: layer.id,
        }),
      );
      if (specs.length > MAX_INTERACTION_COMMANDS) {
        return invalidKeymap(`at most ${MAX_INTERACTION_COMMANDS} commands`, String(specs.length));
      }
    }
  }
  return success(Object.freeze(specs));
}

function boundedLayerLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return MAX_KEYMAP_LAYERS;
  return Math.min(MAX_KEYMAP_LAYERS, Math.max(1, Math.floor(value)));
}

function isKeymapCommandSpec(value: unknown): value is KeymapCommandSpec {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as {
    readonly id?: unknown;
    readonly title?: unknown;
    readonly source?: unknown;
    readonly keys?: unknown;
    readonly layer?: unknown;
    readonly contextDomain?: unknown;
    readonly focusScopeId?: unknown;
  };
  if (
    typeof candidate.id !== "string" ||
    typeof candidate.title !== "string" ||
    typeof candidate.source !== "string" ||
    !validIdentifier(candidate.id) ||
    candidate.title.length === 0 ||
    candidate.title.length > 256 ||
    !isCommandSource(candidate.source) ||
    (candidate.layer !== undefined &&
      (typeof candidate.layer !== "string" || !validIdentifier(candidate.layer))) ||
    (candidate.contextDomain !== undefined &&
      (typeof candidate.contextDomain !== "string" || !validIdentifier(candidate.contextDomain))) ||
    (candidate.focusScopeId !== undefined &&
      candidate.focusScopeId !== null &&
      (typeof candidate.focusScopeId !== "string" || !validIdentifier(candidate.focusScopeId)))
  ) {
    return false;
  }
  return (
    typeof candidate.keys === "string" ||
    (Array.isArray(candidate.keys) && candidate.keys.every((key) => typeof key === "string"))
  );
}

function isKeymapDocument(value: unknown): value is KeymapDocument {
  if (value === null || typeof value !== "object") return false;
  return isReadonlyArray(Reflect.get(value, "layers"));
}

function isKeymapCompileOptions(value: unknown): value is KeymapCompileOptions {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as {
    readonly maxCommands?: unknown;
    readonly maxBindings?: unknown;
    readonly maxLayers?: unknown;
    readonly prefixConflicts?: unknown;
  };
  const maxCommands = candidate.maxCommands;
  const maxBindings = candidate.maxBindings;
  const maxLayers = candidate.maxLayers;
  const prefixConflicts = candidate.prefixConflicts;
  return (
    (maxCommands === undefined || typeof maxCommands === "number") &&
    (maxBindings === undefined || typeof maxBindings === "number") &&
    (maxLayers === undefined || typeof maxLayers === "number") &&
    (prefixConflicts === undefined ||
      prefixConflicts === "allow" ||
      prefixConflicts === "diagnose" ||
      prefixConflicts === "reject")
  );
}

function isKeymapCommandArray(value: KeymapInput): value is readonly KeymapCommandSpec[] {
  return isReadonlyArray(value);
}

function isReadonlyArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isKeyStrokeArray(value: unknown): value is readonly KeyStroke[] {
  if (!isReadonlyArray(value)) return false;
  for (const item of value) {
    if (!isKeyStrokeValue(item)) return false;
  }
  return true;
}

function isKeyStrokeValue(value: unknown): value is KeyStroke {
  if (value === null || typeof value !== "object") return false;
  return typeof Reflect.get(value, "key") === "string";
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code !== undefined && (code <= 0x1f || code === 0x7f)) return true;
  }
  return false;
}

function isCommandSource(value: string): value is CommandDefinition["source"] {
  return (
    value === "host-safety" ||
    value === "modal-scope" ||
    value === "explicit-user" ||
    value === "focused-component" ||
    value === "ancestor" ||
    value === "application" ||
    value === "library"
  );
}

function commandFromSpec(
  spec: KeymapCommandSpec,
  keyboardRoutes: readonly { readonly sequence: readonly KeyStroke[] }[],
): CommandDefinition {
  return {
    id: spec.id,
    title: spec.title,
    source: spec.source,
    keyboardRoutes,
    ...(spec.actionId === undefined ? {} : { actionId: spec.actionId }),
    ...(spec.layer === undefined ? {} : { layer: spec.layer }),
    ...(spec.focusScopeId === undefined ? {} : { focusScopeId: spec.focusScopeId }),
    ...(spec.targetId === undefined ? {} : { targetId: spec.targetId }),
    ...(spec.contextDomain === undefined ? {} : { contextDomain: spec.contextDomain }),
    ...(spec.contextPredicate === undefined ? {} : { contextPredicate: spec.contextPredicate }),
    ...(spec.argumentSchema === undefined ? {} : { argumentSchema: spec.argumentSchema }),
    ...(spec.pointerRoutes === undefined ? {} : { pointerRoutes: spec.pointerRoutes }),
    ...(spec.disabled === undefined ? {} : { disabled: spec.disabled }),
  };
}

function parseModifier(source: string): KeyModifier | undefined {
  switch (source.toLowerCase()) {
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
    case "mod":
      return "meta";
    case "shift":
      return "shift";
    default:
      return undefined;
  }
}

function parseKeyAlias(source: string): string {
  const normalized = source.toLowerCase();
  if (normalized === "<leader>") return "space";
  if (normalized === "leader") return "space";
  return source;
}

function invalidKeymap(expected: string, received: unknown): InteractionResult<never> {
  return failure(
    errorRecord(
      "interaction-command-invalid",
      "interaction.keymap.parse",
      [expected],
      [describeReceived(received)],
      "use a bounded key sequence such as ctrl+x ctrl+s",
    ),
  );
}

function describeReceived(value: unknown): string {
  if (typeof value === "string") return value.slice(0, MAX_KEYMAP_SOURCE_LENGTH);
  if (value === null) return "null";
  return typeof value;
}
