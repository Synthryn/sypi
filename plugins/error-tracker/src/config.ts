import { isPluginHostId } from "sypi/sdk/host";

/** A consented endpoint: the folder prefix (or exact URL) one method may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly url: string;
}
export const TONES = ["neutral", "info", "success", "warning", "danger"] as const;
export type Tone = (typeof TONES)[number];
export const LEVELS = ["fatal", "error", "warning", "info", "debug"] as const;
export const STATUSES = ["unresolved", "resolved", "ignored"] as const;
export const SORTS = ["date", "new", "freq", "user"] as const;
export const CLIENT_BUTTONS = ["insert", "copy"] as const;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** Where a frame's path is rewritten before it is looked for in the workspace. */
export interface PathMap {
  readonly from: string;
  readonly to: string;
}

/** Package settings: the consented destinations (written by the guided setup) and every choice about what is shown. */
export interface Configuration {
  readonly destinations: readonly Destination[];
  /** The service root, such as https://errors.example.org; empty means the address of the GET destination. */
  readonly baseUrl: string;
  /** Organization slug; empty means the only organization the token can see. */
  readonly organization: string;
  /** Project (slug, name or id) used when a call names none; empty means every project. */
  readonly project: string;
  /** Environment used when a call names none; empty means every environment. */
  readonly environment: string;
  /** The search a list starts from, in the service's issue search syntax. */
  readonly query: string;
  readonly sort: string;
  /** How far back counts reach, such as 24h or 14d; empty leaves it to the service. */
  readonly statsPeriod: string;
  /** Rows a list returns when the call gives no limit. */
  readonly limit: number;
  /** Issues the panel fetches before grouping them by project. */
  readonly panelFetch: number;
  /** Issues listed under each project in the panel. */
  readonly panelItems: number;
  readonly timeoutSeconds: number;
  /** Frames an issue view lists, the newest first. */
  readonly framesShown: number;
  /** Whether frames of the application's own code are preferred over library frames. */
  readonly inAppOnly: boolean;
  /** Lines of code shown before and after the failing line. */
  readonly frameContext: number;
  /** Whether workspace files are read to show the failing line (otherwise the event's own context is used). */
  readonly localFiles: boolean;
  /** Fewest trailing path segments that must match a workspace file when a frame's path is longer than the file's. */
  readonly mapMinSegments: number;
  readonly pathMap: readonly PathMap[];
  /** Drawn in front of the failing line. */
  readonly markGlyph: string;
  /** Whether a button opens a mapped frame in the editor. */
  readonly openButton: boolean;
  /** The buttons that fill the message or copy: "insert" the request to fix, "copy" the link. */
  readonly clientButtons: readonly string[];
  /** The message the fix button puts in the composer: {id} {project} {title} {culprit} {frame} {count} {level} {link}. */
  readonly fixTemplate: string;
  readonly levelTones: Readonly<Record<string, Tone>>;
  readonly statusTones: Readonly<Record<string, Tone>>;
}

export const SETUP =
  "The error tracker is not connected. Run the palette action “Connect an HTTP API” with the address of your " +
  "service (for example https://errors.example.org) and an auth token, then set the organization in the package settings, " +
  'or list consented GET and PUT destinations under "destinations".';

const DEFAULTS: Omit<Configuration, "destinations"> = {
  baseUrl: "",
  organization: "",
  project: "",
  environment: "",
  query: "is:unresolved",
  sort: "date",
  statsPeriod: "",
  limit: 10,
  panelFetch: 30,
  panelItems: 5,
  timeoutSeconds: 30,
  framesShown: 8,
  inAppOnly: true,
  frameContext: 3,
  localFiles: true,
  mapMinSegments: 2,
  pathMap: [],
  markGlyph: ">",
  openButton: true,
  clientButtons: ["insert", "copy"],
  fixTemplate:
    "Fix this error from {project} ({id}, {count} events): {title}. It is raised at {frame}. Details: {link}",
  levelTones: {
    fatal: "danger",
    error: "danger",
    warning: "warning",
    info: "info",
    debug: "neutral",
  },
  statusTones: { unresolved: "warning", resolved: "success", ignored: "neutral" },
};
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  limit: [1, 25],
  panelFetch: [5, 100],
  panelItems: [1, 10],
  timeoutSeconds: [1, 110],
  framesShown: [1, 30],
  frameContext: [0, 10],
  mapMinSegments: [1, 8],
};
const FLAGS = ["inAppOnly", "localFiles", "openButton"] as const;
/** Free text settings and the longest each may be. */
const TEXTS: Readonly<Record<string, number>> = {
  environment: 64,
  query: 200,
  statsPeriod: 8,
  markGlyph: 4,
  fixTemplate: 400,
  project: 128,
};
const KNOWN = [
  "destinations",
  "baseUrl",
  "organization",
  "sort",
  "pathMap",
  "clientButtons",
  "levelTones",
  "statusTones",
  ...Object.keys(RANGES),
  ...Object.keys(TEXTS),
  ...FLAGS,
];

