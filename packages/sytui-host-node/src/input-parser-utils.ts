import {
  DEFAULT_INPUT_PARSER_LIMITS,
  InputParserConfigurationError,
  type InputMouseButton,
  type InputKeyEventType,
  type InputModifier,
  type InputParserFeedResult,
  type InputParserLimits,
} from "./input-parser-types.ts";

export type CsiParameter = readonly (number | null)[];

export interface ParsedCsi {
  readonly privateMarker: string | null;
  readonly parameters: readonly (number | null)[];
  readonly subparameters: readonly CsiParameter[];
  readonly valid: boolean;
}

export interface MouseData {
  readonly code: number;
  readonly column: number;
  readonly row: number;
}

export interface ParsedKey {
  readonly key: string;
  readonly modifiers: readonly InputModifier[];
  readonly eventType?: Exclude<InputKeyEventType, "press">;
  readonly shiftedKey?: string;
  readonly baseLayoutKey?: string;
  readonly text?: string;
}

export interface ParsedCsiModifiers {
  readonly modifiers: readonly InputModifier[];
  readonly eventType: InputKeyEventType;
}

export interface InputStringRemainder {
  readonly kind: "string";
  readonly source: string;
  readonly offset: number;
  readonly pendingBytes: Uint8Array;
}

export interface InputRemainderSequence {
  readonly kind: "sequence";
  readonly parts: readonly InputRemainder[];
}

export type InputRemainder = Uint8Array | InputStringRemainder | InputRemainderSequence;

export const INPUT_REMAINDER = Symbol("sytui.input-remainder");

export type InputRemainderCarrier = {
  readonly [INPUT_REMAINDER]?: InputRemainder;
};

type MutableLimits = { -readonly [Key in keyof InputParserLimits]: InputParserLimits[Key] };

export const ESC = 0x1b;
const CSI = 0x5b;
const MAX_ROUTE_GENERATION_LENGTH = 64;
const MAX_COORDINATE = 1_000_000;
const MAX_CODEPOINT = 0x10ffff;
const UNSUPPORTED_MODIFIER_BITS = 16 | 64 | 128;
export const PASTE_START = [ESC, CSI, 0x32, 0x30, 0x30, 0x7e] as const;
export const PASTE_END = [ESC, CSI, 0x32, 0x30, 0x31, 0x7e] as const;

const INPUT_LIMIT_KEYS = [
  "maxInputBytes",
  "maxEventsPerFeed",
  "maxSequenceBytes",
  "maxCsiBytes",
  "maxOscBytes",
  "maxDcsBytes",
  "maxApcBytes",
  "maxPasteBytes",
  "maxTextBytes",
  "maxUtf8Bytes",
  "sequenceTimeoutMs",
] as const satisfies readonly (keyof InputParserLimits)[];

export function normalizeLimits(
  overrides: Readonly<Partial<InputParserLimits>>,
): Readonly<InputParserLimits> {
  const limits: MutableLimits = { ...DEFAULT_INPUT_PARSER_LIMITS };
  for (const key of INPUT_LIMIT_KEYS) {
    const value = overrides[key];
    if (value !== undefined) limits[key] = value;
  }
  for (const [key, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new InputParserConfigurationError(`${key} must be a positive safe integer`);
    }
  }
  if (limits.maxEventsPerFeed < 2) {
    throw new InputParserConfigurationError("maxEventsPerFeed must leave room for a limit error");
  }
  if (limits.maxUtf8Bytes !== 4) {
    throw new InputParserConfigurationError("maxUtf8Bytes must remain 4 for Unicode scalar values");
  }
  if (limits.maxInputBytes > 4_194_304 || limits.maxPasteBytes > 4_194_304) {
    throw new InputParserConfigurationError(
      "input and paste limits exceed the hard safety ceiling",
    );
  }
  return Object.freeze(limits);
}

export function validateRouteGeneration(value: string): string {
  if (value.length === 0 || value.length > MAX_ROUTE_GENERATION_LENGTH) {
    throw new InputParserConfigurationError("route generation must be bounded and non-empty");
  }
  return value;
}

export function toInputRemainder(input: Uint8Array | string): InputRemainder {
  if (input instanceof Uint8Array) return input;
  return stringRemainder(input, 0, new Uint8Array());
}

