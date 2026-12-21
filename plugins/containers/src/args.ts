import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import { isSingleLine, Refusal } from "./cli.ts";

export type Args = { readonly [key: string]: PluginHostJson };

/** A tool call's arguments checked against the keys its schema allows. */
export function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Refusal("Invalid input");
  return input as Args;
}

/** Names and ids of containers, volumes, networks (and images: tags and digests) never start with a dash. */
const NAME = /^[A-Za-z0-9][\w.:/@-]{0,255}$/u;
const SINCE = /^[0-9A-Za-z:.+-]{1,40}$/u;

export const take = {
  name: (args: Args, key = "name"): string => {
    const value = args[key];
    if (typeof value !== "string" || !NAME.test(value)) throw new Refusal(`Invalid ${key}`);
    return value;
  },
  names: (args: Args, key = "names"): string[] => {
    const value = args[key];
    if (!Array.isArray(value) || value.length < 1 || value.length > 16)
      throw new Refusal(`${key} must list 1 to 16 names`);
    return value.map((item) => {
      if (typeof item !== "string" || !NAME.test(item)) throw new Refusal(`Invalid name in ${key}`);
      return item;
    });
  },
  optionalNames: (args: Args, key: string): string[] =>
    args[key] === undefined ? [] : take.names(args, key),
  optionalName: (args: Args, key: string): string | undefined =>
    args[key] === undefined ? undefined : take.name(args, key),
  flag: (args: Args, key: string): boolean => {
    const value = args[key];
    if (value !== undefined && typeof value !== "boolean")
      throw new Refusal(`${key} must be true or false`);
    return value === true;
  },
  whole: (args: Args, key: string, min: number, max: number): number | undefined => {
    const value = args[key];
    if (value === undefined) return undefined;
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)
      throw new Refusal(`${key} must be a whole number from ${min} to ${max}`);
    return value;
  },
  since: (args: Args): string | undefined => {
    const value = args["since"];
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !SINCE.test(value) || value.startsWith("-"))
      throw new Refusal("since must be a duration such as 10m or a timestamp");
    return value;
  },
  /** One line of free text (a path, a user): no control characters, no leading dash. */
  line: (args: Args, key: string, max = 256): string | undefined => {
    const value = args[key];
    if (value === undefined) return undefined;
    if (
      typeof value !== "string" ||
      value === "" ||
      value.length > max ||
      !isSingleLine(value) ||
      value.startsWith("-")
    )
      throw new Refusal(`Invalid ${key}`);
    return value;
  },
  /** The program and arguments of exec: separate strings, never a shell line. */
  argv: (args: Args, key: string): string[] => {
    const value = args[key];
    if (!Array.isArray(value) || value.length < 1 || value.length > 32)
      throw new Refusal(`${key} must be a program and up to 31 arguments`);
    return value.map((item) => {
      if (typeof item !== "string" || item.length > 2048 || item.includes("\0"))
        throw new Refusal(`Every ${key} entry must be a string of up to 2048 characters`);
      return item;
    });
  },
  choice: <T extends string>(args: Args, key: string, allowed: readonly T[], fallback?: T): T => {
    const value = args[key] ?? fallback;
    if (typeof value !== "string" || !(allowed as readonly string[]).includes(value))
      throw new Refusal(`${key} must be one of ${allowed.join(", ")}`);
    return value as T;
  },
};