const bad = (what: string): never => {
  throw new Error(`Invalid error tracker configuration: ${what}`);
};
const record = (value: unknown, what: string): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : bad(what);
const oneOf = (list: readonly string[], value: unknown): boolean =>
  typeof value === "string" && list.includes(value);
const printable = (value: string) => !/[\p{Cc}]/u.test(value);

function destination(entry: unknown): Destination {
  const item = record(entry, "a destination must be an object");
  const { destinationId, destinationRevision, method, url } = item;
  if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
    bad("a destination needs destinationId and destinationRevision");
  if (!oneOf(METHODS, method)) bad("a destination method is unknown");
  if (typeof url !== "string" || !URL.canParse(url) || !/^https?:/iu.test(url))
    bad("a destination url must be an http(s) URL");
  return {
    destinationId: String(destinationId),
    destinationRevision: String(destinationRevision),
    method: method as Destination["method"],
    url: String(url),
  };
}

function tones(given: unknown, names: readonly string[], key: string): Record<string, Tone> {
  const entries = Object.entries(record(given, `${key} must be an object`));
  for (const [name, tone] of entries)
    if (!oneOf(names, name) || !oneOf(TONES, tone))
      bad(`${key} maps one of ${names.join(", ")} to one of ${TONES.join(", ")}`);
  return Object.fromEntries(entries) as Record<string, Tone>;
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
  for (const key of FLAGS) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "boolean") bad(`${key} must be true or false`);
    out[key] = given;
  }
  for (const [key, max] of Object.entries(TEXTS)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "string" || given.length > max || !printable(given))
      bad(`${key} must be one line of up to ${max} characters`);
    out[key] = given;
  }
  if (!/^(\d+[smhdw])?$/u.test(String(out["statsPeriod"])))
    bad("statsPeriod is a number and s, m, h, d or w, such as 14d");
  const base = input["baseUrl"];
  if (base !== undefined) {
    if (typeof base !== "string" || !URL.canParse(base) || !/^https?:\/\//iu.test(base))
      bad("baseUrl must be an http(s) URL");
    const url = new URL(base as string);
    if (url.username || url.password || url.search || url.hash)
      bad("baseUrl must have no credentials, query or fragment");
    out["baseUrl"] = url.href.replace(/\/+$/u, "");
  }
  const organization = input["organization"];
  if (organization !== undefined) {
    if (typeof organization !== "string" || !/^[A-Za-z0-9_.-]{0,100}$/u.test(organization))
      bad("organization must be the organization slug");
    out["organization"] = organization;
  }
  const sort = input["sort"];
  if (sort !== undefined) {
    if (!oneOf(SORTS, sort)) bad(`sort is one of ${SORTS.join(", ")}`);
    out["sort"] = sort;
  }
  const buttons = input["clientButtons"];
  if (buttons !== undefined) {
    if (!Array.isArray(buttons) || !buttons.every((b) => oneOf(CLIENT_BUTTONS, b)))
      bad(`clientButtons is a list of: ${CLIENT_BUTTONS.join(", ")}`);
    out["clientButtons"] = buttons;
  }
  const map = input["pathMap"];
  if (map !== undefined) {
    if (!Array.isArray(map) || map.length > 16) bad("pathMap must be a list of up to 16");
    out["pathMap"] = (map as unknown[]).map((entry) => {
      const item = record(entry, "a pathMap entry is {from, to}");
      if (Object.keys(item).some((key) => key !== "from" && key !== "to"))
        bad("a pathMap entry holds from and to only");
      const { from, to } = item;
      if (typeof from !== "string" || from === "" || typeof to !== "string")
        bad("a pathMap entry needs from (text) and to (text)");
      return { from: String(from), to: String(to) };
    });
  }
  if (input["levelTones"] !== undefined)
    out["levelTones"] = {
      ...DEFAULTS.levelTones,
      ...tones(input["levelTones"], LEVELS, "levelTones"),
    };
  if (input["statusTones"] !== undefined)
    out["statusTones"] = {
      ...DEFAULTS.statusTones,
      ...tones(input["statusTones"], STATUSES, "statusTones"),
    };
  return { ...(out as Omit<Configuration, "destinations">), destinations };
}