export function prependInputBytes(prefix: Uint8Array, suffix: InputRemainder): InputRemainder {
  if (prefix.byteLength === 0) return suffix;
  if (isInputRemainderEmpty(suffix)) return prefix;
  const parts: InputRemainder[] = [prefix];
  appendRemainderParts(parts, suffix);
  return Object.freeze({ kind: "sequence" as const, parts: Object.freeze(parts) });
}

export function isInputRemainderEmpty(input: InputRemainder): boolean {
  if (input instanceof Uint8Array) return input.byteLength === 0;
  if (input.kind === "string") {
    return input.offset >= input.source.length && input.pendingBytes.byteLength === 0;
  }
  return input.parts.every(isInputRemainderEmpty);
}

export function inputRemainderByteLength(input: InputRemainder): number {
  if (input instanceof Uint8Array) return input.byteLength;
  if (input.kind === "string") {
    return boundedAdd(input.pendingBytes.byteLength, stringByteLength(input.source, input.offset));
  }
  return input.parts.reduce((total, part) => boundedAdd(total, inputRemainderByteLength(part)), 0);
}

export function takeInputBytes(
  input: InputRemainder,
  maxBytes: number,
): Readonly<{ readonly bytes: Uint8Array; readonly remainder: InputRemainder }> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new RangeError("maxBytes must be a non-negative safe integer");
  }
  if (maxBytes === 0 || isInputRemainderEmpty(input)) {
    return Object.freeze({ bytes: new Uint8Array(), remainder: input });
  }
  const output = new Uint8Array(maxBytes);
  const parts: InputRemainder[] = [];
  appendRemainderParts(parts, input);
  let partIndex = 0;
  let current: InputRemainder | undefined = parts[partIndex];
  let written = 0;
  while (current !== undefined && written < maxBytes) {
    if (current instanceof Uint8Array) {
      const amount = Math.min(current.byteLength, maxBytes - written);
      output.set(current.subarray(0, amount), written);
      written += amount;
      current = amount === current.byteLength ? undefined : current.subarray(amount);
    } else if (current.kind === "string") {
      const consumed = copyStringBytes(current, output, written);
      written += consumed.written;
      current = consumed.remainder;
    } else {
      throw new Error("input remainder sequence was not flattened");
    }
    if (current === undefined) {
      partIndex += 1;
      current = parts[partIndex];
    }
  }
  const remainderParts: InputRemainder[] = [];
  if (current !== undefined) remainderParts.push(current);
  for (let index = partIndex + (current === undefined ? 0 : 1); index < parts.length; index += 1) {
    const part = parts[index];
    if (part !== undefined) remainderParts.push(part);
  }
  return Object.freeze({
    bytes: output.subarray(0, written),
    remainder: remainderFromParts(remainderParts),
  });
}

export function materializeInputRemainder(input: InputRemainder): Uint8Array {
  const length = inputRemainderByteLength(input);
  if (length === 0) return new Uint8Array();
  return takeInputBytes(input, length).bytes.slice();
}

export function inputRemainderOf(result: InputParserFeedResult): InputRemainder {
  const carrier = result as InputParserFeedResult & InputRemainderCarrier;
  return carrier[INPUT_REMAINDER] ?? result.remainder;
}

function stringRemainder(
  source: string,
  offset: number,
  pendingBytes: Uint8Array,
): InputStringRemainder {
  return Object.freeze({ kind: "string" as const, source, offset, pendingBytes });
}

function appendRemainderParts(target: InputRemainder[], input: InputRemainder): void {
  if (input instanceof Uint8Array) {
    if (input.byteLength > 0) target.push(input);
    return;
  }
  if (input.kind === "string") {
    if (!isInputRemainderEmpty(input)) target.push(input);
    return;
  }
  for (const part of input.parts) appendRemainderParts(target, part);
}

function remainderFromParts(parts: readonly InputRemainder[]): InputRemainder {
  if (parts.length === 0) return new Uint8Array();
  if (parts.length === 1) {
    const only = parts[0];
    if (only !== undefined) return only;
  }
  return Object.freeze({ kind: "sequence" as const, parts: Object.freeze([...parts]) });
}

