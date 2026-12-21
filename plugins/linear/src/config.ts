import { isPluginHostId } from "@synthryn/sypi/sdk/host";

/** A consented endpoint: the folder prefix (or exact URL) one method may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly url: string;
}
export const TYPES = [
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
] as const;
export const TONES = ["neutral", "info", "success", "warning", "danger"] as const;
export type Tone = (typeof TONES)[number];
export const CLIENT_BUTTONS = ["insert", "copy"] as const;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** Package settings: the consented destinations (written by the guided setup) and every choice about what is shown. */
export interface Configuration {
  readonly destinations: readonly Destination[];
  /** The GraphQL endpoint every request goes to; a POST destination must cover it. */
  readonly endpoint: string;
  /** Team key used when a call names none; empty means every team. */
  readonly team: string;
  /** Rows a list returns when the call gives no limit. */
  readonly limit: number;
  /** Issues the panel fetches before grouping them by state. */
  readonly panelFetch: number;
  /** Issues listed under each state in the panel. */
  readonly panelItems: number;
  /** Comments an issue view returns. */
  readonly commentsShown: number;
  /** Characters of an issue's description kept. */
  readonly descriptionChars: number;
  /** Seconds a request may take. */
  readonly timeoutSeconds: number;
  /** State types that count as open in the panel, in the order the panel lists them. */
  readonly openTypes: readonly string[];
  /** Whether the linked issue is noted to the model on each request. */
  readonly linkInPrompt: boolean;
  /** Whether the linked issue shows in the status line. */
  readonly statusSegment: boolean;
  /** Whether the status line and the panel's chips are coloured by the state type. */
  readonly tones: boolean;
  /** Status line text: {identifier}, {state}, {title}. */
  readonly segmentFormat: string;
  /** Chip colour of a state type. */
  readonly stateTones: Readonly<Record<string, Tone>>;
  /** The buttons that fill the message or copy: "insert" the identifier, "copy" the link. */
  readonly clientButtons: readonly string[];
}

export const SETUP =
  "Linear is not connected. Run the palette action “Connect an HTTP API” with the address https://api.linear.app " +
  "and your Linear API key as the token (use the `plain` scheme: Linear takes a personal API key bare in the Authorization header), or list a consented POST destination " +
  'under "destinations" in the package settings.';

const DEFAULTS: Omit<Configuration, "destinations"> = {
  endpoint: "https://api.linear.app/graphql",
  team: "",
  limit: 10,
  panelFetch: 50,
  panelItems: 5,
  commentsShown: 5,
  descriptionChars: 1500,
  timeoutSeconds: 30,
  openTypes: ["started", "unstarted", "backlog", "triage"],
  linkInPrompt: true,
  statusSegment: true,
  tones: true,
  segmentFormat: "{identifier} · {state}",
  stateTones: {
    triage: "warning",
    backlog: "neutral",
    unstarted: "info",
    started: "warning",
    completed: "success",
    canceled: "danger",
  },
  clientButtons: ["insert", "copy"],
};
/** What the panel draws with while the package has no destination: its notice says how to connect. */
export const UNCONNECTED: Configuration = { ...DEFAULTS, destinations: [] };
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  limit: [1, 20],
  panelFetch: [10, 100],
  panelItems: [1, 10],
  commentsShown: [0, 10],
  descriptionChars: [100, 4000],
  timeoutSeconds: [1, 110],
};
const FLAGS = ["linkInPrompt", "statusSegment", "tones"] as const;
const KNOWN = [
  "destinations",
  "endpoint",
  "team",
  "openTypes",
  "segmentFormat",
  "stateTones",
  "clientButtons",
  ...Object.keys(RANGES),
  ...FLAGS,
];

const bad = (what: string): never => {
  throw new Error(`Invalid Linear configuration: ${what}`);
};
const record = (value: unknown, what: string): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : bad(what);
const oneOf = (list: readonly string[], value: unknown): boolean =>
  typeof value === "string" && list.includes(value);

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
  const endpoint = input["endpoint"];
  if (endpoint !== undefined) {
    if (typeof endpoint !== "string" || !URL.canParse(endpoint) || !/^https?:\/\//iu.test(endpoint))
      bad("endpoint must be an http(s) URL");
    const url = new URL(endpoint as string);
    if (url.username || url.password || url.search || url.hash)
      bad("endpoint must have no credentials, query or fragment");
    out["endpoint"] = url.href;
  }
  const team = input["team"];
  if (team !== undefined) {
    if (typeof team !== "string" || !/^[A-Za-z0-9_-]{0,32}$/u.test(team))
      bad("team must be a team key such as ENG");
    out["team"] = (team as string).toUpperCase();
  }
  const segment = input["segmentFormat"];
  if (segment !== undefined) {
    if (typeof segment !== "string" || segment.length > 100)
      bad("segmentFormat must be short text");
    out["segmentFormat"] = segment;
  }
  const types = input["openTypes"];
  if (types !== undefined) {
    if (!Array.isArray(types) || types.length > 6 || !types.every((t) => oneOf(TYPES, t)))
      bad(`openTypes must be a list of state types: ${TYPES.join(", ")}`);
    out["openTypes"] = types;
  }
  const tones = input["stateTones"];
  if (tones !== undefined) {
    const given = record(tones, "stateTones must be an object");
    for (const [type, tone] of Object.entries(given))
      if (!oneOf(TYPES, type) || !oneOf(TONES, tone))
        bad(`stateTones maps a state type to one of ${TONES.join(", ")}`);
    out["stateTones"] = { ...DEFAULTS.stateTones, ...given };
  }
  const buttons = input["clientButtons"];
  if (buttons !== undefined) {
    if (!Array.isArray(buttons) || !buttons.every((b) => oneOf(CLIENT_BUTTONS, b)))
      bad(`clientButtons is a list of: ${CLIENT_BUTTONS.join(", ")}`);
    out["clientButtons"] = buttons;
  }
  return { ...(out as Omit<Configuration, "destinations">), destinations };
}
