import type { SytuiInputCompositionPhase } from "./public-types.ts";

const MAX_COMPOSITION_TEXT_LENGTH = 1_048_576;

export interface InputTextCompositionFields {
  readonly composition?: SytuiInputCompositionPhase;
  readonly preedit?: string;
  readonly compositionCursor?: number;
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
}

export function adaptInputTextCompositionFields(
  event: Record<string, unknown>,
  text: string,
): InputTextCompositionFields {
  const composition = optionalField(event, "composition");
  const preedit = optionalField(event, "preedit");
  const resolvedPreedit = preedit === undefined ? undefined : requiredString(preedit, "preedit");
  const resolvedComposition =
    composition === undefined
      ? undefined
      : requiredEnum(composition, ["start", "update", "end", "cancel"] as const, "composition");
  const resolvedCursor = optionalInteger(event, "compositionCursor", "composition cursor");
  const resolvedSelectionStart = optionalInteger(
    event,
    "selectionStart",
    "composition selection start",
  );
  const resolvedSelectionEnd = optionalInteger(event, "selectionEnd", "composition selection end");
  if (resolvedComposition !== undefined) {
    const compositionText = resolvedPreedit ?? text;
    if (
      !isWellFormedUtf16(compositionText) ||
      (resolvedCursor !== undefined && !validCompositionOffset(compositionText, resolvedCursor)) ||
      (resolvedSelectionStart !== undefined &&
        !validCompositionOffset(compositionText, resolvedSelectionStart)) ||
      (resolvedSelectionEnd !== undefined &&
        !validCompositionOffset(compositionText, resolvedSelectionEnd)) ||
      (resolvedSelectionStart !== undefined &&
        resolvedSelectionEnd !== undefined &&
        resolvedSelectionStart > resolvedSelectionEnd)
    ) {
      throw new TypeError("invalid composition caret or selection metadata");
    }
  }
  return Object.freeze({
    ...(resolvedComposition === undefined ? {} : { composition: resolvedComposition }),
    ...(resolvedPreedit === undefined ? {} : { preedit: resolvedPreedit }),
    ...(resolvedCursor === undefined ? {} : { compositionCursor: resolvedCursor }),
    ...(resolvedSelectionStart === undefined ? {} : { selectionStart: resolvedSelectionStart }),
    ...(resolvedSelectionEnd === undefined ? {} : { selectionEnd: resolvedSelectionEnd }),
  });
}

function optionalInteger(
  event: Record<string, unknown>,
  key: string,
  label: string,
): number | undefined {
  const value = optionalField(event, key);
  return value === undefined ? undefined : nonNegativeInteger(value, label);
}

function validCompositionOffset(value: string, offset: number): boolean {
  if (offset > value.length) return false;
  if (offset === 0 || offset === value.length) return true;
  const previous = value.charCodeAt(offset - 1);
  const current = value.charCodeAt(offset);
  return !(previous >= 0xd800 && previous <= 0xdbff && current >= 0xdc00 && current <= 0xdfff);
}

function isWellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      if (index + 1 >= value.length) return false;
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function optionalField(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length > MAX_COMPOSITION_TEXT_LENGTH) {
    throw new TypeError(`invalid ${label}`);
  }
  return value;
}

function nonNegativeInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`invalid ${label}`);
  }
  return value;
}

function requiredEnum<Value extends string>(
  value: unknown,
  allowed: readonly Value[],
  label: string,
): Value {
  if (!isAllowed(value, allowed)) throw new TypeError(`invalid ${label}`);
  return value;
}

function isAllowed<Value extends string>(
  value: unknown,
  allowed: readonly Value[],
): value is Value {
  return allowed.some((candidate) => candidate === value);
}