function copyStringBytes(
  input: InputStringRemainder,
  output: Uint8Array,
  outputOffset: number,
): Readonly<{ readonly written: number; readonly remainder: InputRemainder }> {
  let written = 0;
  let pendingOffset = 0;
  if (input.pendingBytes.byteLength > 0) {
    const amount = Math.min(input.pendingBytes.byteLength, output.byteLength - outputOffset);
    output.set(input.pendingBytes.subarray(0, amount), outputOffset);
    written += amount;
    pendingOffset = amount;
    if (pendingOffset < input.pendingBytes.byteLength) {
      return Object.freeze({
        written,
        remainder: stringRemainder(
          input.source,
          input.offset,
          input.pendingBytes.subarray(pendingOffset),
        ),
      });
    }
  }

  let offset = input.offset;
  const scratch = new Uint8Array(4);
  while (offset < input.source.length && outputOffset + written < output.byteLength) {
    const scalar = stringScalarAt(input.source, offset);
    const byteLength = encodeScalar(scalar.codePoint, scratch);
    const amount = Math.min(byteLength, output.byteLength - outputOffset - written);
    output.set(scratch.subarray(0, amount), outputOffset + written);
    written += amount;
    if (amount < byteLength) {
      return Object.freeze({
        written,
        remainder: stringRemainder(
          input.source,
          scalar.nextOffset,
          scratch.slice(amount, byteLength),
        ),
      });
    }
    offset = scalar.nextOffset;
  }
  return Object.freeze({
    written,
    remainder:
      offset < input.source.length
        ? stringRemainder(input.source, offset, new Uint8Array())
        : new Uint8Array(),
  });
}

function stringScalarAt(
  source: string,
  offset: number,
): Readonly<{ readonly codePoint: number; readonly nextOffset: number }> {
  const first = source.charCodeAt(offset);
  if (first >= 0xd800 && first <= 0xdbff) {
    const second = source.charCodeAt(offset + 1);
    if (second >= 0xdc00 && second <= 0xdfff) {
      return Object.freeze({
        codePoint: 0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00),
        nextOffset: offset + 2,
      });
    }
    return Object.freeze({ codePoint: 0xfffd, nextOffset: offset + 1 });
  }
  if (first >= 0xdc00 && first <= 0xdfff) {
    return Object.freeze({ codePoint: 0xfffd, nextOffset: offset + 1 });
  }
  return Object.freeze({ codePoint: first, nextOffset: offset + 1 });
}

function encodeScalar(codePoint: number, output: Uint8Array): number {
  if (codePoint <= 0x7f) {
    output[0] = codePoint;
    return 1;
  }
  if (codePoint <= 0x7ff) {
    output[0] = 0xc0 | (codePoint >> 6);
    output[1] = 0x80 | (codePoint & 0x3f);
    return 2;
  }
  if (codePoint <= 0xffff) {
    output[0] = 0xe0 | (codePoint >> 12);
    output[1] = 0x80 | ((codePoint >> 6) & 0x3f);
    output[2] = 0x80 | (codePoint & 0x3f);
    return 3;
  }
  output[0] = 0xf0 | (codePoint >> 18);
  output[1] = 0x80 | ((codePoint >> 12) & 0x3f);
  output[2] = 0x80 | ((codePoint >> 6) & 0x3f);
  output[3] = 0x80 | (codePoint & 0x3f);
  return 4;
}

function stringByteLength(source: string, start: number): number {
  let offset = start;
  let bytes = 0;
  while (offset < source.length) {
    const scalar = stringScalarAt(source, offset);
    bytes = boundedAdd(
      bytes,
      scalar.codePoint <= 0x7f
        ? 1
        : scalar.codePoint <= 0x7ff
          ? 2
          : scalar.codePoint <= 0xffff
            ? 3
            : 4,
    );
    offset = scalar.nextOffset;
  }
  return bytes;
}

export function boundedAdd(current: number, increment: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, current + increment);
}

export function isDimension(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0 && value <= MAX_COORDINATE;
}

export function isUtf8Continuation(byte: number): boolean {
  return byte >= 0x80 && byte <= 0xbf;
}

export function utf8ExpectedLength(byte: number): number {
  if (byte >= 0xc2 && byte <= 0xdf) return 2;
  if (byte >= 0xe0 && byte <= 0xef) return 3;
  if (byte >= 0xf0 && byte <= 0xf4) return 4;
  return 0;
}

