import type { PluginHostJson } from "sypi/sdk/host";
import { Refusal } from "./git.ts";
import type { Direction, Verdict } from "./store.ts";

export type Args = { readonly [key: string]: PluginHostJson };

/** A tool call's arguments checked against what its schema allows. */
export function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Refusal("Invalid input");
  return input as Args;
}

const text = (value: unknown, name: string, max: number): string => {
  if (typeof value !== "string" || value.length > max || value.includes("\0"))
    throw new Refusal(`${name} must be text of up to ${max} characters`);
  return value;
};

export const parse = {
  required: (args: Args, name: string, max: number): string => {
    const value = text(args[name], name, max).trim();
    if (value === "") throw new Refusal(`${name} must not be empty`);
    return value;
  },
  optional: (args: Args, name: string, max: number): string | undefined =>
    args[name] === undefined ? undefined : text(args[name], name, max).trim(),
  flag: (args: Args, name: string): boolean => {
    const value = args[name];
    if (value !== undefined && typeof value !== "boolean")
      throw new Refusal(`${name} must be true or false`);
    return value === true;
  },
  whole: (args: Args, name: string, min: number, max: number): number | undefined => {
    const value = args[name];
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
      throw new Refusal(`${name} must be a whole number from ${min} to ${max}`);
    return value;
  },
  /** A number given as text: host JSON carries no fractions. */
  numeric: (args: Args, name: string): number | undefined => {
    const value = parse.optional(args, name, 32);
    if (value === undefined) return undefined;
    if (value === "" || !Number.isFinite(Number(value)))
      throw new Refusal(`${name} must be a number written as text, such as "12.5"`);
    return Number(value);
  },
  list: (args: Args, name: string, items: number, max: number): string[] => {
    const value = args[name];
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > items)
      throw new Refusal(`${name} must be a list of up to ${items} strings`);
    return value.map((item) => text(item, name, max).trim()).filter((item) => item !== "");
  },
  direction: (args: Args): Direction | undefined => {
    const value = args["direction"];
    if (value === undefined) return undefined;
    if (value !== "lower" && value !== "higher") throw new Refusal("direction is lower or higher");
    return value;
  },
  verdict: (args: Args): Verdict => {
    const value = args["status"];
    if (value !== "keep" && value !== "discard" && value !== "crash" && value !== "checks_failed")
      throw new Refusal("status is keep, discard, crash or checks_failed");
    return value;
  },
  /** `key=value` notes: the key is a short word, the value any text. */
  notes: (args: Args, name: string): string[] =>
    parse.list(args, name, 16, 240).map((note) => {
      if (!/^[\w./-]{1,64}=/u.test(note)) throw new Refusal(`${name} entries look like key=value`);
      return note;
    }),
  runNumbers: (args: Args, name: string): number[] => {
    const value = args[name];
    if (value === undefined) return [];
    if (
      !Array.isArray(value) ||
      value.length > 16 ||
      value.some((item) => typeof item !== "number" || !Number.isInteger(item) || item < 1)
    )
      throw new Refusal(`${name} must be a list of up to 16 run numbers`);
    return value as number[];
  },
};
