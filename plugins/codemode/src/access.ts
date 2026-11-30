import { ARRAY, typeError } from "./lib-array.ts";
import { CHAIN, PROMISE } from "./lib-global.ts";
import { BOOLEAN, DATE, MAP, NUMBER, REGEXP, SET, STRING } from "./lib-string.ts";
import {
  checkItems,
  Closure,
  Fatal,
  isPlainObject,
  NativeFn,
  PromiseValue,
  toStr,
  type Value,
} from "./values.ts";

/** Names that never become a key, even of plain data: they would reach a real prototype. */
const NEVER = new Set([
  "__proto__",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);
/** Also refused when a program reads, writes or tests a member: there is no constructor or prototype to reach. */
const DENIED = new Set([...NEVER, "constructor", "prototype"]);
const isIndex = (key: string): boolean => /^(0|[1-9]\d{0,8})$/u.test(key);

function checked(key: Value, denied: Set<string>): string {
  if (typeof key === "symbol") throw new Fatal("unsupported-syntax", "Symbols are not available");
  const name = typeof key === "number" ? String(key) : toStr(key);
  if (denied.has(name))
    throw new Fatal(
      "unsupported-syntax",
      `Access to "${name}" is not available: the language has no prototypes or constructors`,
    );
  return name;
}
export const keyOf = (key: Value): string => checked(key, DENIED);
/** A key of an object being built (literal, spread, assign, fromEntries): "constructor" and "prototype" are plain data there. */
export const dataKeyOf = (key: Value): string => checked(key, NEVER);
const own = (table: Record<string, NativeFn>, key: string): Value =>
  Object.hasOwn(table, key) ? table[key] : undefined;

export function getMember(target: Value, rawKey: Value): Value {
  if (target === null || target === undefined)
    throw typeError(
      `Cannot read properties of ${String(target)} (reading '${typeof rawKey === "symbol" ? "symbol" : toStr(rawKey)}')`,
    );
  const key = keyOf(rawKey);
  if (typeof target === "string") {
    if (key === "length") return target.length;
    return isIndex(key) ? target[Number(key)] : own(STRING, key);
  }
  if (typeof target === "number") return own(NUMBER, key);
  if (typeof target === "boolean") return own(BOOLEAN, key);
  if (Array.isArray(target)) {
    if (key === "length") return target.length;
    return isIndex(key) ? target[Number(key)] : own(ARRAY, key);
  }
  if (target instanceof NativeFn)
    return target.statics
      ? Object.hasOwn(target.statics, key)
        ? target.statics[key]
        : undefined
      : key === "name"
        ? target.name
        : undefined;
  if (target instanceof Closure) return key === "name" ? target.name : undefined;
  if (target instanceof Map) return key === "size" ? target.size : own(MAP, key);
  if (target instanceof Set) return key === "size" ? target.size : own(SET, key);
  if (target instanceof Date) return own(DATE, key);
  if (target instanceof RegExp)
    return key === "source" || key === "flags"
      ? target[key]
      : key === "global"
        ? target.global
        : own(REGEXP, key);
  if (target instanceof PromiseValue) return own(PROMISE, key === "then" ? CHAIN : key);
  if (isPlainObject(target)) return Object.hasOwn(target, key) ? target[key] : undefined;
  return undefined;
}

export function setMember(target: Value, rawKey: Value, value: Value): void {
  if (target === null || target === undefined)
    throw typeError(`Cannot set properties of ${String(target)}`);
  const key = keyOf(rawKey);
  if (Array.isArray(target)) {
    if (!isIndex(key)) throw typeError("Only numeric positions of a list can be set");
    checkItems(Number(key) + 1);
    if (Number(key) > target.length + 10_000)
      throw typeError("List position is too far past the end");
    target[Number(key)] = value;
  } else if (isPlainObject(target)) target[key] = value;
  else throw typeError("Cannot set a property on this value");
}

export function hasMember(target: Value, rawKey: Value): boolean {
  if (target === null || typeof target !== "object")
    throw typeError("Cannot use 'in' on a non-object");
  const key = keyOf(rawKey);
  return Array.isArray(target)
    ? key === "length" || (isIndex(key) && Number(key) < target.length)
    : isPlainObject(target) && Object.hasOwn(target, key);
}
