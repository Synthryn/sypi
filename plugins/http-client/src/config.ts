import { isPluginHostId } from "@synthryn/sypi/sdk/host";

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type Method = (typeof METHODS)[number];

/** A consented endpoint: the folder prefix (or exact URL) one method may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: Method;
  readonly url: string;
}

/** Package settings: the consented destinations (written by the guided setup) and every choice about what is shown. */
export interface Configuration {
  readonly destinations: readonly Destination[];
  /** Characters of a response body a result returns and the panel shows. */
  readonly bodyChars: number;
  /** Characters of a response body kept in the run history. */
  readonly historyBodyChars: number;
  /** Response headers listed in a result. */
  readonly headersShown: number;
  /** Whether JSON and HTML bodies are re-indented for reading. */
  readonly prettyPrint: boolean;
  /** Runs kept per request. */
  readonly historyKept: number;
  /** Runs listed in the panel and in a history result. */
  readonly historyShown: number;
  /** Saved requests listed in the panel and in a list result. */
  readonly requestsShown: number;
  /** Seconds a request may take. */
  readonly timeoutSeconds: number;
  /** The User-Agent header sent when a request sets none; empty sends none. */
  readonly userAgent: string;
  /** The collection used when a call names none. */
  readonly defaultCollection: string;
}

export const SETUP =
  "No HTTP API is connected. Run the palette action “Connect an HTTP API” (address, optional token), " +
  'or list consented destinations under "destinations" in the package settings.';

const DEFAULTS: Omit<Configuration, "destinations"> = {
  bodyChars: 6000,
  historyBodyChars: 3000,
  headersShown: 20,
  prettyPrint: true,
  historyKept: 10,
  historyShown: 5,
  requestsShown: 20,
  timeoutSeconds: 30,
  userAgent: "sypi-http-client",
  defaultCollection: "default",
};
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  bodyChars: [200, 12000],
  historyBodyChars: [200, 6000],
  headersShown: [0, 64],
  historyKept: [1, 30],
  historyShown: [1, 10],
  requestsShown: [1, 40],
  timeoutSeconds: [1, 110],
};
const KNOWN = [
  "destinations",
  "prettyPrint",
  "userAgent",
  "defaultCollection",
  ...Object.keys(RANGES),
];
export const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,47}$/u;

const bad = (what: string): never => {
  throw new Error(`Invalid HTTP client configuration: ${what}`);
};

/** The settings object, or the defaults with no destinations while the package is not connected. */
export function configuration(value: unknown): Configuration {
  if (value === null || value === undefined) return { ...DEFAULTS, destinations: [] };
  if (typeof value !== "object" || Array.isArray(value)) return bad("expected an object");
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) if (!KNOWN.includes(key)) bad(`unknown ${key}`);
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const [key, [min, max]] of Object.entries(RANGES)) {
    const given = input[key];
    if (given === undefined) continue;
    if (typeof given !== "number" || !Number.isSafeInteger(given) || given < min || given > max)
      bad(`${key} must be a whole number from ${min} to ${max}`);
    out[key] = given;
  }
  if (input["prettyPrint"] !== undefined) {
    if (typeof input["prettyPrint"] !== "boolean") bad("prettyPrint must be true or false");
    out["prettyPrint"] = input["prettyPrint"];
  }
  const agent = input["userAgent"];
  if (agent !== undefined) {
    if (typeof agent !== "string" || agent.length > 100 || /[\r\n]/u.test(agent))
      bad("userAgent must be short single-line text");
    out["userAgent"] = agent;
  }
  const collection = input["defaultCollection"];
  if (collection !== undefined) {
    if (typeof collection !== "string" || !NAME.test(collection))
      bad("defaultCollection must be a short name");
    out["defaultCollection"] = collection;
  }
  const listed = input["destinations"] ?? [];
  if (!Array.isArray(listed) || listed.length > 32) bad("destinations must be a list");
  const destinations = (listed as unknown[]).map((entry): Destination => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      return bad("a destination must be an object");
    const item = entry as Record<string, unknown>;
    const { destinationId, destinationRevision, method, url } = item;
    if (!isPluginHostId(destinationId) || !isPluginHostId(destinationRevision))
      return bad("a destination needs destinationId and destinationRevision");
    if (!METHODS.some((known) => known === method)) return bad("a destination method is unknown");
    if (typeof url !== "string" || !URL.canParse(url) || !/^https?:/iu.test(url))
      return bad("a destination url must be an http(s) URL");
    return {
      destinationId,
      destinationRevision,
      method: method as Method,
      url,
    };
  });
  return { ...(out as Omit<Configuration, "destinations">), destinations };
}
