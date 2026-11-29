/**
 * Compact shapes built from Discord's REST answers. The host may cut a response at its size cap, so every
 * field is optional on the wire and falls back to "" (or 0) here.
 */
type Json = Record<string, unknown>;
export const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
export const text = (value: unknown): string => (typeof value === "string" ? value : "");
export const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const count = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;

export interface Guild {
  id: string;
  name: string;
}
export interface Channel {
  id: string;
  name: string;
  /** A thread lives in a parent channel and is read and posted to like one. */
  thread: boolean;
  guildId: string;
  /** Filled by the listing (the answer for one channel carries only the guild's id). */
  guildName: string;
  parentId: string;
}
export interface Message {
  /** The message's snowflake id; a reply points at it. */
  id: string;
  author: string;
  content: string;
  /** ISO 8601 UTC, as Discord sends it. */
  timestamp: string;
  /** Attachment file names and the number of embeds: all that can be said of them in text. */
  files: string[];
  embeds: number;
  /** The thread started from this message. */
  thread: { id: string; name: string; messages: number } | undefined;
  /** Display names of the users the text mentions, by id. */
  mentions: ReadonlyMap<string, string>;
}

const THREAD_TYPES = [10, 11, 12];
/** Text and announcement channels, plus threads: where messages can be read and posted. */
export const READABLE = [0, 5, ...THREAD_TYPES];

export const channel = (value: unknown, guild?: Guild): Channel => {
  const raw = record(value);
  return {
    id: text(raw["id"]),
    name: text(raw["name"]),
    thread: THREAD_TYPES.includes(Number(raw["type"])),
    guildId: text(raw["guild_id"]) || guild?.id || "",
    guildName: guild?.name ?? "",
    parentId: text(raw["parent_id"]),
  };
};

const who = (user: unknown): string => {
  const raw = record(user);
  return text(raw["global_name"]) || text(raw["username"]) || text(raw["id"]);
};
export function message(value: unknown): Message {
  const raw = record(value);
  const thread = record(raw["thread"]);
  return {
    id: text(raw["id"]),
    author: who(raw["author"]),
    content: text(raw["content"]),
    timestamp: text(raw["timestamp"]),
    files: list(raw["attachments"])
      .map((entry) => text(record(entry)["filename"]))
      .filter((name) => name !== ""),
    embeds: list(raw["embeds"]).length,
    thread:
      text(thread["id"]) === ""
        ? undefined
        : {
            id: text(thread["id"]),
            name: text(thread["name"]),
            messages: count(thread["message_count"]),
          },
    mentions: new Map(
      list(raw["mentions"]).map((user) => [text(record(user)["id"]), who(user)] as const),
    ),
  };
}

/** "2026-11-20 10:30" in UTC for a Discord timestamp. */
export const when = (timestamp: string): string =>
  /^\d{4}-\d\d-\d\dT\d\d:\d\d/u.test(timestamp) ? timestamp.slice(0, 16).replace("T", " ") : "";

/** Discord's markup as plain words: mentions as names, emoji as :name:, times as UTC text. */
export function plain(body: string, mentions: ReadonlyMap<string, string>): string {
  return body
    .replaceAll(/<@!?(\d+)>/gu, (_, id: string) => `@${mentions.get(id) ?? id}`)
    .replaceAll(/<@&\d+>/gu, "@role")
    .replaceAll(/<#\d+>/gu, "#channel")
    .replaceAll(/<a?:(\w+):\d+>/gu, ":$1:")
    .replaceAll(/<t:(-?\d{1,12})(?::[tTdDfFR])?>/gu, (_, seconds: string) =>
      when(new Date(Number(seconds) * 1000).toISOString()),
    );
}