export function decodeUtf8(bytes: readonly number[]): string | null {
  let output = "";
  for (let index = 0; index < bytes.length; index += 1) {
    const first = bytes[index];
    if (first === undefined) return null;
    const length = utf8ExpectedLength(first);
    if (length === 0) {
      if (first < 0x80) {
        output += String.fromCharCode(first);
        continue;
      }
      return null;
    }
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    const fourth = bytes[index + 3];
    if (second === undefined || !isUtf8Continuation(second)) return null;
    if (length >= 3 && (third === undefined || !isUtf8Continuation(third))) return null;
    if (length === 4 && (fourth === undefined || !isUtf8Continuation(fourth))) return null;
    const thirdByte = third ?? 0;
    const fourthByte = fourth ?? 0;
    const codePoint =
      length === 2
        ? ((first & 0x1f) << 6) | (second & 0x3f)
        : length === 3
          ? ((first & 0x0f) << 12) | ((second & 0x3f) << 6) | (thirdByte & 0x3f)
          : ((first & 0x07) << 18) |
            ((second & 0x3f) << 12) |
            ((thirdByte & 0x3f) << 6) |
            (fourthByte & 0x3f);
    if (
      (length === 2 && codePoint < 0x80) ||
      (length === 3 && codePoint < 0x800) ||
      (length === 4 && codePoint < 0x10000) ||
      codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff)
    ) {
      return null;
    }
    output += String.fromCodePoint(codePoint);
    index += length - 1;
  }
  return output;
}

export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0;
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
  }
  return bytes;
}

export function safePayload(bytes: readonly number[]): string {
  let output = "";
  for (const byte of bytes) {
    if (byte >= 0x20 && byte <= 0x7e && byte !== ESC) output += String.fromCharCode(byte);
    else if (byte === 0x09) output += "\\t";
    else output += `\\x${byte.toString(16).padStart(2, "0")}`;
  }
  return output;
}

export function sameBytes(left: readonly number[], right: readonly number[]): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < right.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export function isPrefix(candidate: readonly number[], pattern: readonly number[]): boolean {
  if (candidate.length > pattern.length) return false;
  for (let index = 0; index < candidate.length; index += 1) {
    if (candidate[index] !== pattern[index]) return false;
  }
  return true;
}

export function parseCsi(value: string): ParsedCsi {
  let privateMarker: string | null = null;
  let parameters = value;
  const first = parameters[0];
  if (first === "?" || first === ">" || first === "<" || first === "=") {
    privateMarker = first;
    parameters = parameters.slice(1);
  }
  if (parameters.length === 0) {
    return { privateMarker, parameters: [], subparameters: [], valid: true };
  }
  const parts = parameters.split(";");
  const subparameters: CsiParameter[] = [];
  for (const part of parts) {
    const fields = part.split(":");
    const parsedFields: (number | null)[] = [];
    for (const field of fields) {
      if (field.length === 0) {
        parsedFields.push(null);
        continue;
      }
      let number = 0;
      for (const character of field) {
        if (character < "0" || character > "9") {
          return { privateMarker, parameters: [], subparameters: [], valid: false };
        }
        number = number * 10 + Number(character);
        if (!Number.isSafeInteger(number)) {
          return { privateMarker, parameters: [], subparameters: [], valid: false };
        }
      }
      parsedFields.push(number);
    }
    subparameters.push(parsedFields);
  }
  return {
    privateMarker,
    parameters: subparameters.map((field) => field[0] ?? null),
    subparameters,
    valid: true,
  };
}

export function csiKey(final: string): string | null {
  switch (final) {
    case "A":
      return "up";
    case "B":
      return "down";
    case "C":
      return "right";
    case "D":
      return "left";
    case "H":
      return "home";
    case "F":
      return "end";
    case "Z":
      return "tab";
    default:
      return null;
  }
}

