import { CommandRegistry, normalizeKeyStroke } from "./interaction-commands.ts";
import {
  errorRecord,
  failure,
  MAX_COMPOSITE_KEY_LENGTH,
  MAX_INTERACTION_BINDINGS,
  MAX_INTERACTION_COMMANDS,
  success,
  type CommandDefinition,
  type InteractionResult,
  type KeyModifier,
  type KeyStroke,
} from "./interaction-shared.ts";
import { displayKeySequence, type CommandKeymapInspection } from "./interaction-keymap.ts";

const MAX_KEYMAP_SOURCE_LENGTH = 256;
const MAX_KEYMAP_TOKEN_LENGTH = 64;

/** A command definition with human-readable key strings instead of wire strokes. */
export type KeymapCommandSpec = Omit<CommandDefinition, "keyboardRoutes"> & {
  readonly keys: string | readonly string[];
};

export interface KeymapCompileOptions {
  readonly maxCommands?: number;
  readonly maxBindings?: number;
}

export interface CompiledKeymap {
  readonly commands: readonly CommandDefinition[];
  readonly inspection: CommandKeymapInspection;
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
  const tokens = source.trim().split(/\s+/u);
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
    const normalized = normalizeKeyStroke({ key: parseKeyAlias(sourceKey), modifiers });
    if (!normalized.ok) return normalized;
    sequence.push(normalized.value);
  }
  return success(Object.freeze(sequence));
}

/** Format a parsed sequence for legends, menus, and command-palette rows. */
export function formatKeySequence(sequence: readonly KeyStroke[]): InteractionResult<string> {
  const parsed: KeyStroke[] = [];
  for (const stroke of sequence) {
    const normalized = normalizeKeyStroke(stroke);
    if (!normalized.ok) return normalized;
    parsed.push(normalized.value);
  }
  if (parsed.length === 0 || parsed.length > MAX_COMPOSITE_KEY_LENGTH) {
    return invalidKeymap(
      `between 1 and ${MAX_COMPOSITE_KEY_LENGTH} key strokes`,
      String(parsed.length),
    );
  }
  return success(displayKeySequence(parsed));
}

/**
 * Compile application keymaps atomically. The returned commands are already
 * validated against the same conflict and resource limits used by dispatch.
 */
export function compileKeymap(
  specs: readonly KeymapCommandSpec[],
  options: KeymapCompileOptions = {},
): InteractionResult<CompiledKeymap> {
  if (specs.length > MAX_INTERACTION_COMMANDS) {
    return invalidKeymap(`at most ${MAX_INTERACTION_COMMANDS} commands`, String(specs.length));
  }
  const commands: CommandDefinition[] = [];
  let bindingCount = 0;
  const ids = new Set<string>();
  for (const spec of specs) {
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
    commands.push(
      Object.freeze({
        ...spec,
        keyboardRoutes: Object.freeze(keyboardRoutes),
      }),
    );
  }
  const registry = new CommandRegistry(options);
  const replaced = registry.replace(commands);
  if (!replaced.ok) return replaced;
  return success(
    Object.freeze({
      commands: registry.list(),
      inspection: registry.inspect(),
    }),
  );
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
      [typeof received === "string" ? received : String(received)],
      "use a bounded key sequence such as ctrl+x ctrl+s",
    ),
  );
}
