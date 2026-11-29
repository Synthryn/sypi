/**
 * Compact shapes built from Slack's Web API answers. The host may cut a response at its size cap, so every
 * field is optional on the wire and falls back to "" (or 0) here.
 */
type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const count = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;

export interface Channel {
  id: string;
  name: string;
  /** A private channel or a group conversation. */
  private: boolean;
  members: number;
}
export interface Message {
  /** Slack's timestamp, the message's id within its channel: seconds.microseconds. */
  ts: string;
  /** The channel the message is in; set for search hits (a channel's own messages leave it empty). */
  channel: Channel | undefined;
  user: string;
  text: string;
  replies: number;
  /** The thread the message belongs to; equal to `ts` for a thread's first message. */
  thread: string;
  permalink: string;
}

export function channel(value: unknown): Channel {
  const raw = record(value);
  const user = text(raw["user"]);
  return {
    id: text(raw["id"]),
    name: text(raw["name"]) || (user ? `dm-${user}` : ""),
    private: raw["is_private"] === true || raw["is_mpim"] === true || raw["is_im"] === true,
    members: count(raw["num_members"]),
  };
}
export function message(value: unknown): Message {
  const raw = record(value);
  const user = text(raw["user"]) || text(raw["username"]) || text(raw["bot_id"]);
  const found = record(raw["channel"]);
  return {
    ts: text(raw["ts"]),
    channel: typeof raw["channel"] === "object" ? channel(found) : undefined,
    user,
    text: text(raw["text"]),
    replies: count(raw["reply_count"]),
    thread: text(raw["thread_ts"]),
    permalink: text(raw["permalink"]),
  };
}

/** "2026-11-20 10:30" in UTC for a Slack timestamp. */
export const when = (ts: string): string => {
  const seconds = Number(ts);
  return Number.isFinite(seconds) && seconds > 0
    ? new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ")
    : "";
};

const MENTION = /<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/gu;
/** The user ids a message text mentions. */
export const mentioned = (body: string): string[] =>
  [...body.matchAll(MENTION)].flatMap((hit) => (hit[1] ? [hit[1]] : []));

/** Slack's markup as plain words: mentions as names, links as their label, entities decoded. */
export function plain(body: string, names: ReadonlyMap<string, string>): string {
  return body
    .replaceAll(MENTION, (_, id: string) => `@${names.get(id) ?? id}`)
    .replaceAll(/<#[CG][A-Z0-9]+\|([^>]*)>/gu, "#$1")
    .replaceAll(/<!(here|channel|everyone)(?:\|[^>]*)?>/gu, "@$1")
    .replaceAll(/<!subteam\^[A-Z0-9]+\|([^>]*)>/gu, "$1")
    .replaceAll(/<((?:https?|mailto):[^|>]+)\|([^>]+)>/gu, "$2 ($1)")
    .replaceAll(/<((?:https?|mailto):[^>]+)>/gu, "$1")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}
