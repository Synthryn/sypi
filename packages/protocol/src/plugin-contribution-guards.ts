import { types } from "node:util";
import { type ContributionLimits } from "./plugin-contribution-contract.ts";

// Inspect descriptors before reading values: metadata must never invoke accessors or proxy traps.
export function captureContributionData<T>(value: T): T;
export function captureContributionData(value: unknown): unknown {
  let remaining = 65536;
  const capture = (item: unknown, depth: number): unknown => {
    if (--remaining < 0 || depth > 32) throw new TypeError("invalid contribution data");
    if (item === null || typeof item === "boolean") return item;
    if (typeof item === "number" && Number.isSafeInteger(item)) return item;
    if (typeof item === "string" && text(item, 65536)) {
      remaining -= new TextEncoder().encode(item).length;
      if (remaining < 0) throw new TypeError("invalid contribution data");
      return item;
    }
    if (typeof item !== "object" || item === null || types.isProxy(item))
      throw new TypeError("invalid contribution data");
    const array = Array.isArray(item);
    const prototype = Object.getPrototypeOf(item);
    if (
      array ? prototype !== Array.prototype : prototype !== null && prototype !== Object.prototype
    )
      throw new TypeError("invalid contribution data");
    const descriptors = Object.getOwnPropertyDescriptors(item);
    const names = Reflect.ownKeys(descriptors);
    if (names.some((name) => typeof name !== "string"))
      throw new TypeError("invalid contribution data");
    if (array) {
      const length = descriptors["length"]?.value;
      if (
        !Number.isSafeInteger(length) ||
        length < 0 ||
        length > 128 ||
        names.length !== length + 1
      )
        throw new TypeError("invalid contribution data");
      const result: unknown[] = [];
      for (let index = 0; index < length; index++) {
        const descriptor = descriptors[String(index)];
        if (
          descriptor === undefined ||
          !Object.hasOwn(descriptor, "value") ||
          !descriptor.enumerable
        )
          throw new TypeError("invalid contribution data");
        result.push(capture(descriptor.value, depth + 1));
      }
      return result;
    }
    if (names.length > 128) throw new TypeError("invalid contribution data");
    const result: Record<string, unknown> = Object.create(null);
    for (const name of names) {
      if (typeof name !== "string" || !text(name, 256))
        throw new TypeError("invalid contribution data");
      remaining -= new TextEncoder().encode(name).length;
      if (remaining < 0) throw new TypeError("invalid contribution data");
      const descriptor = descriptors[name];
      if (descriptor === undefined || !Object.hasOwn(descriptor, "value") || !descriptor.enumerable)
        throw new TypeError("invalid contribution data");
      result[name] = capture(descriptor.value, depth + 1);
    }
    return result;
  };
  try {
    const result = capture(value, 0);
    return new TextEncoder().encode(JSON.stringify(result)).length <= 65536 ? result : undefined;
  } catch {
    return undefined;
  }
}
export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
/** The shape of a slash name (and of an alias) and of a semantic icon id. */
export const COMMAND_NAME = /^[a-z][a-z0-9-]{0,63}$/u;
export const COMMAND_ICON = /^[a-z][A-Za-z0-9.-]{0,47}$/u;
export function keys(value: Record<string, unknown>, names: readonly string[]): boolean {
  return (
    Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name))
  );
}
export function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}
export function text(value: unknown, max: number): value is string {
  if (typeof value !== "string" || new TextEncoder().encode(value).length > max) return false;
  for (const character of value) {
    const point = character.codePointAt(0);
    if (point !== undefined && point >= 0xd800 && point <= 0xdfff) return false;
  }
  return true;
}
export function oneOf<T extends string>(value: unknown, options: readonly T[]): value is T {
  return typeof value === "string" && options.some((option) => option === value);
}
export function list(value: unknown, max: number): value is unknown[] {
  return Array.isArray(value) && value.length <= max;
}
export function unique(value: readonly unknown[]): boolean {
  return new Set(value).size === value.length;
}
export function limits(value: unknown): value is ContributionLimits {
  return (
    object(value) &&
    keys(value, ["frameBytes", "nesting", "collectionEntries", "queueEvents"]) &&
    integer(value["frameBytes"], 1024, 65536) &&
    integer(value["nesting"], 4, 16) &&
    integer(value["collectionEntries"], 1, 128) &&
    integer(value["queueEvents"], 1, 32)
  );
}
