import type {
  InputParserFeedResult,
  InputParserRemainderChunk,
  InputParserRemainderContinuation,
} from "./input-parser-types.ts";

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

export function toInputRemainder(input: Uint8Array | string): InputRemainder {
  if (input instanceof Uint8Array) return input;
  return stringRemainder(input, 0, new Uint8Array());
}

export function prependInputBytes(prefix: Uint8Array, suffix: InputRemainder): InputRemainder {
  if (prefix.byteLength === 0) return suffix;
  const ownedPrefix = ownByteView(prefix);
  if (isInputRemainderEmpty(suffix)) return ownedPrefix;
  const parts: InputRemainder[] = [ownedPrefix];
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
  const output = new Uint8Array(boundedRemainderByteLength(input, maxBytes));
  const parts: InputRemainder[] = [];
  appendRemainderParts(parts, input);
  let partIndex = 0;
  let current: InputRemainder | undefined = parts[partIndex];
  let written = 0;
  while (current !== undefined && written < output.byteLength) {
    if (current instanceof Uint8Array) {
      const amount = Math.min(current.byteLength, output.byteLength - written);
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
    bytes: output,
    remainder: remainderFromParts(remainderParts),
  });
}

export function createInputRemainderChunk(
  input: InputRemainder,
  maxBytes: number,
): InputParserRemainderChunk {
  const taken = takeInputBytes(input, maxBytes);
  return Object.freeze({
    bytes: taken.bytes,
    continuation: createInputRemainderContinuation(taken.remainder, maxBytes),
  });
}

export function createInputRemainderContinuation(
  input: InputRemainder,
  maxBytes: number,
): InputParserRemainderContinuation | null {
  if (isInputRemainderEmpty(input)) return null;
  let cached: InputParserRemainderChunk | undefined;
  return Object.freeze({
    next: (): InputParserRemainderChunk => {
      cached ??= createInputRemainderChunk(input, maxBytes);
      return cached;
    },
  });
}

export function exposeInputRemainder(
  input: InputRemainder,
  maxBytes: number,
): Readonly<{
  readonly remainder: Uint8Array;
  readonly continuation: InputParserRemainderContinuation | null;
}> {
  const chunk = createInputRemainderChunk(input, maxBytes);
  return Object.freeze({ remainder: chunk.bytes, continuation: chunk.continuation });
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

function ownByteView(input: Uint8Array): Uint8Array {
  if (input.byteOffset === 0 && input.byteLength === input.buffer.byteLength) return input;
  return input.slice();
}

function boundedRemainderByteLength(input: InputRemainder, maxBytes: number): number {
  if (maxBytes === 0) return 0;
  if (input instanceof Uint8Array) return Math.min(input.byteLength, maxBytes);
  if (input.kind === "string") {
    const pendingBytes = Math.min(input.pendingBytes.byteLength, maxBytes);
    if (pendingBytes === maxBytes) return maxBytes;
    return (
      pendingBytes + boundedStringByteLength(input.source, input.offset, maxBytes - pendingBytes)
    );
  }

  let total = 0;
  for (const part of input.parts) {
    total += boundedRemainderByteLength(part, maxBytes - total);
    if (total === maxBytes) return maxBytes;
  }
  return total;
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
    bytes = boundedAdd(bytes, scalarByteLength(scalar.codePoint));
    offset = scalar.nextOffset;
  }
  return bytes;
}

function boundedStringByteLength(source: string, start: number, maxBytes: number): number {
  let offset = start;
  let bytes = 0;
  while (offset < source.length) {
    const scalar = stringScalarAt(source, offset);
    const byteLength = scalarByteLength(scalar.codePoint);
    if (byteLength > maxBytes - bytes) return maxBytes;
    bytes += byteLength;
    offset = scalar.nextOffset;
  }
  return bytes;
}

function scalarByteLength(codePoint: number): number {
  return codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
}

function boundedAdd(current: number, increment: number): number {
  return Math.min(Number.MAX_SAFE_INTEGER, current + increment);
}
