import { DiscordError, type Discord } from "./api.ts";
import type { Configuration } from "./config.ts";
import { plain, when, type Channel, type Message } from "./models.ts";
import type { Line, Opened } from "./session.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Args = Readonly<Record<string, unknown>>;
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** What the call found, so the panel can show what the tool just read; absent for the channel list. */
  readonly opened: Opened | undefined;
}

export const clip = (value: string, max: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
export function str(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new DiscordError(`${key} must be text`);
  return value;
}
const integer = (args: Args, key: string, fallback: number): number => {
  const value = args[key];
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new DiscordError(`${key} must be a positive integer`);
  return value as number;
};
const plural = (count: number, word: string) => `${count} ${count === 1 ? word : `${word}s`}`;
/** `#name`, or the id when the channel has no name. */
export const label = (found: Channel): string => (found.name === "" ? found.id : `#${found.name}`);
/** The name with its server, for a card that must say exactly where. */
export const place = (found: Channel): string =>
  `${label(found)}${found.guildName ? ` in ${found.guildName}` : ""}`;

/** What a message says: its text in plain words, or what it carries instead of text. */
const body = (entry: Message): string => {
  const said = plain(entry.content, entry.mentions).trim();
  const extras = [
    ...entry.files.map((name) => `[file: ${name}]`),
    ...(entry.embeds > 0 ? [`[${plural(entry.embeds, "embed")}]`] : []),
  ].join(" ");
  return [said, extras].filter((part) => part !== "").join(" ") || "(no text)";
};
export const lines = (found: readonly Message[], home: Channel): Line[] =>
  found.map((entry) => ({
    id: entry.id,
    channelId: home.id,
    who: entry.author,
    when: when(entry.timestamp),
    body: body(entry),
    thread: entry.thread?.id ?? "",
    threadName: entry.thread?.name ?? "",
    replies: entry.thread?.messages ?? 0,
  }));

function table(
  type: string,
  summary: string,
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  truncated: boolean,
  notes: readonly string[],
  opened: Opened | undefined,
): ToolResult {
  return {
    output: {
      type,
      summary: clip(summary, 500),
      count: rows.length,
      truncated,
      columns: [...columns],
      rows: rows.slice(0, 50).map((row) => row.map((cell) => clip(cell, 1000))),
      notes: notes.slice(0, 10).map((note) => clip(note, 300)),
    },
    opened,
  };
}

/** Without a channel, the channels and threads the bot can see; with one, its recent messages. */
export async function readTool(
  args: Args,
  api: Discord,
  config: Configuration,
): Promise<ToolResult> {
  const ref = (str(args, "channel") ?? "").trim();
  if (ref === "") {
    const all = await api.channels();
    return table(
      "discord.channels",
      `${all.length} channels and threads in ${plural(new Set(all.map((entry) => entry.guildId)).size, "server")}`,
      ["Server", "Channel", "Kind", "Id"],
      all
        .slice(0, 50)
        .map((entry) => [
          entry.guildName,
          label(entry),
          entry.thread ? "thread" : "channel",
          entry.id,
        ]),
      all.length > 50,
      all.length > 50 ? ["Only the first 50 are listed; name a channel to read it."] : [],
      undefined,
    );
  }
  const where = await api.resolve(ref);
  const limit = integer(args, "limit", config.limit);
  const page = await api.history(where.id, limit);
  const found = lines(page.items, where);
  const empty = page.items.length > 0 && found.every((entry) => entry.body === "(no text)");
  return table(
    "discord.messages",
    `${plural(found.length, "message")} in ${place(where)}`,
    ["When", "Author", "Text", "Thread", "Id"],
    found.map((entry) => [
      entry.when,
      entry.who,
      entry.body,
      entry.thread ? `${entry.thread} (${entry.replies})` : "",
      entry.id,
    ]),
    page.truncated,
    [
      ...(page.more ? ["Older messages exist; raise limit (up to 50)."] : []),
      ...(empty
        ? [
            "Every message has no text: the bot probably lacks the Message Content intent (Developer Portal > Bot).",
          ]
        : []),
      ...(found.some((entry) => entry.thread)
        ? ["A Thread id is a channel: read it with the same tool."]
        : []),
    ],
    {
      kind: where.thread ? "thread" : "channel",
      title: `${label(where)}${where.guildName ? ` · ${where.guildName}` : ""}`,
      channelId: where.id,
      parentId: where.parentId,
      lines: found,
      more: page.more,
    },
  );
}
