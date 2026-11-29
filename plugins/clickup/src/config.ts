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
  /** The REST API root, `https://api.clickup.com/api/v2`. */
  readonly baseUrl: string;
  /** The workspace (team) id My tasks and the tools read; empty takes the first workspace the account belongs to. */
  readonly team: string;
  /** Rows the panel lists (ClickUp pages by 100 and takes no page size; the host's 16 KiB cap usually cuts first). */
  readonly panelRows: number;
  /** Subtasks an open task shows. */
  readonly subtasks: number;
  /** Comments an open task shows. */
  readonly comments: number;
  /** Characters of notes or a comment the panel shows. */
  readonly textChars: number;
  /** Seconds a request may take. */
  readonly timeoutSeconds: number;
}

export const SETUP =
  "ClickUp is not connected. Run the palette action “Connect an HTTP API” with the address https://api.clickup.com/api/v2/, " +
  "your personal API token as the token (scheme plain: ClickUp takes the token bare in Authorization), or list consented GET, POST and PUT destinations under " +
  '"destinations" in the package settings.';

const DEFAULTS: Omit<Configuration, "destinations"> = {
  baseUrl: "",
  team: "",
  panelRows: 12,
  subtasks: 8,
  comments: 5,
  textChars: 1000,
  timeoutSeconds: 30,
};
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  panelRows: [1, 30],
  subtasks: [0, 25],
  comments: [0, 20],
  textChars: [100, 4000],
  timeoutSeconds: [1, 110],
};
const KNOWN = ["destinations", "baseUrl", "team", ...Object.keys(RANGES)];
/** A workspace, space, folder or list id: digits. */
export const NUM = /^\d{1,32}$/u;
/** A task id: ClickUp's short alphanumerics (`86a1b2c3d`) or a custom id such as `DEV-12`. */
export const TASK_ID = /^[A-Za-z0-9_-]{1,40}$/u;

const bad = (what: string): never => {
  throw new Error(`Invalid ClickUp configuration: ${what}`);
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
  const team = input["team"];
  if (team !== undefined) {
    if (typeof team !== "string" || (team !== "" && !NUM.test(team)))
      bad("team is a workspace id (digits), or empty");
    out["team"] = team;
  }
  return { ...(out as Omit<Configuration, "destinations">), destinations };
}
