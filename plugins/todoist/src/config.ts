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
  /** The REST API root, `https://api.todoist.com/rest/v2`. */
  readonly baseUrl: string;
  /** Rows a read tool returns when the call gives no limit. */
  readonly limit: number;
  /** Rows the panel lists. */
  readonly panelRows: number;
  /** Comments an open task shows. */
  readonly comments: number;
  /** Characters of a description or a comment the panel shows. */
  readonly textChars: number;
  /** How many days ahead the Upcoming view looks. */
  readonly upcomingDays: number;
  /** Seconds a request may take. */
  readonly timeoutSeconds: number;
}

export const SETUP =
  "Todoist is not connected. Run the palette action “Connect an HTTP API” with the address https://api.todoist.com/rest/v2/, " +
  "your API token as the token (bearer scheme), or list consented GET and POST destinations under " +
  '"destinations" in the package settings.';

const DEFAULTS: Omit<Configuration, "destinations"> = {
  baseUrl: "",
  limit: 10,
  panelRows: 8,
  comments: 5,
  textChars: 1000,
  upcomingDays: 7,
  timeoutSeconds: 30,
};
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  limit: [1, 25],
  panelRows: [1, 20],
  comments: [0, 20],
  textChars: [100, 4000],
  upcomingDays: [1, 30],
  timeoutSeconds: [1, 110],
};
const KNOWN = ["destinations", "baseUrl", ...Object.keys(RANGES)];
/** A Todoist id: digits (REST v2) or a short alphanumeric token (newer ids). */
export const ID = /^[A-Za-z0-9_-]{1,64}$/u;

const bad = (what: string): never => {
  throw new Error(`Invalid Todoist configuration: ${what}`);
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
  // The address the guided setup was given is the API root unless the settings name another.
  out["baseUrl"] = (destinations[0] as Destination).url.replace(/\/+$/u, "");
  const base = input["baseUrl"];
  if (base !== undefined) {
    if (typeof base !== "string" || !URL.canParse(base) || !/^https?:\/\//iu.test(base))
      bad("baseUrl must be an http(s) URL");
    const url = new URL(base as string);
    if (url.username || url.password || url.search || url.hash)
      bad("baseUrl must have no credentials, query or fragment");
    out["baseUrl"] = url.href.replace(/\/+$/u, "");
  }
  return { ...(out as Omit<Configuration, "destinations">), destinations };
}
