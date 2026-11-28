import type { PluginHostJson } from "sypi/sdk/host";
import { SnippetError } from "./host.ts";

export type Args = { readonly [key: string]: PluginHostJson };

/** The arguments of a call, checked to be an object that names only `allowed` keys. */
export function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new SnippetError("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key)))
    throw new SnippetError("Invalid input");
  return input as Args;
}

export function text(args: Args, key: string, required = false): string {
  const value = args[key];
  if (value === undefined) {
    if (required) throw new SnippetError(`${key} is required.`);
    return "";
  }
  if (typeof value !== "string" || value.includes("\0"))
    throw new SnippetError(`${key} must be text.`);
  return value;
}
export const flag = (args: Args, key: string): boolean => args[key] === true;
export function list(args: Args, key: string): string[] {
  const value = args[key];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    throw new SnippetError(`${key} must be a list of text.`);
  return value as string[];
}

/** `name=value` lines as a record. */
export function valuesOf(lines: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of lines) {
    const at = line.indexOf("=");
    if (at < 1) throw new SnippetError(`Write a value as name=value, not “${line.slice(0, 40)}”.`);
    out[line.slice(0, at).trim()] = line.slice(at + 1);
  }
  return out;
}
