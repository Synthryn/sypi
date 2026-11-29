import { SlackError, type Slack } from "./api.ts";
import type { Configuration } from "./config.ts";
import { mentioned, plain, when, type Channel, type Message } from "./models.ts";
import type { Line, Opened } from "./session.ts";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Args = Readonly<Record<string, unknown>>;
export interface ToolResult {
  readonly output: { [key: string]: Json };
  /** What the call found, so the panel can show what the tool just read. */
  readonly opened: Opened;
}

export const clip = (value: string, max: number): string => {
  const line = value.replaceAll(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
export function str(args: Args, key: string): string | undefined {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new SlackError(`${key} must be text`);
  return value;
}
const integer = (args: Args, key: string, fallback: number): number => {
  const value = args[key];
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new SlackError(`${key} must be a positive integer`);
  return value as number;
};
const plural = (count: number, word: string, many = `${word}s`) =>
  `${count} ${count === 1 ? word : many}`;
/** `#name`, or the name alone for a direct message; the id when the name is unknown. */
export const label = (found: Channel): string =>
  found.name === "" ? found.id : found.name.startsWith("dm-") ? found.name : `#${found.name}`;

/** Messages as plain lines: user ids and mentions replaced by names (the ones that could be looked up). */
export async function lines(
  api: Slack,
  found: readonly Message[],
  home: Channel | undefined,
): Promise<Line[]> {
  const names = await api.names(found.flatMap((entry) => [entry.user, ...mentioned(entry.text)]));
  return found.map((entry) => {
    const where = entry.channel ?? home;
    return {
      ts: entry.ts,
      thread: entry.thread || entry.ts,
      channelId: where?.id ?? "",
      channelName: where ? label(where) : "",
      who: names.get(entry.user) ?? entry.user,
      when: when(entry.ts),
      body: plain(entry.text, names) || "(no text)",
      replies: entry.replies,
    };
  });
}

function table(
  type: string,
  summary: string,
  columns: readonly string[],
  rows: readonly (readonly string[])[],
  truncated: boolean,
  notes: readonly string[],
  opened: Opened,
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

export async function readTool(
  tool: string,
  args: Args,
  api: Slack,
  config: Configuration,
): Promise<ToolResult> {
  if (tool === "slack_search") {
    const query = (str(args, "query") ?? "").trim();
    if (query === "") throw new SlackError("query is required");
    const limit = integer(args, "limit", config.limit);
    const page = await api.search(query, Math.min(limit, 20));
    const found = await lines(api, page.items, undefined);
    return table(
      "slack.search",
      `${plural(found.length, "match", "matches")} for “${query}”`,
      ["When", "Channel", "Author", "Text", "Ts"],
      found.map((entry) => [entry.when, entry.channelName, entry.who, entry.body, entry.ts]),
      page.truncated,
      page.more
        ? [`More than ${limit} match; narrow the query (in:#channel, from:@name, after:date).`]
        : [],
      {
        kind: "search",
        title: `Search: ${clip(query, 80)}`,
        query,
        channelId: "",
        thread: "",
        lines: found,
        more: page.more,
      },
    );
  }
  if (tool !== "slack_read_channel") throw new SlackError(`Unknown tool ${tool}`);
  const where = await api.resolve(str(args, "channel") ?? "", config.channelTypes);
  const limit = integer(args, "limit", config.limit);
  const thread = str(args, "thread_ts") ?? "";
  const page = thread
    ? await api.replies(where.id, thread, limit)
    : await api.history(where.id, limit);
  const found = await lines(api, page.items, where);
  return table(
    "slack.messages",
    `${plural(found.length, "message")} in ${label(where)}${thread ? ` (thread ${thread})` : ""}`,
    ["When", "Author", "Text", "Replies", "Ts"],
    found.map((entry) => [entry.when, entry.who, entry.body, String(entry.replies), entry.ts]),
    page.truncated,
    page.more
      ? [`Older messages exist; raise limit (up to 50)${thread ? "" : " or read a thread"}.`]
      : [],
    {
      kind: thread ? "thread" : "channel",
      title: `${label(where)}${thread ? ` · thread ${when(thread)}` : ""}`,
      query: "",
      channelId: where.id,
      thread,
      lines: found,
      more: page.more,
    },
  );
}
