import { isPluginHostId } from "@synthryn/sypi/sdk/host";

/** A consented endpoint: the folder prefix (or exact URL) one method may reach. */
export interface Destination {
  readonly destinationId: string;
  readonly destinationRevision: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly url: string;
}
const CHANNEL_TYPES = ["public_channel", "private_channel", "mpim", "im"] as const;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

/** Package settings: the consented destinations (written by the guided setup) and every choice about what is shown. */
export interface Configuration {
  readonly destinations: readonly Destination[];
  /** The Web API root; every call is a POST to `<endpoint>/<method>`, which a POST destination must cover. */
  readonly endpoint: string;
  /** Messages a read returns when the call gives no limit. */
  readonly limit: number;
  /** Channels the panel lists. */
  readonly panelChannels: number;
  /** Messages the panel shows of a channel, a thread or a search. */
  readonly panelMessages: number;
  /** Characters of one message the panel shows. */
  readonly messageChars: number;
  /** Seconds a request may take. */
  readonly timeoutSeconds: number;
  /** The longest Retry-After, in seconds, the plugin waits out before it gives up. */
  readonly retryWaitSeconds: number;
  /** The kinds of conversation the channel list holds. */
  readonly channelTypes: readonly string[];
}

export const SETUP =
  "Slack is not connected. Run the palette action “Connect an HTTP API” with the address https://slack.com/api and no token, " +
  "then enter your Slack token (a bot token xoxb-… or a user token xoxp-…, needed for search) under Settings → Plugins → Package secrets → Slack token. " +
  'Or list a consented POST destination under "destinations" in the package settings.';

const DEFAULTS: Omit<Configuration, "destinations"> = {
  endpoint: "https://slack.com/api",
  limit: 15,
  panelChannels: 20,
  panelMessages: 8,
  messageChars: 400,
  timeoutSeconds: 30,
  retryWaitSeconds: 20,
  channelTypes: ["public_channel", "private_channel", "mpim"],
};
/** What the panel draws with while the package has no destination: its notice says how to connect. */
export const UNCONNECTED: Configuration = { ...DEFAULTS, destinations: [] };
const RANGES: Readonly<Record<string, readonly [number, number]>> = {
  limit: [1, 50],
  panelChannels: [1, 30],
  panelMessages: [1, 20],
  messageChars: [50, 1000],
  timeoutSeconds: [1, 110],
  retryWaitSeconds: [0, 60],
};
/** `slackSenders` and `slackApprovers` are read by the host (who may message the app, who may answer approvals). */
const KNOWN = [
  "destinations",
  "endpoint",
  "channelTypes",
  "slackSenders",
  "slackApprovers",
  ...Object.keys(RANGES),
];

const bad = (what: string): never => {
  throw new Error(`Invalid Slack configuration: ${what}`);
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
  const endpoint = input["endpoint"];
  if (endpoint !== undefined) {
    if (typeof endpoint !== "string" || !URL.canParse(endpoint) || !/^https?:\/\//iu.test(endpoint))
      bad("endpoint must be an http(s) URL");
    const url = new URL(endpoint as string);
    if (url.username || url.password || url.search || url.hash)
      bad("endpoint must have no credentials, query or fragment");
    out["endpoint"] = url.href.replace(/\/+$/u, "");
  }
  const types = input["channelTypes"];
  if (types !== undefined) {
    if (
      !Array.isArray(types) ||
      types.length === 0 ||
      !types.every((t) => (CHANNEL_TYPES as readonly unknown[]).includes(t))
    )
      bad(`channelTypes is a non-empty list of: ${CHANNEL_TYPES.join(", ")}`);
    out["channelTypes"] = types;
  }
  return { ...(out as Omit<Configuration, "destinations">), destinations };
}
