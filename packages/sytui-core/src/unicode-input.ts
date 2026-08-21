import type { DecodeResult, DecodedUnit, UnicodeTextInput } from "./unicode-types.ts";

export type UnicodeFailureCode =
  | "SYTUI_UNICODE_INVALID_INPUT"
  | "SYTUI_UNICODE_LIMIT_EXCEEDED"
  | "SYTUI_UNICODE_UNSAFE_NUMBER";

export class UnicodeInputError extends Error {
  readonly code: UnicodeFailureCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: UnicodeFailureCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "UnicodeInputError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

export function decodeInput(input: UnicodeTextInput): DecodeResult {
  return input instanceof Uint8Array ? decodeUtf8(input) : decodeString(input);
}

function decodeString(input: string): DecodeResult {
  const units: DecodedUnit[] = [];
  const malformed: { start: number; end: number }[] = [];
  for (let index = 0; index < input.length;) {
    const start = index;
    const first = input.charCodeAt(index);
    if (first >= 0xd800 && first <= 0xdbff) {
      const next = input.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        const codePoint = 0x10000 + ((first - 0xd800) << 10) + (next - 0xdc00);
        units.push({
          codePoint,
          text: String.fromCodePoint(codePoint),
          sourceStart: start,
          sourceEnd: index + 2,
          replacement: false,
        });
        index += 2;
        continue;
      }
    }
    if (first >= 0xd800 && first <= 0xdfff) {
      units.push({
        codePoint: 0xfffd,
        text: "�",
        sourceStart: start,
        sourceEnd: index + 1,
        replacement: true,
      });
      malformed.push({ start, end: index + 1 });
      index += 1;
      continue;
    }
    units.push({
      codePoint: first,
      text: String.fromCodePoint(first),
      sourceStart: start,
      sourceEnd: index + 1,
      replacement: false,
    });
    index += 1;
  }
  return { units, sourceLength: input.length, malformed };
}

function decodeUtf8(input: Uint8Array): DecodeResult {
  const units: DecodedUnit[] = [];
  const malformed: { start: number; end: number }[] = [];
  for (let index = 0; index < input.length;) {
    const start = index;
    const first = input[index];
    if (first === undefined) break;
    if (first <= 0x7f) {
      units.push({
        codePoint: first,
        text: String.fromCodePoint(first),
        sourceStart: start,
        sourceEnd: index + 1,
        replacement: false,
      });
      index += 1;
      continue;
    }
    const length = utf8Length(first);
    if (length === 0 || index + length > input.length) {
      units.push(replacementUnit(start, index + 1));
      malformed.push({ start, end: index + 1 });
      index += 1;
      continue;
    }
    let codePoint = first & ((1 << (8 - length - 1)) - 1);
    let valid = true;
    for (let offset = 1; offset < length; offset += 1) {
      const byte = input[index + offset];
      if (byte === undefined || (byte & 0xc0) !== 0x80) {
        valid = false;
        break;
      }
      codePoint = (codePoint << 6) | (byte & 0x3f);
    }
    if (
      !valid ||
      (length === 2 && codePoint < 0x80) ||
      (length === 3 && codePoint < 0x800) ||
      (length === 4 && codePoint < 0x10000) ||
      codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
      units.push(replacementUnit(start, index + 1));
      malformed.push({ start, end: index + 1 });
      index += 1;
      continue;
    }
    units.push({
      codePoint,
      text: String.fromCodePoint(codePoint),
      sourceStart: start,
      sourceEnd: index + length,
      replacement: false,
    });
    index += length;
  }
  return { units, sourceLength: input.length, malformed };
}

function utf8Length(first: number): 0 | 2 | 3 | 4 {
  if (first >= 0xc2 && first <= 0xdf) return 2;
  if (first >= 0xe0 && first <= 0xef) return 3;
  if (first >= 0xf0 && first <= 0xf4) return 4;
  return 0;
}

function replacementUnit(start: number, end: number): DecodedUnit {
  return { codePoint: 0xfffd, text: "�", sourceStart: start, sourceEnd: end, replacement: true };
}
