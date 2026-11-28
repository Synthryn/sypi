import type { PluginHostJson } from "sypi/sdk/host";
import { PadError } from "./host.ts";

export type Args = { readonly [key: string]: PluginHostJson };

/** The arguments of a call, checked to be an object that names only `allowed` keys. */
export function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new PadError("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new PadError("Invalid input");
  return input as Args;
}

export function text(args: Args, key: string, required = false): string {
  const value = args[key];
  if (value === undefined) {
    if (required) throw new PadError(`${key} is required.`);
    return "";
  }
  if (typeof value !== "string" || value.includes("\0")) throw new PadError(`${key} must be text.`);
  return value;
}
export const flag = (args: Args, key: string): boolean => args[key] === true;
