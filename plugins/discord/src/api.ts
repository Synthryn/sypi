import { setTimeout as delay } from "node:timers/promises";
import { parseLenient } from "./lenient.ts";
import {
  channel,
  list,
  message,
  READABLE,
  record,
  text,
  type Channel,
  type Guild,
  type Message,
} from "./models.ts";

export interface HttpRequest {
  readonly method: "GET" | "POST";
  /** Path and query below the API root, `/channels/...`. */
  readonly path: string;
  /** The JSON body as text; empty for a GET. */
  readonly body: string;
  /** Whether the request sends a message: a failure then leaves the outcome unknown. */
  readonly mutating: boolean;
}
export interface HttpResponse {
  readonly status: number;
  /** Lower-cased names. */
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly truncated: boolean;
  /** Set when the host withheld the body (credentialed destination, redirect, encoding). */
  readonly withheld?: string;
}
export type Transport = (request: HttpRequest) => Promise<HttpResponse>;

/** `effects` is "none" unless a message may already have been delivered when it failed. */
export class DiscordError extends Error {
  constructor(
    reason: string,
    readonly effects: "none" | "unknown" = "none",
  ) {
    super(reason);
  }
}

/** Discord refuses a message of more than 2000 characters. */
export const MAX_TEXT = 2000;
export const SNOWFLAKE = /^\d{17,20}$/u;

const STATUS_HINT: Readonly<Record<number, string>> = {
  401: "Discord refused the token: store the bot token with the Bot scheme in the HTTP API connection",
  403: "the bot lacks access or a permission here (View Channel, Read Message History, Send Messages); check the channel's permissions for the bot",
  404: "no such channel or message, or the bot cannot see it",
};
const RETRIES = 2;
/** Guilds whose channels are listed; a bot in more is shown the first ones. */
const MAX_GUILDS = 10;

