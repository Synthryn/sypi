import { setTimeout as delay } from "node:timers/promises";
import { parseLenient } from "./lenient.ts";
import { channel, list, message, record, text, type Channel, type Message } from "./models.ts";

export interface HttpRequest {
  /** The Web API method, e.g. chat.postMessage. */
  readonly method: string;
  readonly params: Readonly<Record<string, string>>;
  /** Whether the call sends a message: a failure then leaves the outcome unknown. */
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
export class SlackError extends Error {
  constructor(
    reason: string,
    readonly effects: "none" | "unknown" = "none",
    readonly code?: string,
  ) {
    super(reason);
  }
}

/** The host takes a request body of 16 KiB; the token and the form's own separators take the rest. */
export const MAX_FORM = 15_000;
export const encodedLength = (params: Readonly<Record<string, string>>): number =>
  new URLSearchParams(params).toString().length;

const HINT: Readonly<Record<string, string>> = {
  invalid_auth: "the token is wrong, revoked or from another workspace",
  not_authed: "no token was sent",
  token_revoked: "the token was revoked",
  token_expired: "the token expired",
  account_inactive: "the token's account is deactivated",
  not_allowed_token_type:
    "this needs a user token (xoxp-…) with the search:read scope; a bot token cannot do it",
  not_in_channel:
    "the app is not in that channel: invite it with /invite @your-app, or add the chat:write.public scope",
  channel_not_found: "no such channel, or the token cannot see it",
  is_archived: "the channel is archived",
  msg_too_long: "Slack refused the message as too long",
  restricted_action: "a workspace rule forbids this",
  access_denied: "the token may not do this",
};
const RETRIES = 2;

export interface Page<T> {
  readonly items: T[];
  /** Slack says there are more than were fetched. */
  readonly more: boolean;
  /** True when the host cut the response at its size cap, so some rows are missing. */
  readonly truncated: boolean;
}
const USER_ID = /^[UW][A-Z0-9]{6,}$/u;
const CHANNEL_ID = /^[CGD][A-Z0-9]{8,}$/u;

export class Slack {
  private readonly memo = new Map<string, Promise<unknown>>();
  private namesFailed = false;
  constructor(
    private readonly http: Transport,
    /** The longest Retry-After, in milliseconds, that is waited out. */
    private readonly maxWaitMs = 20_000,
    private readonly sleep: (ms: number) => Promise<unknown> = delay,
    /** Display names by user id; the caller keeps it across calls so a name is looked up once. */
    private readonly users = new Map<string, string>(),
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

  /** Calls one Web API method; waits out a 429's Retry-After (twice at most) when it is short enough. */
  async call(
    method: string,
    params: Readonly<Record<string, string>> = {},
    mutating = false,
  ): Promise<{ data: Record<string, unknown>; truncated: boolean }> {
    for (let attempt = 0; ; attempt++) {
      const response = await this.http({ method, params, mutating });
      if (response.status === 429) {
        const given = Number(response.headers["retry-after"]);
        const seconds = Number.isFinite(given) && given > 0 ? Math.ceil(given) : 1;
        // A rate-limited call was refused whole, so it is safe to repeat even when it posts.
        if (attempt >= RETRIES || seconds * 1000 > this.maxWaitMs)
          throw new SlackError(
            `Slack's rate limit was reached on ${method}; try again in ${seconds} s.`,
          );
        await this.sleep(seconds * 1000);
        continue;
      }
      if (response.withheld)
        throw new SlackError(
          `The host withheld the response body (${response.withheld}); the destination must allow response bodies.`,
        );
      let parsed: { value: unknown; complete: boolean } = { value: undefined, complete: false };
      try {
        parsed = parseLenient(response.body);
      } catch {
        // handled below
      }
      const body = record(parsed.value);
      // A server error may still have delivered the message; a client error did not.
      const unknown = mutating && response.status >= 500 ? "unknown" : "none";
      if (response.status < 200 || response.status >= 300)
        throw new SlackError(`HTTP ${response.status} from ${method}`, unknown);
      if (parsed.value === undefined)
        throw new SlackError("The response was empty or not JSON.", mutating ? "unknown" : "none");
      if (body["ok"] !== true) {
        const code = text(body["error"]) || "unknown_error";
        const scope =
          code === "missing_scope" && text(body["needed"])
            ? `the token lacks the ${text(body["needed"])} scope`
            : undefined;
        throw new SlackError(
          `Slack ${method}: ${code}${HINT[code] || scope ? ` (${scope ?? HINT[code]})` : ""}`,
          "none",
          code,
        );
      }
      return { data: body, truncated: response.truncated || !parsed.complete };
    }
  }

  /** The conversations the token belongs to. */
  channels(types: readonly string[]): Promise<Page<Channel>> {
    return this.once(`channels:${types.join()}`, async () => {
      const { data, truncated } = await this.call("users.conversations", {
        types: types.join(","),
        exclude_archived: "true",
        limit: "200",
      });
      return {
        items: list(data["channels"])
          .map(channel)
          .filter((entry) => entry.id !== ""),
        more: text(record(data["response_metadata"])["next_cursor"]) !== "",
        truncated,
      };
    });
  }
  /** A public or private channel of the workspace by name, page by page, for one the token is not in. */
  private async workspace(name: string, types: readonly string[]): Promise<Channel | undefined> {
    const kinds = types.filter((kind) => kind === "public_channel" || kind === "private_channel");
    const asked = (kinds.length ? kinds : ["public_channel"]).join(",");
    let cursor = "";
    do {
      const from = cursor;
      const { data, truncated } = await this.once(`workspace:${asked}:${from}`, () =>
        this.call("conversations.list", {
          types: asked,
          exclude_archived: "true",
          limit: "200",
          ...(from ? { cursor: from } : {}),
        }),
      );
      const found = list(data["channels"])
        .map(channel)
        .find((entry) => entry.name.toLowerCase() === name);
      if (found) return found;
      cursor = text(record(data["response_metadata"])["next_cursor"]);
      // A cut response loses the cursor, so the rest of the list cannot be searched.
      if (!cursor && truncated)
        throw new SlackError("The channel list was cut off; pass the channel id instead.");
    } while (cursor);
    return undefined;
  }

  /** The channel a call means: an id, or a name with or without the #, among the ones the token is in, then the workspace's. */
  async resolve(ref: string, types: readonly string[]): Promise<Channel> {
    const wanted = ref.trim().replace(/^#/u, "");
    const mine = (await this.channels(types)).items;
    if (CHANNEL_ID.test(wanted)) {
      const known = mine.find((entry) => entry.id === wanted);
      if (known) return known;
      const info = await this.call("conversations.info", { channel: wanted }).then(
        ({ data }) => channel(data["channel"]),
        (error: unknown) => {
          if (error instanceof SlackError && error.code === "channel_not_found") return undefined;
          throw error;
        },
      );
      return info?.id ? info : { id: wanted, name: "", private: false, members: 0 };
    }
    const lower = wanted.toLowerCase();
    const found =
      mine.find((entry) => entry.name.toLowerCase() === lower) ??
      (await this.workspace(lower, types));
    if (!found)
      throw new SlackError(
        `No channel “${ref}”. Yours: ${
          mine
            .slice(0, 15)
            .map((entry) => `#${entry.name}`)
            .join(", ") || "none"
        }.`,
      );
    return found;
  }

  /** Display names of user ids; an id that cannot be looked up (no users:read scope) stays as it is. */
  async names(ids: readonly string[]): Promise<Map<string, string>> {
    for (const id of new Set(ids)) {
      // A bot or an app is named in the message itself; only user ids are looked up.
      if (!USER_ID.test(id) || this.users.has(id) || this.namesFailed || this.users.size >= 200)
        continue;
      try {
        const { data } = await this.call("users.info", { user: id });
        const user = record(data["user"]);
        const profile = record(user["profile"]);
        this.users.set(
          id,
          text(profile["display_name"]) || text(profile["real_name"]) || text(user["name"]) || id,
        );
      } catch (error) {
        // A user Slack does not know stays an id; any other failure (scope, rate limit) stops the lookups.
        if (error instanceof SlackError && error.code === "user_not_found") this.users.set(id, id);
        else this.namesFailed = true;
      }
    }
    return this.users;
  }

  /** A channel's newest messages, oldest first. */
  async history(channelId: string, limit: number): Promise<Page<Message>> {
    const { data, truncated } = await this.call("conversations.history", {
      channel: channelId,
      limit: String(limit),
    });
    return {
      items: list(data["messages"])
        .map(message)
        .filter((entry) => entry.ts !== "")
        .toReversed(),
      more: data["has_more"] === true,
      truncated,
    };
  }
  /** One thread, its first message leading. */
  async replies(channelId: string, ts: string, limit: number): Promise<Page<Message>> {
    const { data, truncated } = await this.call("conversations.replies", {
      channel: channelId,
      ts,
      limit: String(limit),
    });
    return {
      items: list(data["messages"])
        .map(message)
        .filter((entry) => entry.ts !== ""),
      more: data["has_more"] === true,
      truncated,
    };
  }
  async search(query: string, count: number): Promise<Page<Message>> {
    const { data, truncated } = await this.call("search.messages", {
      query,
      count: String(count),
      sort: "timestamp",
      sort_dir: "desc",
    });
    const found = record(data["messages"]);
    const total = found["total"];
    return {
      items: list(found["matches"])
        .map(message)
        .filter((entry) => entry.ts !== ""),
      more: typeof total === "number" && total > list(found["matches"]).length,
      truncated,
    };
  }

  /** Sends a message to the already-approved destination; returns where it landed. */
  async post(channelId: string, body: string, thread: string | undefined) {
    const { data } = await this.call(
      "chat.postMessage",
      {
        channel: channelId,
        text: body,
        unfurl_links: "false",
        unfurl_media: "false",
        ...(thread ? { thread_ts: thread } : {}),
      },
      true,
    );
    return { ts: text(data["ts"]), channel: text(data["channel"]) || channelId };
  }
}
