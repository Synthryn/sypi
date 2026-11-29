import { isPluginHostId } from "sypi/sdk/host";

/** A consented endpoint: the folder prefix (or exact URL) one method may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly url: string;
}
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** Package settings: the consented destinations (written by the guided setup) and every choice about what is shown. */
export interface Configuration {
  readonly destinations: readonly Destination[];
  /** The REST API root, `https://api.bitbucket.org/2.0`; every destination must cover it. */
  readonly baseUrl: string;
  /** `workspace/repo` a call uses when it names none and the checkout's origin is not on this host; empty means none. */
  readonly repo: string;
  /** The workspace whose repositories are listed when no repository is known; empty means none. */
  readonly workspace: string;
  /** Rows a list tool returns when the call gives no limit. */
  readonly limit: number;
  /** Rows the panel lists. */
  readonly panelRows: number;
  /** Comments an open pull request shows. */
  readonly comments: number;
  /** Characters of a description or comment the panel shows. */
  readonly textChars: number;
  /** Seconds a request may take. */
  readonly timeoutSeconds: number;
}

export const SETUP =
  "Bitbucket is not connected. Run the palette action “Connect an HTTP API” with the address https://api.bitbucket.org/2.0, " +
  "the scheme `basic`, your Bitbucket username and an app password or API token (scopes: repositories and pull requests " +
  'read and write, pipelines read and write), or list consented GET, POST and DELETE destinations under "destinations" in the package settings.';

const DEFAULTS: Omit<Configuration, "destinations"> = {
  baseUrl: "https://api.bitbucket.org/2.0",
  repo: "",
  workspace: "",
  limit: 10,
  panelRows: 8,
  comments: 5,
  textChars: 1500,
  timeoutSeconds: 30,
};
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  limit: [1, 30],
  panelRows: [1, 20],
  comments: [0, 20],
  textChars: [100, 4000],
  timeoutSeconds: [1, 110],
};
const KNOWN = ["destinations", "baseUrl", "repo", "workspace", ...Object.keys(RANGES)];
/** One workspace or repository slug. */
const SLUG = "[A-Za-z0-9_.-]{1,100}";
export const WORKSPACE = new RegExp(`^${SLUG}$`, "u");
/** A repository: `workspace/slug`. */
export const REPO = new RegExp(`^${SLUG}/${SLUG}$`, "u");

const bad = (what: string): never => {
  throw new Error(`Invalid Bitbucket configuration: ${what}`);
};
const record = (value: unknown, what: string): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : bad(what);

function destination(entry: unknown): Destination {
  const { destinationId, destinationRevision, method, url } = record(
    entry,
    "a destination must be an object",
  );
  if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
    bad("a destination needs destinationId and destinationRevision");
  if (typeof method !== "string" || !METHODS.includes(method))
    bad("a destination method is unknown");
  if (typeof url !== "string" || !URL.canParse(url) || !/^https?:/iu.test(url))
    bad("a destination url must be an http(s) URL");
  return {
    destinationId: String(destinationId),
    destinationRevision: String(destinationRevision),
    method: method as Destination["method"],
    url: String(url),
  };
}

/** The settings object, or null while the package has not been connected (no destinations). */
export function configuration(value: unknown): Configuration | null {
  if (value === null || value === undefined) return null;
  const input = record(value, "expected an object");
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) bad(`unknown ${key}`);
  const listed = input["destinations"] ?? [];
  if (!Array.isArray(listed) || listed.length > 32) bad("destinations must be a list");
  const destinations = (listed as unknown[]).map(destination);
  if (destinations.length === 0) return null;
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      bad(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  const base = input["baseUrl"];
  if (base !== undefined) {
    if (typeof base !== "string" || !URL.canParse(base) || !/^https?:\/\//iu.test(base))
      bad("baseUrl must be an http(s) URL");
    const url = new URL(base as string);
    if (url.username || url.password || url.search || url.hash)
      bad("baseUrl must have no credentials, query or fragment");
    out["baseUrl"] = url.href.replace(/\/+$/u, "");
  }
  for (const [key, pattern, what] of [
    ["repo", REPO, "workspace/repo"],
    ["workspace", WORKSPACE, "a workspace slug"],
  ] as const) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || (given !== "" && !pattern.test(given)))
      bad(`${key} is ${what}`);
    out[key] = given;
  }
  return { ...(out as Omit<Configuration, "destinations">), destinations };
}