function keyFromCodepoint(code: number): string | null {
  switch (code) {
    case 8:
    case 127:
      return "backspace";
    case 9:
      return "tab";
    case 13:
      return "enter";
    case 27:
      return "escape";
    case 57358:
      return "caps-lock";
    case 57359:
      return "scroll-lock";
    case 57360:
      return "num-lock";
    case 57361:
      return "print-screen";
    case 57362:
      return "pause";
    case 57363:
      return "menu";
    default:
      break;
  }
  if (code >= 57376 && code <= 57398) return `f${code - 57376 + 13}`;
  if (code >= 57399 && code <= 57427) {
    const keypadKeys = [
      "kp-0",
      "kp-1",
      "kp-2",
      "kp-3",
      "kp-4",
      "kp-5",
      "kp-6",
      "kp-7",
      "kp-8",
      "kp-9",
      "kp-decimal",
      "kp-divide",
      "kp-multiply",
      "kp-subtract",
      "kp-add",
      "kp-enter",
      "kp-equal",
      "kp-separator",
      "kp-left",
      "kp-right",
      "kp-up",
      "kp-down",
      "kp-pageup",
      "kp-pagedown",
      "kp-home",
      "kp-end",
      "kp-insert",
      "kp-delete",
      "kp-begin",
    ] as const;
    return keypadKeys[code - 57399] ?? null;
  }
  if (code >= 57428 && code <= 57440) {
    const mediaKeys = [
      "media-play",
      "media-pause",
      "media-play-pause",
      "media-reverse",
      "media-stop",
      "media-fast-forward",
      "media-rewind",
      "media-next",
      "media-previous",
      "media-record",
      "volume-down",
      "volume-up",
      "mute",
    ] as const;
    return mediaKeys[code - 57428] ?? null;
  }
  if (code < 0x20 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null;
  if (code >= 0xe000 && code <= 0xf8ff) return null;
  return String.fromCodePoint(code);
}

function keyFromParameters(parameters: readonly (number | null)[]): ParsedKey | null {
  if (parameters.length < 1 || parameters.length > 3) return null;
  const code = parameters[0];
  const modifierCode = parameters[1] ?? 1;
  if (code === null || modifierCode === null) return null;
  const details = parseModifierField([modifierCode]);
  if (details === null) return null;
  const key = keyFromCodepoint(code);
  if (key === null) return null;
  return {
    key,
    modifiers: details.modifiers,
  };
}

function validCodepoint(value: number | null, allowNull = false): boolean {
  return (
    (allowNull && value === null) ||
    (value !== null &&
      Number.isSafeInteger(value) &&
      value >= 0 &&
      value <= MAX_CODEPOINT &&
      (value < 0xd800 || value > 0xdfff))
  );
}

function validKittyText(field: CsiParameter): boolean {
  if (field.length === 1 && field[0] === null) return true;
  if (field.length === 0 || field.some((value) => !validCodepoint(value))) return false;
  return field.every(
    (value) =>
      value !== null &&
      (value === 0x09 || (value >= 0x20 && value !== 0x7f && (value < 0x80 || value > 0x9f))),
  );
}

function validAlternateKey(value: number | null): boolean {
  return (
    value === null ||
    (validCodepoint(value) && value >= 0x20 && value !== 0x7f && (value < 0x80 || value > 0x9f))
  );
}

function parseModifierField(field: CsiParameter): ParsedCsiModifiers | null {
  if (field.length < 1 || field.length > 2) return null;
  const modifierCode = field[0];
  const eventCode = field.length === 1 ? 1 : field[1];
  if (
    modifierCode === null ||
    modifierCode < 1 ||
    modifierCode > 256 ||
    eventCode === null ||
    (eventCode !== 1 && eventCode !== 2 && eventCode !== 3)
  ) {
    return null;
  }
  const mask = modifierCode - 1;
  if ((mask & UNSUPPORTED_MODIFIER_BITS) !== 0) return null;
  const eventType: InputKeyEventType =
    eventCode === 1 ? "press" : eventCode === 2 ? "repeat" : "release";
  return { modifiers: modifiersFromCode(modifierCode), eventType };
}

export function csiModifiers(
  parameters: readonly (number | null)[],
  subparameters: readonly CsiParameter[] = parameters.map((value) => [value]),
): ParsedCsiModifiers | null {
  const field = subparameters[1];
  if (field === undefined) return { modifiers: Object.freeze([]), eventType: "press" };
  return parseModifierField(field);
}

function kittyModifiers(
  parameters: readonly (number | null)[],
  subparameters: readonly CsiParameter[],
): ParsedCsiModifiers | null {
  const field = subparameters[1];
  if (field !== undefined && field.length === 1 && field[0] === null) {
    return { modifiers: Object.freeze([]), eventType: "press" };
  }
  return csiModifiers(parameters, subparameters);
}

function kittyText(field: CsiParameter): string | null {
  if (!validKittyText(field)) return null;
  if (field.length === 1 && field[0] === null) return "";
  return field.map((value) => String.fromCodePoint(value ?? 0)).join("");
}

/** Decode Kitty's CSI-u grammar, including colon-separated alternates and event type. */
export function kittyKey(
  parameters: readonly (number | null)[],
  subparameters: readonly CsiParameter[] = parameters.map((value) => [value]),
): ParsedKey | null {
  if (subparameters.length < 1 || subparameters.length > 3) return null;
  const keyField = subparameters[0];
  if (keyField === undefined || keyField.length < 1 || keyField.length > 3) return null;
  const code = keyField[0];
  if (code === null || !validCodepoint(code) || code === 0) return null;
  if (keyField.length > 1 && keyField[keyField.length - 1] === null) return null;
  for (const alternate of keyField.slice(1)) {
    if (!validAlternateKey(alternate)) return null;
  }
  const modifierDetails = kittyModifiers(parameters, subparameters);
  if (modifierDetails === null) return null;
  const textField = subparameters[2];
  const text = textField === undefined ? undefined : kittyText(textField);
  if (text === null) return null;
  const key = keyFromCodepoint(code);
  if (key === null) return null;
  return {
    key,
    modifiers: modifierDetails.modifiers,
    ...(modifierDetails.eventType === "press" ? {} : { eventType: modifierDetails.eventType }),
    ...(keyField[1] === undefined || keyField[1] === null
      ? {}
      : { shiftedKey: String.fromCodePoint(keyField[1]) }),
    ...(keyField[2] === undefined || keyField[2] === null
      ? {}
      : { baseLayoutKey: String.fromCodePoint(keyField[2]) }),
    ...(text === undefined ? {} : { text }),
  };
}

/** Decode xterm's CSI 27;modifier;code~ modifyOtherKeys extension. */
export function modifyOtherKeys(
  parameters: readonly (number | null)[],
  subparameters: readonly CsiParameter[] = parameters.map((value) => [value]),
): ParsedKey | null {
  if (
    parameters.length !== 3 ||
    parameters[0] !== 27 ||
    subparameters.length !== 3 ||
    subparameters.some((field) => field.length !== 1)
  ) {
    return null;
  }
  return keyFromParameters([parameters[2] ?? null, parameters[1] ?? null]);
}

export function ss3Key(final: string): string | null {
  switch (final) {
    case "A":
      return "up";
    case "B":
      return "down";
    case "C":
      return "right";
    case "D":
      return "left";
    case "F":
      return "end";
    case "H":
      return "home";
    case "P":
      return "f1";
    case "Q":
      return "f2";
    case "R":
      return "f3";
    case "S":
      return "f4";
    default:
      return null;
  }
}

export function tildeKey(value: number | null): string | null {
  switch (value) {
    case null:
      return null;
    case 1:
    case 7:
      return "home";
    case 2:
      return "insert";
    case 3:
      return "delete";
    case 4:
    case 8:
      return "end";
    case 5:
      return "pageup";
    case 6:
      return "pagedown";
    case 11:
      return "f1";
    case 12:
      return "f2";
    case 13:
      return "f3";
    case 14:
      return "f4";
    case 15:
      return "f5";
    case 17:
      return "f6";
    case 18:
      return "f7";
    case 19:
      return "f8";
    case 20:
      return "f9";
    case 21:
      return "f10";
    case 23:
      return "f11";
    case 24:
      return "f12";
    default:
      return null;
  }
}

export function modifiersFromCsi(
  parameters: readonly (number | null)[],
  subparameters?: readonly CsiParameter[],
): readonly InputModifier[] {
  return csiModifiers(parameters, subparameters)?.modifiers ?? Object.freeze([]);
}

export function modifiersFromCode(code: number | null): readonly InputModifier[] {
  if (code === null || code <= 1) return Object.freeze([]);
  const mask = code - 1;
  const modifiers: InputModifier[] = [];
  if ((mask & 1) !== 0) modifiers.push("shift");
  if ((mask & 2) !== 0) modifiers.push("alt");
  if ((mask & 4) !== 0) modifiers.push("ctrl");
  if ((mask & (8 | 32)) !== 0) modifiers.push("meta");
  return Object.freeze(modifiers);
}

export function parseMouse(parameters: readonly (number | null)[]): MouseData | null {
  if (parameters.length < 3) return null;
  const code = parameters[0];
  const column = parameters[1];
  const row = parameters[2];
  if (code === null || column === null || row === null) return null;
  if (column < 1 || row < 1 || column > MAX_COORDINATE || row > MAX_COORDINATE) return null;
  return { code, column, row };
}

export function mouseModifiers(code: number): readonly InputModifier[] {
  const modifiers: InputModifier[] = [];
  if ((code & 4) !== 0) modifiers.push("shift");
  if ((code & 8) !== 0) modifiers.push("alt");
  if ((code & 16) !== 0) modifiers.push("ctrl");
  return Object.freeze(modifiers);
}

export function mouseButton(code: number): InputMouseButton {
  switch (code) {
    case 0:
      return "primary";
    case 1:
      return "middle";
    case 2:
      return "secondary";
    default:
      return "none";
  }
}
