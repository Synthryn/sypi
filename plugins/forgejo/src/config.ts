import { isPluginHostId } from "sypi/sdk/host";

export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
}
export interface WriteDestination extends Destination {
  /** The exact URL the user's POST destination was provisioned for. */
  readonly url: string;
}
export interface Configuration {
  /** Instance root, e.g. https://git.example.org (no path, no trailing slash). */
  readonly baseUrl: string;
  /** Default `owner/name` when a call names none and the workspace remote is not on this host. */
  readonly repository: string | undefined;
  readonly read: Destination;
  readonly writes: readonly WriteDestination[];
}

export const SETUP =
  "Forgejo is not configured. In the profile editor open Plugins → Review package settings and set " +
  '{"baseUrl":"https://<host>","read":{"destinationId":"…","destinationRevision":"…"}}; ' +
  "create the GET destination (URL prefix <baseUrl>/api/v1/) under Plugins → Network destinations.";

const bad = (what: string): never => {
  throw new Error(`Invalid Forgejo configuration: ${what}`);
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
  only(entry, ["destinationId", "destinationRevision", "url"], what);
  const { destinationId, destinationRevision } = entry;
  if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
    bad(`${what} needs destinationId and destinationRevision`);
  return { destinationId: String(destinationId), destinationRevision: String(destinationRevision) };
}

export const REPOSITORY = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/u;

/** Returns null when the package has not been configured yet. */
export function configuration(value: unknown): Configuration | null {
  if (value === null || value === undefined) return null;
  const input = record(value, "expected an object");
  only(input, ["baseUrl", "repository", "read", "writes"], "settings");
  const raw = input["baseUrl"];
  if (typeof raw !== "string" || raw.length > 2048) bad("baseUrl must be a URL");
  const url = new URL(String(raw));
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    bad("baseUrl must be an http(s) URL without credentials, query or fragment");
  const baseUrl = url.href.replace(/\/+$/u, "");
  const repository = input["repository"];
  if (repository !== undefined && (typeof repository !== "string" || !REPOSITORY.test(repository)))
    bad("repository must look like owner/name");
  const writes = input["writes"] ?? [];
  if (!Array.isArray(writes) || writes.length > 64) bad("writes must be a list");
  return {
    baseUrl,
    repository: repository as string | undefined,
    read: destination(input["read"], "read"),
    writes: (writes as unknown[]).map((entry) => {
      const target = record(entry, "write destination");
      const written = target["url"];
      if (typeof written !== "string" || !written.startsWith(`${baseUrl}/api/v1/`))
        bad(`write destination url must be under ${baseUrl}/api/v1/`);
      return { ...destination(target, "write destination"), url: String(written) };
    }),
  };
}
