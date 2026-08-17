import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  redactedCauseMetadata,
  type ContractErrorCode,
  type ContractResult,
} from "./errors.ts";

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;

export interface JsonObject {
  readonly [key: string]: JsonValue;
}

const MAX_JSON_INPUT_CODE_UNITS = 16_777_216;
const MAX_JSON_DEPTH = 512;
const MAX_JSON_CONTAINER_ENTRIES = 1_048_576;
const MAX_JSON_TRAVERSAL_NODES = 1_048_576;

interface TraversalBudget {
  remainingNodes: number;
}

const JSON_BOUNDARY_FAULTS: WeakSet<object> = new WeakSet();

class JsonBoundaryFault extends Error {
  readonly code: ContractErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: ContractErrorCode, expected: string, received: string, remedy: string) {
    super(expected);
    JSON_BOUNDARY_FAULTS.add(this);
    this.name = "JsonBoundaryFault";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

class StrictJsonParser {
  readonly #text: string;
  #index = 0;

  constructor(text: string) {
    this.#text = text;
  }

  parse(): JsonValue {
    this.#skipWhitespace();
    const value = this.#parseValue(0);
    this.#skipWhitespace();
    if (this.#index !== this.#text.length) this.#malformed("end of JSON input");
    return value;
  }

  #parseValue(depth: number): JsonValue {
    if (depth > MAX_JSON_DEPTH) return this.#limitExceeded();
    const character = this.#text.charAt(this.#index);
    if (character === '"') return this.#parseString();
    if (character === "{") return this.#parseObject(depth);
    if (character === "[") return this.#parseArray(depth);
    if (character === "t") return this.#parseLiteral("true", true);
    if (character === "f") return this.#parseLiteral("false", false);
    if (character === "n") return this.#parseLiteral("null", null);
    if (character === "-" || isDigit(character)) return this.#parseNumber();
    return this.#malformed("a JSON value");
  }

  #parseObject(depth: number): JsonObject {
    this.#index += 1;
    this.#skipWhitespace();
    const output: { [key: string]: JsonValue } = {};
    const keys = new Set<string>();
    if (this.#take("}")) return Object.freeze(output);
    while (true) {
      if (this.#text.charAt(this.#index) !== '"') this.#malformed("a quoted object key");
      const key = this.#parseString();
      if (keys.has(key)) {
        throw new JsonBoundaryFault(
          "SYTUI_BOUNDARY_DUPLICATE_KEY",
          "unique JSON object keys",
          `<duplicate-key:${key.length}>`,
          "remove the duplicate key and send one unambiguous field value",
        );
      }
      keys.add(key);
      this.#skipWhitespace();
      if (!this.#take(":")) this.#malformed("a colon after the object key");
      this.#skipWhitespace();
      const value = this.#parseValue(depth + 1);
      Object.defineProperty(output, key, {
        configurable: false,
        enumerable: true,
        value,
        writable: false,
      });
      this.#skipWhitespace();
      if (this.#take("}")) return Object.freeze(output);
      if (!this.#take(",")) this.#malformed("a comma or closing object brace");
      this.#skipWhitespace();
    }
  }

  #parseArray(depth: number): readonly JsonValue[] {
    this.#index += 1;
    this.#skipWhitespace();
    const output: JsonValue[] = [];
    if (this.#take("]")) return Object.freeze(output);
    while (true) {
      output.push(this.#parseValue(depth + 1));
      this.#skipWhitespace();
      if (this.#take("]")) return Object.freeze(output);
      if (!this.#take(",")) this.#malformed("a comma or closing array bracket");
      this.#skipWhitespace();
    }
  }

  #parseString(): string {
    this.#index += 1;
    let output = "";
    while (this.#index < this.#text.length) {
      const codeUnit = this.#text.charCodeAt(this.#index);
      if (codeUnit === 0x22) {
        this.#index += 1;
        return output;
      }
      if (codeUnit === 0x5c) {
        output += this.#parseEscape();
        continue;
      }
      if (codeUnit < 0x20) this.#malformed("escaped JSON control characters");
      if (isHighSurrogate(codeUnit)) {
        const low = this.#text.charCodeAt(this.#index + 1);
        if (!isLowSurrogate(low)) this.#invalidUnicode();
        output += this.#text.slice(this.#index, this.#index + 2);
        this.#index += 2;
        continue;
      }
      if (isLowSurrogate(codeUnit)) this.#invalidUnicode();
      output += this.#text.charAt(this.#index);
      this.#index += 1;
    }
    return this.#malformed("a closing string quote");
  }

  #parseEscape(): string {
    this.#index += 1;
    const escape = this.#text.charAt(this.#index);
    this.#index += 1;
    switch (escape) {
      case '"':
      case "/":
      case "\\":
        return escape;
      case "b":
        return "\b";
      case "f":
        return "\f";
      case "n":
        return "\n";
      case "r":
        return "\r";
      case "t":
        return "\t";
      case "u":
        return this.#parseUnicodeEscape();
      default:
        return this.#malformed("a valid JSON escape sequence");
    }
  }

  #parseUnicodeEscape(): string {
    const first = this.#parseHexCodeUnit();
    if (isLowSurrogate(first)) return this.#invalidUnicode();
    if (!isHighSurrogate(first)) return String.fromCharCode(first);
    if (this.#text.slice(this.#index, this.#index + 2) !== "\\u") return this.#invalidUnicode();
    this.#index += 2;
    const second = this.#parseHexCodeUnit();
    if (!isLowSurrogate(second)) return this.#invalidUnicode();
    return String.fromCodePoint(0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00));
  }

  #parseHexCodeUnit(): number {
    const value = this.#text.slice(this.#index, this.#index + 4);
    if (!/^[0-9A-Fa-f]{4}$/.test(value)) this.#malformed("four hexadecimal Unicode digits");
    this.#index += 4;
    return Number.parseInt(value, 16);
  }

  #parseNumber(): number {
    const start = this.#index;
    this.#take("-");
    if (this.#take("0")) {
      if (isDigit(this.#text.charAt(this.#index)))
        this.#malformed("no leading zero in a JSON number");
    } else {
      if (!isNonZeroDigit(this.#text.charAt(this.#index))) this.#malformed("a JSON integer part");
      while (isDigit(this.#text.charAt(this.#index))) this.#index += 1;
    }
    if (this.#take(".")) {
      if (!isDigit(this.#text.charAt(this.#index)))
        this.#malformed("a digit after the decimal point");
      while (isDigit(this.#text.charAt(this.#index))) this.#index += 1;
    }
    const exponent = this.#text.charAt(this.#index);
    if (exponent === "e" || exponent === "E") {
      this.#index += 1;
      const sign = this.#text.charAt(this.#index);
      if (sign === "+" || sign === "-") this.#index += 1;
      if (!isDigit(this.#text.charAt(this.#index))) this.#malformed("an exponent digit");
      while (isDigit(this.#text.charAt(this.#index))) this.#index += 1;
    }
    const source = this.#text.slice(start, this.#index);
    const value = Number(source);
    const integerSource = !source.includes(".") && !/[eE]/.test(source);
    const mantissa = source.split(/[eE]/, 1)[0] ?? source;
    if (
      !Number.isFinite(value) ||
      (integerSource && !Number.isSafeInteger(value)) ||
      (value === 0 && /[1-9]/.test(mantissa))
    ) {
      throw new JsonBoundaryFault(
        "SYTUI_BOUNDARY_UNSAFE_NUMBER",
        "a finite JCS number with safe integer projection",
        `<number:${source.length}>`,
        "encode abstract 64-bit values as bounded canonical decimal strings",
      );
    }
    return value;
  }

  #parseLiteral<Value extends JsonValue>(source: string, value: Value): Value {
    if (this.#text.slice(this.#index, this.#index + source.length) !== source) {
      return this.#malformed(`the JSON literal ${source}`);
    }
    this.#index += source.length;
    return value;
  }

  #skipWhitespace(): void {
    while (/^[\t\n\r ]$/.test(this.#text.charAt(this.#index))) this.#index += 1;
  }

  #take(character: string): boolean {
    if (this.#text.charAt(this.#index) !== character) return false;
    this.#index += 1;
    return true;
  }

  #malformed(expected: string): never {
    throw new JsonBoundaryFault(
      "SYTUI_BOUNDARY_MALFORMED_JSON",
      expected,
      `<json-offset:${this.#index}>`,
      "send one complete JSON value that follows RFC 8259 syntax",
    );
  }

  #invalidUnicode(): never {
    throw new JsonBoundaryFault(
      "SYTUI_BOUNDARY_INVALID_UNICODE",
      "Unicode scalar values without unpaired surrogates",
      `<unicode-offset:${this.#index}>`,
      "replace the unpaired surrogate with a valid scalar value or U+FFFD",
    );
  }

  #limitExceeded(): never {
    throw new JsonBoundaryFault(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
      `JSON nesting no deeper than ${MAX_JSON_DEPTH}`,
      `<json-offset:${this.#index}>`,
      "split or flatten the candidate before retrying",
    );
  }
}

export function parseJsonStrict(text: string): ContractResult<JsonValue> {
  if (text.length > MAX_JSON_INPUT_CODE_UNITS) {
    return contractFailure({
      code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
      class: "resource-limit",
      operation: "boundary.parse",
      expected: [`JSON input no longer than ${MAX_JSON_INPUT_CODE_UNITS} UTF-16 code units`],
      received: [`<string:${text.length}>`],
      remedy: "send a bounded complete candidate within the declared message profile",
      context: contractErrorContext(),
    });
  }
  try {
    const parsed = new StrictJsonParser(text).parse();
    return normalizeJsonValue(parsed);
  } catch (cause: unknown) {
    if (isJsonBoundaryFault(cause)) return boundaryFailure(cause, "boundary.parse");
    return contractFailure({
      code: "SYTUI_BOUNDARY_MALFORMED_JSON",
      class: "invalid-input",
      operation: "boundary.parse",
      expected: ["valid JSON input"],
      received: ["<unrecognized-parser-failure>"],
      remedy: "send a complete validated JSON value",
      context: contractErrorContext({ cause: redactedCauseMetadata(cause) }),
    });
  }
}

export function normalizeJsonValue(value: unknown): ContractResult<JsonValue> {
  try {
    return contractSuccess(
      normalizeValue(value, new WeakSet(), "$", 0, {
        remainingNodes: MAX_JSON_TRAVERSAL_NODES,
      }),
    );
  } catch (cause: unknown) {
    if (isJsonBoundaryFault(cause)) return boundaryFailure(cause, "schema.validate");
    return contractFailure({
      code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
      class: "invalid-input",
      operation: "schema.validate",
      expected: ["an acyclic JSON value"],
      received: ["<unrecognized-value-failure>"],
      remedy: "remove executable or non-JSON values before validation",
      context: contractErrorContext({ cause: redactedCauseMetadata(cause) }),
    });
  }
}

export function serializeCanonicalJson(value: JsonValue): string {
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new Error("normalized JSON number did not serialize");
    return serialized;
  }
  if (typeof value === "string") {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new Error("normalized JSON string did not serialize");
    return serialized;
  }
  if (isJsonArray(value)) {
    const entries: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const child = value[index];
      if (child === undefined) throw new Error("normalized JSON array slot is missing");
      entries.push(serializeCanonicalJson(child));
    }
    return `[${entries.join(",")}]`;
  }
  const entries: string[] = [];
  for (const key of sortedUtf16Keys(value)) {
    const child = value[key];
    if (child === undefined) throw new Error("normalized JSON object field is missing");
    entries.push(`${serializeCanonicalJson(key)}:${serializeCanonicalJson(child)}`);
  }
  return `{${entries.join(",")}}`;
}

function normalizeValue(
  value: unknown,
  active: WeakSet<object>,
  path: string,
  depth: number,
  budget: TraversalBudget,
): JsonValue {
  consumeTraversalBudget(budget, path);
  if (depth > MAX_JSON_DEPTH) {
    throw new JsonBoundaryFault(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
      `JSON value nesting no deeper than ${MAX_JSON_DEPTH}`,
      `<value-depth-at:${path}>`,
      "split or flatten the candidate before retrying",
    );
  }
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") {
    assertValidUnicode(value, path);
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw new JsonBoundaryFault(
        "SYTUI_BOUNDARY_UNSAFE_NUMBER",
        "a finite JCS number with safe integer projection",
        `<number-at:${path}>`,
        "encode abstract 64-bit values as bounded canonical decimal strings",
      );
    }
    return value;
  }
  if (typeof value !== "object") return malformedValue(path);
  if (active.has(value)) {
    throw new JsonBoundaryFault(
      "SYTUI_BOUNDARY_CYCLE",
      "an acyclic JSON value",
      `<cycle-at:${path}>`,
      "replace object cycles with explicit decimal-string references",
    );
  }
  const arrayValue = Array.isArray(value);
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null && !arrayValue) {
    return malformedValue(path);
  }
  active.add(value);
  try {
    if (arrayValue) {
      return normalizeArray(value, active, path, depth, budget);
    }
    const output: { [key: string]: JsonValue } = {};
    const keys = Reflect.ownKeys(value);
    if (keys.length > MAX_JSON_CONTAINER_ENTRIES) return traversalLimit(path);
    for (const key of keys) {
      if (typeof key !== "string") return malformedValue(path);
      assertValidUnicode(key, `${path}.<key>`);
      const childPath = appendObjectPath(path, key);
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        descriptor === undefined ||
        !descriptor.enumerable ||
        !("value" in descriptor) ||
        descriptor.get !== undefined ||
        descriptor.set !== undefined
      ) {
        return malformedValue(childPath);
      }
      const child: unknown = descriptor.value;
      Object.defineProperty(output, key, {
        configurable: false,
        enumerable: true,
        value: normalizeValue(child, active, childPath, depth + 1, budget),
        writable: false,
      });
    }
    return Object.freeze(output);
  } finally {
    active.delete(value);
  }
}

function normalizeArray(
  value: object,
  active: WeakSet<object>,
  path: string,
  depth: number,
  budget: TraversalBudget,
): readonly JsonValue[] {
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (
    lengthDescriptor === undefined ||
    !("value" in lengthDescriptor) ||
    typeof lengthDescriptor.value !== "number" ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0 ||
    lengthDescriptor.value > MAX_JSON_CONTAINER_ENTRIES
  ) {
    return traversalLimit(path);
  }
  const length = lengthDescriptor.value;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== length + 1) return malformedValue(path);
  for (const key of keys) {
    if (key === "length") continue;
    if (typeof key !== "string" || !isCanonicalArrayIndex(key, length)) {
      return malformedValue(path);
    }
  }
  const output: JsonValue[] = [];
  output.length = length;
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !("value" in descriptor) ||
      descriptor.get !== undefined ||
      descriptor.set !== undefined
    ) {
      return malformedValue(`${path}[${index}]`);
    }
    const child: unknown = descriptor.value;
    Object.defineProperty(output, String(index), {
      configurable: false,
      enumerable: true,
      value: normalizeValue(child, active, `${path}[${index}]`, depth + 1, budget),
      writable: false,
    });
  }
  return Object.freeze(output);
}

function consumeTraversalBudget(budget: TraversalBudget, path: string): void {
  if (budget.remainingNodes <= 0) traversalLimit(path);
  budget.remainingNodes -= 1;
}

function traversalLimit(path: string): never {
  throw new JsonBoundaryFault(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    `JSON traversal no larger than ${MAX_JSON_TRAVERSAL_NODES} nodes and ${MAX_JSON_CONTAINER_ENTRIES} entries per container`,
    `<value-limit-at:${path}>`,
    "split the candidate into bounded closed JSON values before retrying",
  );
}

function isCanonicalArrayIndex(key: string, length: number): boolean {
  if (!/^(0|[1-9][0-9]*)$/u.test(key)) return false;
  const index = Number(key);
  return Number.isSafeInteger(index) && index >= 0 && index < length && String(index) === key;
}

function appendObjectPath(path: string, key: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u.test(key)) return `${path}.${key}`;
  return `${path}[<key:length=${key.length}>]`;
}

function malformedValue(path: string): never {
  throw new JsonBoundaryFault(
    "SYTUI_BOUNDARY_MALFORMED_VALUE",
    "JSON null, boolean, number, string, array, or plain object values",
    `<non-json-at:${path}>`,
    "project the boundary value to closed JSON data before validation",
  );
}

function assertValidUnicode(value: string, path: string): void {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (isHighSurrogate(codeUnit)) {
      if (!isLowSurrogate(value.charCodeAt(index + 1))) {
        throw invalidUnicodeValue(path);
      }
      index += 1;
    } else if (isLowSurrogate(codeUnit)) {
      throw invalidUnicodeValue(path);
    }
  }
}

function invalidUnicodeValue(path: string): JsonBoundaryFault {
  return new JsonBoundaryFault(
    "SYTUI_BOUNDARY_INVALID_UNICODE",
    "Unicode scalar values without unpaired surrogates",
    `<invalid-unicode-at:${path}>`,
    "replace the unpaired surrogate with a valid scalar value or U+FFFD",
  );
}

function boundaryFailure(
  fault: JsonBoundaryFault,
  operation: "boundary.parse" | "schema.validate",
): ContractResult<never> {
  return contractFailure({
    code: fault.code,
    class: fault.code === "SYTUI_BOUNDARY_LIMIT_EXCEEDED" ? "resource-limit" : "invalid-input",
    operation,
    expected: [fault.expected],
    received: [fault.received],
    remedy: fault.remedy,
    context: contractErrorContext(),
  });
}

function isJsonBoundaryFault(value: unknown): value is JsonBoundaryFault {
  return isWeakKey(value) && JSON_BOUNDARY_FAULTS.has(value);
}

function isWeakKey(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

function compareUtf16(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function sortedUtf16Keys(value: JsonObject): readonly string[] {
  const sorted: string[] = [];
  for (const key of Object.keys(value)) {
    let index = 0;
    while (index < sorted.length && compareUtf16(sorted[index] ?? "", key) < 0) index += 1;
    sorted.splice(index, 0, key);
  }
  return sorted;
}

function isDigit(value: string): boolean {
  return value >= "0" && value <= "9";
}

function isNonZeroDigit(value: string): boolean {
  return value >= "1" && value <= "9";
}

function isHighSurrogate(value: number): boolean {
  return value >= 0xd800 && value <= 0xdbff;
}

function isLowSurrogate(value: number): boolean {
  return value >= 0xdc00 && value <= 0xdfff;
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}
