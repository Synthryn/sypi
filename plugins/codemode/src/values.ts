/** Everything a program can hold: JSON-like data, interpreter closures, native table entries. */
export type Value = unknown;
export type Plain = null | boolean | number | string | Plain[] | { [key: string]: Plain };

/** A limit or failure the program cannot catch; it ends the run with a diagnostic. */
export class Fatal extends Error {
  readonly kind:
    | "parse"
    | "limit"
    | "unsupported-syntax"
    | "unknown-tool"
    | "invalid-input"
    | "invalid-output"
    | "execution-failure";
  readonly extra: Record<string, unknown>;
  constructor(kind: Fatal["kind"], message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.kind = kind;
    this.extra = extra;
  }
}
/** A value the program threw; `try`/`catch` receives it back unchanged. */
export class Thrown extends Error {
  readonly value: Value;
  constructor(value: Value) {
    super("thrown");
    this.value = value;
  }
}

export interface Ctx {
  /** Counts one step; yields to the event loop now and then and enforces the deadline. */
  tick(): Promise<void> | void;
  call(fn: Value, self: Value, args: Value[]): Promise<Value>;
  /** Wraps a promise for the program and registers it, so a failure nobody awaits is reported, not lost. `drain`: the run waits for it before it ends. */
  track(promise: Promise<Value>, drain?: boolean): PromiseValue;
  consumed(value: Value): void;
  callTool(name: string, args: Plain): PromiseValue;
  search(query: string, limit: number, offset: number): Value;
  log(line: string): void;
}

/**
 * A promise as the program holds it. It is a box, not a thenable, so the interpreter's own awaits
 * never flatten it: an async function's result stays a promise until the program awaits it.
 */
export class PromiseValue {
  readonly promise: Promise<Value>;
  constructor(promise: Promise<Value>) {
    this.promise = promise;
  }
}
type Impl = (ctx: Ctx, self: Value, args: Value[]) => Value;
/** A function the interpreter provides. Globals such as `Array` also carry static members. */
export class NativeFn {
  readonly name: string;
  readonly impl: Impl;
  readonly statics: Record<string, Value> | undefined;
  /** What `new` runs; absent means `new` is refused. */
  readonly construct: Impl | undefined;
  constructor(name: string, impl: Impl, statics?: Record<string, Value>, construct?: Impl) {
    this.name = name;
    this.impl = impl;
    this.statics = statics;
    this.construct = construct;
  }
}
/** A syntax-tree node as acorn produces it; the interpreter only reads the fields it knows per type. */
export type N = { type: string; start: number; [key: string]: unknown };
export class Closure {
  readonly node: N;
  readonly scope: Scope;
  constructor(node: N, scope: Scope) {
    this.node = node;
    this.scope = scope;
  }
  get name(): string {
    return ((this.node["id"] as N | null)?.["name"] as string | undefined) ?? "";
  }
}

interface Binding {
  value: Value;
  mutable: boolean;
  ready: boolean;
}
export class Scope {
  readonly vars = new Map<string, Binding>();
  readonly parent: Scope | undefined;
  constructor(parent?: Scope) {
    this.parent = parent;
  }
  declare(name: string, value: Value, mutable: boolean, ready = true): void {
    this.vars.set(name, { value, mutable, ready });
  }
  lookup(name: string): Binding | undefined {
    return this.vars.get(name) ?? this.parent?.lookup(name);
  }
}

const errorTag = new WeakSet<object>();
/** Errors are plain objects with a name and a message, so the program can read and rethrow them. */
export function makeError(name: string, message: string, extra: Record<string, Value> = {}): Value {
  const error = Object.create(null) as Record<string, Value>;
  error["name"] = name;
  error["message"] = message;
  for (const [key, value] of Object.entries(extra)) error[key] = value;
  errorTag.add(error);
  return error;
}
const isErrorValue = (value: Value): boolean =>
  typeof value === "object" && value !== null && errorTag.has(value);

export const isPlainObject = (value: Value): value is Record<string, Value> =>
  typeof value === "object" && value !== null && Object.getPrototypeOf(value) === null;
export const newObject = (): Record<string, Value> => Object.create(null) as Record<string, Value>;