export interface Page<T> {
  readonly items: T[];
  /** There may be more than were fetched. */
  readonly more: boolean;
  /** True when the host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}

export class Discord {
  private readonly memo = new Map<string, Promise<unknown>>();
  constructor(
    private readonly http: Transport,
    /** The longest Retry-After, in milliseconds, that is waited out. */
    private readonly maxWaitMs = 20_000,
    private readonly sleep: (ms: number) => Promise<unknown> = delay,
  ) {}

  private once<T>(key: string, load: () => Promise<T>): Promise<T> {
    let found = this.memo.get(key) as Promise<T> | undefined;
    if (!found) {
      found = load();
      this.memo.set(key, found);
      // A failure is not cached: the next call asks again.
      found.catch(() => this.memo.delete(key));
    }
    return found;
  }

  /** One request; waits out a 429's Retry-After (twice at most) when it is short enough. */
  async call(
    method: HttpRequest["method"],
    path: string,
    payload?: unknown,
    mutating = false,
  ): Promise<{ data: unknown; truncated: boolean }> {
    const body = payload === undefined ? "" : JSON.stringify(payload);
    for (let attempt = 0; ; attempt++) {
      const response = await this.http({ method, path, body, mutating });
      if (response.status === 429) {
        const given = Number(
          response.headers["retry-after"] ??
            record(parseLenient(response.body || "null").value)["retry_after"],
        );
        const seconds = Number.isFinite(given) && given > 0 ? Math.ceil(given) : 1;
        // A rate-limited request was refused whole, so it is safe to repeat even when it posts.
        if (attempt >= RETRIES || seconds * 1000 > this.maxWaitMs)
          throw new DiscordError(
            `Discord's rate limit was reached on ${path.split("?")[0]}; try again in ${seconds} s.`,
          );
        await this.sleep(seconds * 1000);
        continue;
      }
      const ok = response.status >= 200 && response.status < 300;
      // A destination that withholds credentialed bodies still reports the status of a send.
      if (response.withheld && ok && mutating) return { data: {}, truncated: false };
      if (response.withheld)
        throw new DiscordError(
          `The host withheld the response body (${response.withheld}); the destination must allow credentialed response bodies.`,
        );
      // An acknowledgement (an interaction callback) answers 204 with nothing to read.
      if (ok && response.status === 204) return { data: {}, truncated: false };
      let parsed: { value: unknown; complete: boolean } = { value: undefined, complete: false };
      try {
        parsed = parseLenient(response.body);
      } catch {
        // handled below
      }
      const reason = record(parsed.value);
      // A server error may still have delivered the message; a client error did not.
      const unknown = mutating && response.status >= 500 ? "unknown" : "none";
      if (response.status < 200 || response.status >= 300)
        throw new DiscordError(
          [
            `HTTP ${response.status} from ${method} ${path.split("?")[0]}`,
            text(reason["message"]),
            STATUS_HINT[response.status],
          ]
            .filter((part) => part)
            .join(": "),
          unknown,
        );
      if (parsed.value === undefined)
        throw new DiscordError(
          "The response was empty or not JSON.",
          mutating ? "unknown" : "none",
        );
      return { data: parsed.value, truncated: response.truncated || !parsed.complete };
    }
  }

  /** The servers the bot is in. */
  guilds(): Promise<Guild[]> {
    return this.once("guilds", async () => {
      const { data } = await this.call("GET", "/users/@me/guilds?limit=200");
      return list(data)
        .map((raw) => ({ id: text(record(raw)["id"]), name: text(record(raw)["name"]) }))
        .filter((guild) => guild.id !== "")
        .slice(0, MAX_GUILDS);
    });
  }

  /** The text channels and the active threads of every server the bot is in, in the server's own order. */
  channels(): Promise<Channel[]> {
    return this.once("channels", async () => {
      const found: Channel[] = [];
      let failure: unknown;
      for (const guild of await this.guilds()) {
        try {
          const all = await this.call("GET", `/guilds/${guild.id}/channels`);
          const threads = await this.call("GET", `/guilds/${guild.id}/threads/active`).catch(
            () => ({ data: {} }),
          );
          const channels = list(all.data)
            .filter((raw) => READABLE.includes(Number(record(raw)["type"])))
            .toSorted((a, b) => Number(record(a)["position"]) - Number(record(b)["position"]));
          found.push(
            ...[...channels, ...list(record(threads.data)["threads"])].map((raw) =>
              channel(raw, guild),
            ),
          );
        } catch (error) {
          // A server whose channels cannot be listed is skipped, unless nothing could be.
          failure ??= error;
        }
      }
      if (found.length === 0 && failure) throw failure;
      return found.filter((entry) => entry.id !== "");
    });
  }

  /** The channel or thread a call means: an id, or a `#name` among every server's. */
  async resolve(ref: string): Promise<Channel> {
    const wanted = ref.trim().replace(/^#/u, "");
    const known = await this.channels();
    if (SNOWFLAKE.test(wanted)) {
      const found = known.find((entry) => entry.id === wanted);
      if (found) return found;
      // A thread that is no longer active, or a channel the listing missed.
      const { data } = await this.call("GET", `/channels/${wanted}`);
      const info = channel(data);
      return {
        ...info,
        guildName: known.find((entry) => entry.guildId === info.guildId)?.guildName ?? "",
        id: info.id || wanted,
      };
    }
    const lower = wanted.toLowerCase();
    const named = known.filter((entry) => entry.name.toLowerCase() === lower);
    if (named.length === 1 && named[0]) return named[0];
    if (named.length > 1)
      throw new DiscordError(
        `“${ref}” is in more than one place: ${named
          .map((entry) => `${entry.guildName} (${entry.id})`)
          .join(", ")}. Use the channel's id.`,
      );
    throw new DiscordError(
      `No channel “${ref}”. The bot sees: ${
        known
          .slice(0, 15)
          .map((entry) => `#${entry.name}`)
          .join(", ") || "none"
      }.`,
    );
  }

  /** A channel's or thread's newest messages, oldest first. */
  async history(channelId: string, limit: number): Promise<Page<Message>> {
    const { data, truncated } = await this.call(
      "GET",
      `/channels/${channelId}/messages?limit=${limit}`,
    );
    const items = list(data)
      .map(message)
      .filter((entry) => entry.id !== "");
    return { items: items.toReversed(), more: items.length >= limit, truncated };
  }

  /** Sends a message to the already-approved destination; returns where it landed. */
  async post(
    channelId: string,
    content: string,
    replyTo: string | undefined,
    components?: readonly unknown[],
  ) {
    const { data } = await this.call(
      "POST",
      `/channels/${channelId}/messages`,
      {
        content,
        ...(components ? { components } : {}),
        // The card shows the text; no mention in it may notify anyone.
        allowed_mentions: { parse: [] },
        ...(replyTo
          ? { message_reference: { message_id: replyTo, fail_if_not_exists: false } }
          : {}),
      },
      true,
    );
    return { id: text(record(data)["id"]) };
  }

  /** Acknowledges a button press without changing the message, so Discord does not show it as failed. */
  async acknowledge(interaction: string, token: string): Promise<void> {
    await this.call("POST", `/interactions/${interaction}/${token}/callback`, { type: 6 });
  }
}
