import { Fatal, toStr, type Value } from "./values.ts";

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