const MAX_DEPTH = 48;
/** JSON data -> program values: objects lose their prototype and `__proto__` keys are dropped. */
export function fromPlain(value: unknown, depth = 0): Value {
  if (depth > MAX_DEPTH) throw new Fatal("invalid-input", "Data is nested too deeply");
  if (Array.isArray(value)) return value.map((item) => fromPlain(item, depth + 1));
  if (typeof value === "object" && value !== null) {
    const out = newObject();
    for (const [key, item] of Object.entries(value))
      if (key !== "__proto__") out[key] = fromPlain(item, depth + 1);
    return out;
  }
  return value;
}

/**
 * Program values -> JSON data, as JSON.stringify would see them: dates are ISO text, maps, sets and
 * regular expressions are `{}`, a missing value in an array is null. Functions and promises are
 * refused: they carry authority and never cross the boundary.
 */
export function toPlain(
  value: Value,
  where: "invalid-input" | "invalid-output",
  depth = 0,
  seen = new Set<object>(),
): Plain | undefined {
  if (depth > MAX_DEPTH) throw new Fatal(where, "Data is nested too deeply");
  if (value === undefined) return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "bigint" || typeof value === "symbol")
    throw new Fatal(where, `A ${typeof value} cannot be used as data`);
  if (typeof value === "function" || value instanceof Closure || value instanceof NativeFn)
    throw new Fatal(where, "A function cannot be used as data");
  if (value instanceof PromiseValue)
    throw new Fatal(where, "A promise cannot be used as data; await it first");
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (value instanceof Map || value instanceof Set || value instanceof RegExp) return {};
  if (seen.has(value)) throw new Fatal(where, "Data refers to itself");
  seen.add(value);
  try {
    if (Array.isArray(value))
      return Array.from(value, (item) => toPlain(item, where, depth + 1, seen) ?? null);
    const out: { [key: string]: Plain } = {};
    for (const [key, item] of Object.entries(value)) {
      const plain = toPlain(item, where, depth + 1, seen);
      if (plain !== undefined) out[key] = plain;
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

/**
 * Own keys of a value as spread, rest, `for...in` and `Object.*` see them. Only data has any:
 * lists, text and plain objects. Functions and promises hold interpreter internals, so reading
 * their fields is refused rather than answered.
 */
export function dataKeys(value: Value): string[] {
  if (typeof value === "string") return Array.from(value, (_c, i) => String(i));
  if (Array.isArray(value)) return value.map((_x, i) => String(i));
  if (value instanceof Closure || value instanceof NativeFn || value instanceof PromiseValue)
    throw new Fatal("execution-failure", "A function or promise has no fields to enumerate");
  return isPlainObject(value) ? Object.keys(value) : [];
}
export const dataAt = (holder: Value, key: string): Value =>
  typeof holder === "string" ? holder[Number(key)] : (holder as Record<string, Value>)[key];

export const typeOf = (value: Value): string =>
  value instanceof Closure || value instanceof NativeFn
    ? "function"
    : value === null
      ? "object"
      : typeof value;

/** Text of a value as String() gives it, except that no program object can run code for it. */
export function toStr(value: Value): string {
  if (typeof value === "string") return value;
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "symbol")
    throw new Fatal("execution-failure", "A symbol cannot become text");
  if (value instanceof Closure || value instanceof NativeFn) return "function";
  if (Array.isArray(value))
    return value.map((item) => (item === null || item === undefined ? "" : toStr(item))).join(",");
  if (typeof value === "object") {
    if (value instanceof Date || value instanceof RegExp) return value.toString();
    if (value instanceof Map) return "[object Map]";
    if (value instanceof Set) return "[object Set]";
    return isErrorValue(value)
      ? `${toStr((value as Record<string, Value>)["name"])}: ${toStr((value as Record<string, Value>)["message"])}`
      : "[object Object]";
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint")
    return String(value);
  throw new Fatal("execution-failure", "This value has no text form");
}
/** ToNumber without letting a program object convert itself. */
export const toNum = (value: Value): number =>
  typeof value === "number"
    ? value
    : typeof value === "object" && value !== null && !(value instanceof Date)
      ? NaN
      : Number(value);

const MAX_STRING = 4_000_000;
export const MAX_ITEMS = 1_000_000;
export function checkString(text: string): string {
  if (text.length > MAX_STRING)
    throw new Fatal("limit", `A string grew past ${MAX_STRING} characters`);
  return text;
}
export function checkItems(count: number): number {
  if (!(count <= MAX_ITEMS)) throw new Fatal("limit", `A list grew past ${MAX_ITEMS} items`);
  return count;
}
export const truthy = (value: Value): boolean => !!value;
