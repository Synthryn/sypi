import { isPluginHostId } from "@synthryn/sypi/sdk/host";
import manifest from "../sypi-plugin.json" with { type: "json" };
import type { CachePolicy } from "./cache.ts";

export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
}
interface WriteDestination extends Destination {
  /** The exact URL the user's destination was provisioned for. */
  readonly url: string;
  /** The one method the destination allows; PATCH and PUT only where the user created such a destination. */
  readonly method: "POST" | "PATCH" | "PUT";
}
export type Auth = "auto" | "gh" | "token";
export interface Configuration {
  /** Which way requests leave: the user's `gh` login, a stored token over destinations, or whichever works. */
  readonly auth: Auth;
  /** Host `gh` talks to, e.g. github.com or an Enterprise server's name. */
  readonly host: string;
  /** Program that runs as the GitHub CLI. */
  readonly ghCommand: string;
  /** Program that runs as git for the approved pull request checkout. */
  readonly gitCommand: string;
  /** API root for the token way, e.g. https://api.github.com (no trailing slash). */
  readonly baseUrl: string | undefined;
  /** Default `owner/name` when a call names none and the workspace remote is not on this host. */
  readonly repository: string | undefined;
  /** Rows a list returns when the call names no `limit`. */
  readonly pageSize: number;
  /** Review comments the /pr panel lists. */
  readonly panelComments: number;
  /** Longest a `gh` call may run, so a stuck login prompt or network never holds a tool call. */
  readonly timeoutSeconds: number;
  /** Most bytes of a job log read before it is cut. */
  readonly logBytes: number;
  /** How long repeated reads are answered from memory; undefined when the cache is off. */
  readonly cache: CachePolicy | undefined;
  readonly read: Destination | undefined;
  readonly writes: readonly WriteDestination[];
}

export const SETUP =
  "GitHub is not connected. Sign in with the GitHub CLI (gh auth login), or press Connect and " +
  "give the API address (https://api.github.com) and a token.";

const bad = (what: string): never => {
  throw new Error(`Invalid GitHub configuration: ${what}`);
};
const record = (value: unknown, what: string): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : bad(what);
const only = (value: Record<string, unknown>, keys: readonly string[], what: string) => {
  if (Object.keys(value).some((key) => !keys.includes(key))) bad(`unknown field in ${what}`);
};
function destination(value: unknown, what: string): Destination {
  const entry = record(value, what);
  only(entry, ["destinationId", "destinationRevision", "url", "method"], what);
  const { destinationId, destinationRevision } = entry;
  if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
    bad(`${what} needs destinationId and destinationRevision`);
  return { destinationId: String(destinationId), destinationRevision: String(destinationRevision) };
}
/** The bounds and default the manifest declares for an integer setting (also drawn in the settings form). */
const integer = (
  id: string,
): { readonly min: number; readonly max: number; readonly fallback: number } => {
  const field = manifest.settings.find((entry) => entry.id === id);
  if (field === undefined || !("min" in field) || !("max" in field) || !("default" in field))
    return bad(`the manifest declares no integer setting ${id}`);
  if (typeof field.default !== "number") return bad(`setting ${id} needs a numeric default`);
  return { min: field.min, max: field.max, fallback: field.default };
};
const range = (
  value: unknown,
  what: string,
  { min, max, fallback }: ReturnType<typeof integer>,
) => {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max)
    bad(`${what} must be a whole number from ${min} to ${max}`);
  return value as number;
};

export const REPOSITORY = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/u;
const HOST = /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/u;
/** `api.github.com` -> `github.com`; an Enterprise `ghe.example/api/v3` -> `ghe.example`. */
export const hostOf = (baseUrl: string): string => new URL(baseUrl).host.replace(/^api\./u, "");

/** Defaults when the package has no settings: `gh` against github.com. */
export function configuration(value: unknown): Configuration {
  const input = value === null || value === undefined ? {} : record(value, "expected an object");
  only(input, ["read", "writes", ...manifest.settings.map((field) => field.id)], "settings");
  const auth = input["auth"] ?? "auto";
  if (auth !== "auto" && auth !== "gh" && auth !== "token") bad("auth must be auto, gh or token");
  const raw = input["baseUrl"];
  let baseUrl: string | undefined;
  if (raw !== undefined) {
    const text = typeof raw === "string" && raw.length <= 2048 ? raw : bad("baseUrl must be a URL");
    const url = new URL(text);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      bad("baseUrl must be an http(s) URL without credentials, query or fragment");
    baseUrl = url.href.replace(/\/+$/u, "");
  }
  const named = input["host"];
  if (named !== undefined && (typeof named !== "string" || !HOST.test(named)))
    bad("host must be a host name such as github.com");
  const ghCommand = input["ghCommand"] ?? "gh";
  if (typeof ghCommand !== "string" || !/^\S{1,512}$/u.test(ghCommand))
    return bad("ghCommand must be a program name or path without spaces");
  const gitCommand = input["gitCommand"] ?? "git";
  if (typeof gitCommand !== "string" || !/^\S{1,512}$/u.test(gitCommand))
    return bad("gitCommand must be a program name or path without spaces");
  const repository = input["repository"];
  if (repository !== undefined && (typeof repository !== "string" || !REPOSITORY.test(repository)))
    bad("repository must look like owner/name");
  const writes = input["writes"] ?? [];
  if (!Array.isArray(writes) || writes.length > 64) bad("writes must be a list");
  const cacheEnabled = input["cacheEnabled"] ?? true;
  if (typeof cacheEnabled !== "boolean") bad("cacheEnabled must be true or false");
  const softTtlSeconds = range(
    input["cacheSoftTtlSeconds"],
    "cacheSoftTtlSeconds",
    integer("cacheSoftTtlSeconds"),
  );
  const hardTtlSeconds = range(
    input["cacheHardTtlSeconds"],
    "cacheHardTtlSeconds",
    integer("cacheHardTtlSeconds"),
  );
  if (hardTtlSeconds < softTtlSeconds)
    bad("cacheHardTtlSeconds must be at least cacheSoftTtlSeconds");
  if (auth === "token" && (baseUrl === undefined || input["read"] === undefined))
    bad("auth token needs baseUrl and read");
  return {
    auth: auth as Auth,
    host: (named as string | undefined) ?? (baseUrl === undefined ? "github.com" : hostOf(baseUrl)),
    ghCommand,
    gitCommand,
    baseUrl,
    repository: repository as string | undefined,
    pageSize: range(input["pageSize"], "pageSize", integer("pageSize")),
    panelComments: range(input["panelComments"], "panelComments", integer("panelComments")),
    timeoutSeconds: range(input["timeoutSeconds"], "timeoutSeconds", integer("timeoutSeconds")),
    logBytes: range(input["logBytes"], "logBytes", integer("logBytes")),
    cache: cacheEnabled ? { softTtlSeconds, hardTtlSeconds } : undefined,
    read: input["read"] === undefined ? undefined : destination(input["read"], "read"),
    writes: (writes as unknown[]).map((entry) => {
      const target = record(entry, "write destination");
      const written = target["url"];
      if (
        baseUrl === undefined ||
        typeof written !== "string" ||
        !written.startsWith(`${baseUrl}/`)
      )
        bad("write destinations need baseUrl and a url under it");
      const method = target["method"] ?? "POST";
      if (method !== "POST" && method !== "PATCH" && method !== "PUT")
        bad("a write destination's method is POST, PATCH or PUT");
      return {
        ...destination(target, "write destination"),
        url: String(written),
        method: method as "POST" | "PATCH" | "PUT",
      };
    }),
  };
}
