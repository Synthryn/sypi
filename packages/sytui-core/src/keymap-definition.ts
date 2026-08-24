import { normalizeKeyStroke } from "./interaction-commands.ts";
import {
  MAX_KEYMAP_SOURCE_LENGTH,
  compileKeymap,
  formatKeySequence,
  parseKeySequence,
  type CompiledKeymap,
  type KeymapCompileOptions,
  type KeymapInput,
} from "./interaction-keymap-authoring.ts";
import {
  errorRecord,
  failure,
  MAX_COMPOSITE_KEY_LENGTH,
  success,
  type InteractionResult,
  type KeyStroke,
} from "./interaction-shared.ts";

/** A human route or already-normalized stroke sequence accepted by the formatter. */
export type KeySequenceInput = string | readonly KeyStroke[];

/**
 * The immutable, adapter-independent representation of one authored route.
 * `signature` is the stable wire form used by command inspection; `display` is
 * intended for legends and command palettes.
 */
export interface CanonicalKeySequence {
  readonly input: string;
  readonly signature: string;
  readonly display: string;
  readonly sequence: readonly KeyStroke[];
}

/**
 * Normalize one human route without allowing a host or UI package to invent
 * alternate parsing rules. The returned signature is suitable for diagnostics
 * and comparison, while display is safe to place in a visible legend.
 */
export function formatCanonicalKeySequence(
  input: KeySequenceInput,
): InteractionResult<CanonicalKeySequence> {
  const parsed =
    typeof input === "string" ? parseKeySequence(input) : normalizeStrokeSequence(input);
  if (!parsed.ok) return parsed;
  const sequence = parsed.value;
  const display = formatKeySequence(sequence);
  if (!display.ok) return display;
  return success(
    Object.freeze({
      input: typeof input === "string" ? input : display.value,
      signature: sequenceSignature(sequence),
      display: display.value,
      sequence,
    }),
  );
}

/**
 * Define a complete keymap through the same atomic registry and inspection
 * boundary used by dispatch. Invalid routes and equal-precedence conflicts
 * never produce a partially usable command set.
 */
export function defineKeymap(
  input: KeymapInput,
  options: KeymapCompileOptions = {},
): InteractionResult<CompiledKeymap> {
  return compileKeymap(input, options);
}

function normalizeStrokeSequence(
  input: readonly KeyStroke[],
): InteractionResult<readonly KeyStroke[]> {
  if (!Array.isArray(input)) {
    return invalidSequence("an array of key strokes", typeof input);
  }
  if (input.length === 0 || input.length > MAX_COMPOSITE_KEY_LENGTH) {
    return invalidSequence(
      `between 1 and ${MAX_COMPOSITE_KEY_LENGTH} key strokes`,
      String(input.length),
    );
  }
  const sequence: KeyStroke[] = [];
  for (const stroke of input) {
    if (!isSafeKeyStroke(stroke))
      return invalidSequence("well-formed key stroke objects", "object");
    const normalized = normalizeKeyStroke(stroke);
    if (!normalized.ok) return normalized;
    sequence.push(normalized.value);
  }
  return success(Object.freeze(sequence));
}

function isSafeKeyStroke(value: unknown): value is KeyStroke {
  if (value === null || typeof value !== "object" || !("key" in value)) return false;
  if (typeof value.key !== "string") return false;
  if (!("modifiers" in value) || value.modifiers === undefined) return true;
  return (
    Array.isArray(value.modifiers) &&
    value.modifiers.every((modifier: unknown) => typeof modifier === "string")
  );
}

function sequenceSignature(sequence: readonly KeyStroke[]): string {
  return sequence
    .map((stroke) => {
      const modifiers = stroke.modifiers ?? [];
      return `${modifiers.join("+")}${modifiers.length > 0 ? "+" : ""}${stroke.key}`;
    })
    .join(">");
}

function invalidSequence(expected: string, received: string): InteractionResult<never> {
  return failure(
    errorRecord(
      "interaction-command-invalid",
      "interaction.keymap.canonicalize",
      [expected, `at most ${MAX_KEYMAP_SOURCE_LENGTH} source characters`],
      [received.slice(0, MAX_KEYMAP_SOURCE_LENGTH)],
      "use a bounded route such as ctrl+x or g g",
    ),
  );
}
