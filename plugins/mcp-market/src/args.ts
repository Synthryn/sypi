import type { PluginHostJson } from "sypi/sdk/host";
import { MarketError } from "./host.ts";

export type Args = { readonly [key: string]: PluginHostJson };

/** The arguments of a call, checked to be an object that names only `allowed` keys. */
export function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new MarketError("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key)))
    throw new MarketError("Invalid input");
  return input as Args;
}

/** A text argument; undefined when absent. */
export function text(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.includes("\0"))
    throw new MarketError(`${key} must be text.`);
  return value;
}

export function whole(args: Args, key: string, min: number, max: number): number | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw new MarketError(`${key} must be a whole number from ${min} to ${max}.`);
  return value;
}
