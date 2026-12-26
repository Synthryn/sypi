/** Local qualification bounds, not supported public wire defaults. */
export const MAX_CONTROL_FRAME_BYTES = 1_048_576;
export const MAX_CONTROL_NESTING = 64;

export interface ControlObject {
  readonly [name: string]: ControlValue | undefined;
}

export type ControlValue =
  | null
  | boolean
  | number
  | string
  | readonly ControlValue[]
  | ControlObject;

export interface ParsedControlFrame {
  readonly value: ControlValue;
  /** Canonical JSON of `value`, for comparing frames; not a digest. */
  readonly logicalIdentity: string;
}

function invalidFrame(): never {
  throw new SyntaxError("invalid control frame");
}

function hasWellFormedUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++index);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

export function isControlArray(value: ControlValue): value is readonly ControlValue[] {
  return Array.isArray(value);
}

function canonicalJson(value: ControlValue): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (isControlArray(value)) return `[${value.map(canonicalJson).join(",")}]`;

  const fields = Object.keys(value)
    .toSorted()
    .map((name) => {
      const field = value[name];
      if (field === undefined) return invalidFrame();
      return `${JSON.stringify(name)}:${canonicalJson(field)}`;
    });
  return `{${fields.join(",")}}`;
}

/** Parse one LF-delimited control value; callers own method-schema and authority checks. */
export function parseControlValue(
  input: Uint8Array,
  maxBytes = MAX_CONTROL_FRAME_BYTES,
  /** A file on disk, not a wire line: it may be indented. Every other strictness stays. */
  document = false,
): ControlValue {
  if (
    input.byteLength === 0 ||
    input.byteLength > maxBytes ||
    input[input.byteLength - 1] !== 0x0a
  ) {
    return invalidFrame();
  }

  const frame = input.slice();
  if (frame[frame.length - 1] !== 0x0a) return invalidFrame();
  let contentEnd = frame.length - 1;
  if (frame[contentEnd - 1] === 0x0d) contentEnd--;
  for (let index = 0; index < contentEnd; index++) {
    if (!document && (frame[index] === 0x0a || frame[index] === 0x0d)) return invalidFrame();
  }

  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      frame.subarray(0, contentEnd),
    );
  } catch {
    return invalidFrame();
  }

  let offset = 0;
  const space: readonly number[] = document ? [0x20, 0x09, 0x0a, 0x0d] : [0x20, 0x09];
  const skipWhitespace = () => {
    for (let code = source.charCodeAt(offset); space.includes(code);)
      code = source.charCodeAt(++offset);
  };
  // A run of ordinary characters is skipped natively; only quotes, escapes and controls stop it.
  // oxlint-disable-next-line no-control-regex -- the controls are what ends a run
  const plainRun = /[^"\\\u0000-\u001f]*/y;
  const readString = (): string => {
    const start = offset++;
    let escaped = false;
    while (offset < source.length) {
      plainRun.lastIndex = offset;
      plainRun.exec(source);
      offset = plainRun.lastIndex;
      if (offset >= source.length) break;
      const code = source.charCodeAt(offset++);
      if (code === 0x22) {
        let value: unknown;
        try {
          value = escaped
            ? JSON.parse(source.slice(start, offset))
            : source.slice(start + 1, offset - 1);
        } catch {
          return invalidFrame();
        }
        if (typeof value !== "string" || !hasWellFormedUnicode(value)) return invalidFrame();
        return value;
      }
      if (code < 0x20) return invalidFrame();
      if (code === 0x5c) {
        escaped = true;
        const escape = source.charCodeAt(offset++);
        if (escape === 0x75) {
          for (let digit = 0; digit < 4; digit++) {
            const hex = source.charCodeAt(offset++);
            if (!(
              (hex >= 0x30 && hex <= 0x39) ||
              (hex >= 0x41 && hex <= 0x46) ||
              (hex >= 0x61 && hex <= 0x66)
            )) {
              return invalidFrame();
            }
          }
        } else if (!'"\\/bfnrt'.includes(String.fromCharCode(escape))) {
          return invalidFrame();
        }
      }
    }
    return invalidFrame();
  };

  const numberPattern = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/uy;
  const readValue = (depth: number): ControlValue => {
    skipWhitespace();
    const token = source[offset];
    if (token === '"') return readString();
    if (token === "{" || token === "[") {
      if (depth >= MAX_CONTROL_NESTING) return invalidFrame();
      offset++;
      if (token === "[") {
        const values: ControlValue[] = [];
        skipWhitespace();
        if (source[offset] === "]") {
          offset++;
          return values;
        }
        while (true) {
          values.push(readValue(depth + 1));
          skipWhitespace();
          if (source[offset] === "]") {
            offset++;
            return values;
          }
          if (source[offset++] !== ",") return invalidFrame();
        }
      }

      const value: Record<string, ControlValue> = Object.create(null);
      const names = new Set<string>();
      skipWhitespace();
      if (source[offset] === "}") {
        offset++;
        return value;
      }
      while (true) {
        skipWhitespace();
        if (source[offset] !== '"') return invalidFrame();
        const name = readString();
        if (names.has(name)) return invalidFrame();
        names.add(name);
        skipWhitespace();
        if (source[offset++] !== ":") return invalidFrame();
        value[name] = readValue(depth + 1);
        skipWhitespace();
        if (source[offset] === "}") {
          offset++;
          return value;
        }
        if (source[offset++] !== ",") return invalidFrame();
      }
    }
    if (source.startsWith("true", offset)) {
      offset += 4;
      return true;
    }
    if (source.startsWith("false", offset)) {
      offset += 5;
      return false;
    }
    if (source.startsWith("null", offset)) {
      offset += 4;
      return null;
    }
    if (token === "-" || (token !== undefined && token >= "0" && token <= "9")) {
      numberPattern.lastIndex = offset;
      const match = numberPattern.exec(source);
      if (!match) return invalidFrame();
      offset = numberPattern.lastIndex;
      const value = Number(match[0]);
      // A rounded integer would silently change a control field.
      if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
        return invalidFrame();
      }
      return value;
    }
    return invalidFrame();
  };

  const value = readValue(0);
  skipWhitespace();
  if (offset !== source.length) return invalidFrame();
  return value;
}

/** Parse a bounded value and compute its canonical comparison identity. */
export function parseControlFrame(
  input: Uint8Array,
  maxBytes = MAX_CONTROL_FRAME_BYTES,
): ParsedControlFrame {
  const value = parseControlValue(input, maxBytes);
  return { value, logicalIdentity: canonicalJson(value) };
}

/** Invoke the caller only after the complete bounded value and identity are validated. */
export function dispatchControlFrame<T>(
  frame: Uint8Array,
  dispatch: (value: ControlValue, logicalIdentity: string) => T,
): T {
  const { value, logicalIdentity } = parseControlFrame(frame);
  return dispatch(value, logicalIdentity);
}
