import { describe, expect, it } from "vitest";
import { Slack, type HttpResponse } from "../src/api.ts";
import { createHarness, ENDPOINT, SETTINGS, TOKEN, type Harness, type Route } from "./harness.ts";
import { HISTORY, MEMBER_CHANNELS, OTHER } from "./fixtures.ts";

const start = (settings: Record<string, unknown> = {}, routes: Record<string, Route> = {}) =>
  createHarness({ settings: { ...SETTINGS, ...settings }, routes });
interface Table {
  type: string;
  summary: string;
  count: number;
  truncated: boolean;
  columns: string[];
  rows: string[][];
  notes: string[];
}
const table = async (h: Harness, tool: string, input: unknown) =>
  (await h.invoke(tool, input)) as unknown as Table;

describe("slack_read_channel", () => {
  it("reads a channel by #name, oldest first, with names, links and entities as plain words", async () => {
    const h = start();
    const found = await table(h, "slack_read_channel", { channel: "#general" });
    expect(found.columns).toEqual(["When", "Author", "Text", "Replies", "Ts"]);
    expect(found.summary).toBe("3 messages in #general");
    expect(found.rows.map((row) => row[4])).toEqual([
      "1763632200.000100",
      "1763632500.000200",
      "1763632800.000300",
    ]);
    expect(found.rows[0]).toEqual([
      "2025-11-20 09:50",
      "ana",
      "Deploy is out @Jarod K :tada: release notes (https://example.org/notes) & https://example.org/x in #random @here",
      "2",
      "1763632200.000100",
    ]);
    expect(found.rows[1]?.[1]).toBe("Jarod K");
    expect(found.rows[1]?.[2]).toBe("Thanks <3");
    // A bot message with no text still has a row, and a bot is named by what Slack gives.
    expect(found.rows[2]?.slice(1, 3)).toEqual(["ci-bot", "(no text)"]);
  });

  it("sends the token as a form field of a POST to the consented destination, never as a header", async () => {
    const h = start();
    await table(h, "slack_read_channel", { channel: "general", limit: 7 });
    expect(h.sent.length).toBeGreaterThan(0);
    for (const entry of h.sent) {
      expect(entry.destination).toBe("slack-post");
      expect(entry.url).toBe(`${ENDPOINT}/${entry.method}`);
      expect(Object.keys(entry.headers).toSorted()).toEqual(["Accept", "Content-Type"]);
      expect(entry.headers["Content-Type"]).toContain("application/x-www-form-urlencoded");
      expect(entry.body).toContain(`token=${TOKEN}`);
    }
    expect(h.calls("conversations.history")[0]?.params).toEqual({
      channel: "C01GENERAL",
      limit: "7",
    });
  });

  it("takes a channel by id, with or without the #, and one the token is not in through the workspace list", async () => {
    const h = start();
    await table(h, "slack_read_channel", { channel: "C02RANDOM0" });
    expect(h.calls("conversations.history")[0]?.params["channel"]).toBe("C02RANDOM0");
    expect(h.calls("conversations.info")).toEqual([]);
    await table(h, "slack_read_channel", { channel: "#elsewhere" });
    expect(h.calls("conversations.list")).toHaveLength(1);
    expect(h.calls("conversations.history")[1]?.params["channel"]).toBe(OTHER.id);
    await table(h, "slack_read_channel", { channel: "C04OTHER00" });
    expect(h.calls("conversations.info")[0]?.params).toEqual({ channel: "C04OTHER00" });
  });

  it("looks a user up once and asks only for the users it shows", async () => {
    const h = start();
    await table(h, "slack_read_channel", { channel: "general" });
    const asked = h.calls("users.info").map((entry) => entry.params["user"]);
    expect(asked.toSorted((a, b) => String(a).localeCompare(String(b)))).toEqual([
      "U01ANA0000",
      "U01JAROD00",
    ]);
    await table(h, "slack_read_channel", { channel: "general" });
    expect(h.calls("users.info")).toHaveLength(asked.length);
  });

  it("keeps the ids when the token cannot read users", async () => {
    const h = start(
      {},
      { "users.info": { body: { ok: false, error: "missing_scope", needed: "users:read" } } },
    );
    const found = await table(h, "slack_read_channel", { channel: "general" });
    expect(found.rows[0]?.[1]).toBe("U01ANA0000");
    expect(found.rows[0]?.[2]).toContain("@U01JAROD00");
    expect(h.calls("users.info")).toHaveLength(1);
  });

  it("reads one thread, the first message leading", async () => {
    const h = start();
    const found = await table(h, "slack_read_channel", {
      channel: "general",
      thread_ts: "1763632200.000100",
    });
    expect(h.calls("conversations.replies")[0]?.params).toEqual({
      channel: "C01GENERAL",
      ts: "1763632200.000100",
      limit: "15",
    });
    expect(found.summary).toBe("3 messages in #general (thread 1763632200.000100)");
    expect(found.rows.map((row) => row[2])).toEqual([
      expect.stringContaining("Deploy"),
      "On it",
      "Shipped",
    ]);
  });

  it("follows the limit setting and says when Slack has older messages", async () => {
    const h = start(
      { limit: 3 },
      { "conversations.history": { body: { ok: true, messages: HISTORY, has_more: true } } },
    );
    const found = await table(h, "slack_read_channel", { channel: "general" });
    expect(h.calls("conversations.history")[0]?.params["limit"]).toBe("3");
    expect(found.notes).toEqual([expect.stringContaining("Older messages exist")]);
  });

  it("names the channels the token is in when the channel is wrong", async () => {
    const h = start();
    await expect(h.invoke("slack_read_channel", { channel: "nope" })).rejects.toThrow(
      /No channel “nope”. Yours: #general, #leads, #random/u,
    );
  });

  it("explains Slack's refusals in words", async () => {
    const h = start(
      {},
      { "conversations.history": { body: { ok: false, error: "not_in_channel" } } },
    );
    await expect(h.invoke("slack_read_channel", { channel: "general" })).rejects.toThrow(
      /not_in_channel \(the app is not in that channel: invite it with \/invite/u,
    );
    const scoped = start(
      {},
      {
        "conversations.history": {
          body: {
            ok: false,
            error: "missing_scope",
            needed: "channels:history",
            provided: "chat:write",
          },
        },
      },
    );
    await expect(scoped.invoke("slack_read_channel", { channel: "general" })).rejects.toThrow(
      /the token lacks the channels:history scope/u,
    );
    const revoked = start(
      {},
      { "users.conversations": { body: { ok: false, error: "invalid_auth" } } },
    );
    await expect(revoked.invoke("slack_read_channel", { channel: "general" })).rejects.toThrow(
      /invalid_auth \(the token is wrong/u,
    );
  });

  it("shows what it read in the panel", async () => {
    const h = start();
    await h.invoke("slack_read_channel", { channel: "general" });
    expect(h.panel()).toContain("#general");
    expect(h.panel()).toContain("Deploy is out @Jarod K");
  });
});

describe("slack_search", () => {
  it("passes the query to Slack's search, newest first, and lists channel and ts for a reply", async () => {
    const h = start();
    const found = await table(h, "slack_search", { query: "deploy in:#general", limit: 5 });
    expect(h.calls("search.messages")[0]?.params).toEqual({
      query: "deploy in:#general",
      count: "5",
      sort: "timestamp",
      sort_dir: "desc",
    });
    expect(found.columns).toEqual(["When", "Channel", "Author", "Text", "Ts"]);
    expect(found.rows).toEqual([
      ["2025-11-20 09:50", "#general", "ana", "deploy finished", "1763632200.000100"],
      ["2025-11-20 00:53", "#leads", "ci-bot", "deploy started", "1763600000.000900"],
    ]);
    expect(found.summary).toBe("2 matches for “deploy in:#general”");
  });

  it("says a bot token cannot search", async () => {
    const h = start(
      {},
      { "search.messages": { body: { ok: false, error: "not_allowed_token_type" } } },
    );
    await expect(h.invoke("slack_search", { query: "x" })).rejects.toThrow(
      /needs a user token \(xoxp-…\) with the search:read scope/u,
    );
  });

  it("notes that more match than were returned", async () => {
    const h = start(
      {},
      { "search.messages": { body: { ok: true, messages: { total: 90, matches: [] } } } },
    );
    const found = await table(h, "slack_search", { query: "x" });
    expect(found.count).toBe(0);
    expect(found.notes[0]).toContain("narrow the query");
  });
});

describe("the token", () => {
  it("is read from the plugin secrets once per call, and a missing one is explained", async () => {
    const h = start();
    await table(h, "slack_read_channel", { channel: "general" });
    expect(h.secretReads()).toBe(1);
    const bare = createHarness({ token: null });
    await expect(bare.invoke("slack_read_channel", { channel: "general" })).rejects.toThrow(
      /Settings → Plugins → Package secrets → Slack token/u,
    );
    expect(bare.sent).toEqual([]);
  });

  it("is refused when no POST destination covers the endpoint, before anything is sent", async () => {
    const h = start({
      destinations: [
        {
          destinationId: "other",
          destinationRevision: "r",
          method: "GET",
          url: "https://slack.test/api",
        },
      ],
    });
    await expect(h.invoke("slack_read_channel", { channel: "general" })).rejects.toThrow(
      /No POST destination covers https:\/\/slack.test\/api\//u,
    );
    expect(h.sent).toEqual([]);
    const unconnected = start({ destinations: [] });
    await expect(unconnected.invoke("slack_search", { query: "x" })).rejects.toThrow(
      /Slack is not connected/u,
    );
  });
});

const reply = (status: number, headers: Record<string, string>, body: unknown): HttpResponse => ({
  status,
  headers,
  body: JSON.stringify(body),
  truncated: false,
});

describe("rate limits", () => {
  it("waits out Retry-After and repeats the call, at most twice", async () => {
    const answers = [
      reply(429, { "retry-after": "3" }, {}),
      reply(429, { "retry-after": "1" }, {}),
      reply(200, {}, { ok: true, messages: [] }),
    ];
    const slept: number[] = [];
    const api = new Slack(
      () => Promise.resolve(answers.shift() as HttpResponse),
      20_000,
      (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
    );
    expect((await api.history("C01GENERAL", 5)).items).toEqual([]);
    expect(slept).toEqual([3000, 1000]);
    const stuck = new Slack(
      () => Promise.resolve(reply(429, { "retry-after": "1" }, {})),
      20_000,
      () => Promise.resolve(),
    );
    await expect(stuck.history("C01GENERAL", 5)).rejects.toThrow(
      /rate limit was reached on conversations.history; try again in 1 s/u,
    );
  });

  it("does not wait longer than the setting allows and says when to come back", async () => {
    const slept: number[] = [];
    const api = new Slack(
      () => Promise.resolve(reply(429, { "retry-after": "45" }, {})),
      20_000,
      (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
    );
    await expect(api.channels(["public_channel"])).rejects.toThrow(/try again in 45 s/u);
    expect(slept).toEqual([]);
    const h = start(
      { retryWaitSeconds: 0 },
      { "conversations.history": { status: 429, headers: { "retry-after": "5" }, body: "" } },
    );
    await expect(h.invoke("slack_read_channel", { channel: "general" })).rejects.toThrow(
      /try again in 5 s/u,
    );
  });

  it("repeats a refused post: a 429 was not delivered", async () => {
    let calls = 0;
    const api = new Slack(
      () =>
        Promise.resolve(
          ++calls === 1
            ? reply(429, { "retry-after": "1" }, {})
            : reply(200, {}, { ok: true, ts: "1.2", channel: "C01GENERAL" }),
        ),
      20_000,
      () => Promise.resolve(),
    );
    expect(await api.post("C01GENERAL", "hi", undefined)).toEqual({
      ts: "1.2",
      channel: "C01GENERAL",
    });
    expect(calls).toBe(2);
  });
});

describe("channels", () => {
  it("lists the kinds the setting names and pages are flagged", async () => {
    const h = start(
      { channelTypes: ["public_channel", "im"] },
      {
        "users.conversations": {
          body: { ok: true, channels: MEMBER_CHANNELS, response_metadata: { next_cursor: "abc" } },
        },
      },
    );
    await h.command();
    expect(h.calls("users.conversations")[0]?.params).toEqual({
      types: "public_channel,im",
      exclude_archived: "true",
      limit: "200",
    });
  });
});

/** A client of a Slack that answers each call from `answer`. */
const answering = (answer: (method: string, params: Record<string, string>) => object) =>
  new Slack((request) =>
    Promise.resolve({
      status: 200,
      headers: {},
      body: JSON.stringify(answer(request.method, request.params)),
      truncated: false,
    }),
  );

describe("channel lookup", () => {
  it("finds a channel listed on a later page", async () => {
    const slack = answering((method, params) => {
      if (method !== "conversations.list") return { ok: true, channels: [] };
      return params["cursor"] === "two"
        ? { ok: true, channels: [{ id: "C09LATER000", name: "later" }] }
        : { ok: true, channels: [], response_metadata: { next_cursor: "two" } };
    });
    await expect(slack.resolve("#later", ["public_channel"])).resolves.toMatchObject({
      id: "C09LATER000",
    });
  });

  it("reports a failed id lookup instead of going on without it", async () => {
    const slack = answering((method) =>
      method === "conversations.info"
        ? { ok: false, error: "invalid_auth" }
        : { ok: true, channels: [] },
    );
    await expect(slack.resolve("C09SECRET00", ["public_channel"])).rejects.toThrow("invalid_auth");
  });
});
