import { isPluginHostId } from "@synthryn/sypi/sdk/host";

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
  /** The REST API root, `https://<host>/api/v4`; every destination must cover it. */
  readonly baseUrl: string;
  /** `group/project` a call uses when it names none and the checkout's origin is not on this host; empty means none. */
  readonly project: string;
  /** Rows a list tool returns when the call gives no limit. */
  readonly limit: number;
  /** Rows the panel lists. */
  readonly panelRows: number;
  /** Comments an open merge request or issue shows. */
  readonly comments: number;
  /** Characters of a description or comment the panel shows. */
  readonly textChars: number;
  /** Seconds a request may take. */
  readonly timeoutSeconds: number;
}

export const SETUP =
  "GitLab is not connected. Run the palette action “Connect an HTTP API” with the address https://gitlab.com/api/v4 " +
  "(or your server's https://<host>/api/v4) and a personal access token (scopes api, or read_api for reading) as the token " +
  '(the `Bearer` scheme), or list consented GET and POST destinations under "destinations" in the package settings.';

const DEFAULTS: Omit<Configuration, "destinations"> = {
  baseUrl: "https://gitlab.com/api/v4",
  project: "",
  limit: 10,
  panelRows: 8,
  comments: 5,
  textChars: 1500,
  timeoutSeconds: 30,
};
/** What the panel draws with while the package has no destination: its notice says how to connect. */
export const UNCONNECTED: Configuration = { ...DEFAULTS, destinations: [] };
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  limit: [1, 30],
  panelRows: [1, 20],
  comments: [0, 20],
  textChars: [100, 4000],
  timeoutSeconds: [1, 110],
};
const KNOWN = ["destinations", "baseUrl", "project", ...Object.keys(RANGES)];
/** A project path: two or more segments (groups, subgroups, project) of GitLab's path characters. */
export const PATH = /^[A-Za-z0-9_.-]{1,100}(?:\/[A-Za-z0-9_.-]{1,100}){1,19}$/u;
/** A project: its path, or its numeric id (which needs no lookup). */
export const PROJECT = /^(?:\d{1,12}|[A-Za-z0-9_.-]{1,100}(?:\/[A-Za-z0-9_.-]{1,100}){1,19})$/u;

const bad = (what: string): never => {
  throw new Error(`Invalid GitLab configuration: ${what}`);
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
  const project = input["project"];
  if (project !== undefined) {
    if (typeof project !== "string" || (project !== "" && !PROJECT.test(project)))
      bad("project is a path such as group/name, or a numeric project id");
    out["project"] = project;
  }
  return { ...(out as Omit<Configuration, "destinations">), destinations };
}
