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
  /** The API root; a GET and a POST destination must cover it. */
  readonly endpoint: string;
  /** Messages a read returns when the call gives no limit. */
  readonly limit: number;
  /** Channels the panel lists. */
  readonly panelChannels: number;
  /** Messages the panel shows of a channel or a thread. */
  readonly panelMessages: number;
  /** Characters of one message the panel shows. */
  readonly messageChars: number;
  /** Seconds a request may take. */
  readonly timeoutSeconds: number;
  /** The longest Retry-After, in seconds, the plugin waits out before it gives up. */
  readonly retryWaitSeconds: number;
  /** The Gateway address the channel connects to (`wss:`; a development build may use `ws:` on this machine). */
  readonly gateway: string;
  /** Guild channel ids where a mention is answered; empty means every channel the bot can see. */
  readonly channels: readonly string[];
  /** Where a mention is answered: as a reply to the message, or as a plain post in the channel. */
  readonly mentionReply: "reply" | "channel";
  /** Who may answer approvals (the host decides; the package only acknowledges their button presses). */
  readonly approvers: readonly string[];
}

export const SETUP =
  "Discord is not connected. Run the palette action “Connect an HTTP API” with the address https://discord.com/api/v10, " +
  "your bot token and the scheme `Bot` (Discord wants the word Bot before the token). " +
  'Or list consented GET and POST destinations under "destinations" in the package settings.';

const DEFAULTS: Omit<Configuration, "destinations"> = {
  endpoint: "https://discord.com/api/v10",
  limit: 15,
  panelChannels: 20,
  panelMessages: 8,
  messageChars: 400,
  timeoutSeconds: 30,
  retryWaitSeconds: 20,
  gateway: "wss://gateway.discord.gg",
  channels: [],
  mentionReply: "reply",
  approvers: [],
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
/** `discordSenders` and `discordApprovers` are read by the host (who may message the bot, who may answer approvals). */
const KNOWN = [
  "destinations",
  "endpoint",
  "gateway",
  "discordSenders",
  "discordApprovers",
  "discordChannels",
  "discordMentionReply",
  ...Object.keys(RANGES),
];

const bad = (what: string): never => {
  throw new Error(`Invalid Discord configuration: ${what}`);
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
  const gateway = input["gateway"];
  if (gateway !== undefined) {
    if (typeof gateway !== "string" || !URL.canParse(gateway) || !/^wss?:\/\//iu.test(gateway))
      bad("gateway must be a ws(s) URL");
    const url = new URL(gateway as string);
    if (url.username || url.password || url.search || url.hash)
      bad("gateway must have no credentials, query or fragment");
    out["gateway"] = url.href.replace(/\/+$/u, "");
  }
  const channels = input["discordChannels"];
  if (channels !== undefined) {
    if (typeof channels !== "string") bad("discordChannels is text");
    out["channels"] = (channels as string).split(/[\s,]+/u).filter((id) => id !== "");
  }
  const reply = input["discordMentionReply"];
  if (reply !== undefined) {
    if (reply !== "reply" && reply !== "channel") bad("discordMentionReply is reply or channel");
    out["mentionReply"] = reply;
  }
  const approvers = input["discordApprovers"];
  if (approvers !== undefined) {
    if (typeof approvers !== "string") bad("discordApprovers is text");
    out["approvers"] = (approvers as string).split(/[\s,]+/u).filter((id) => id !== "");
  }
  return { ...(out as Omit<Configuration, "destinations">), destinations };
}
