import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import { HttpError } from "./host.ts";
import { headerList, variableList, type Draft } from "./request.ts";

export type Args = { readonly [key: string]: PluginHostJson };

/** The arguments of a call, checked to be an object that names only `allowed` keys. */
export function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new HttpError("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key)))
    throw new HttpError("Invalid input");
  return input as Args;
}

export function text(args: Args, key: string, required = false): string {
  const value = args[key];
  if (value === undefined) {
    if (required) throw new HttpError(`${key} is required.`);
    return "";
  }
  if (typeof value !== "string" || value.includes("\0"))
    throw new HttpError(`${key} must be text.`);
  return value;
}
export const flag = (args: Args, key: string): boolean => args[key] === true;
export function list(args: Args, key: string): string[] {
  const value = args[key];
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string"))
    throw new HttpError(`${key} must be a list of text.`);
  return value as string[];
}

/** The request a call describes, variables not yet filled in. */
export function draftOf(args: Args, method: string): Draft {
  const json = text(args, "json");
  return {
    method,
    url: text(args, "url", true),
    headers: headerList(list(args, "headers")),
    body: text(args, "body"),
    ...(json === "" ? {} : { json }),
  };
}
export const overrides = (args: Args) => variableList(list(args, "vars"));
