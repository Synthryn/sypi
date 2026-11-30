import { afterEach, describe, expect, it } from "vitest";
import { Discord, type HttpResponse } from "../src/api.ts";
import { createHarness, ENDPOINT, SETTINGS, type Harness, type Route } from "./harness.ts";
import {
  ACME,
  DEV,
  GENERAL,
  HISTORY,
  SECOND,
  SIDE,
  SIDE_GENERAL,
  THREAD_CHANNEL,
} from "./fixtures.ts";

let harness: Harness | undefined;
const start = (settings: Record<string, unknown> = {}, routes: Record<string, Route> = {}) => {
  harness = createHarness({ settings: { ...SETTINGS, ...settings }, routes });
  return harness;
};
afterEach(() => (harness = undefined));
interface Table {
  type: string;
  summary: string;
  count: number;
  truncated: boolean;
  columns: string[];
  rows: string[][];
  notes: string[];
}
const read = async (h: Harness, input: unknown) =>
  (await h.invoke("discord_read_channel", input)) as unknown as Table;
const MESSAGES = `GET /channels/${GENERAL.id}/messages`;
const SECOND_GUILD = {
  "GET /users/@me/guilds": { body: [ACME, SIDE] },
  [`GET /guilds/${SIDE.id}/channels`]: { body: [SIDE_GENERAL] },
  [`GET /guilds/${SIDE.id}/threads/active`]: { body: { threads: [] } },
};

describe("discord_read_channel without a channel", () => {
  it("lists the text channels and active threads the bot sees, not voice or categories", async () => {
    const h = start();
    const found = await read(h, {});
    expect(found.columns).toEqual(["Server", "Channel", "Kind", "Id"]);
    expect(found.summary).toBe("4 channels and threads in 1 server");
    expect(found.rows).toEqual([
      ["Acme", "#general", "channel", GENERAL.id],
      ["Acme", "#dev", "channel", DEV.id],
      ["Acme", "#news", "channel", "200000000000000004"],
      ["Acme", "#deploy-talk", "thread", THREAD_CHANNEL.id],
    ]);
    expect(h.calls("GET /users/@me/guilds")).toHaveLength(1);
  });

  it("names the server of each channel when the bot is in several, and skips one it cannot list", async () => {
    const h = start({}, SECOND_GUILD);
    expect((await read(h, {})).rows.map((row) => row[0])).toContain("Side project");
    harness = undefined;
    const partial = start(
      {},
      {
        ...SECOND_GUILD,
        [`GET /guilds/${SIDE.id}/channels`]: {
          status: 403,
          body: { code: 50001, message: "Missing Access" },
        },
      },
    );
    expect((await read(partial, {})).rows.map((row) => row[0])).not.toContain("Side project");
    harness = undefined;
    const none = start(
      {},
      {
        [`GET /guilds/${ACME.id}/channels`]: {
          status: 403,
          body: { code: 50001, message: "Missing Access" },
        },
      },
    );
    await expect(read(none, {})).rejects.toThrow(
      /HTTP 403 from GET .*Missing Access: the bot lacks access/u,
    );
  });
});

describe("discord_read_channel", () => {
  it("reads a channel by #name, oldest first, with mentions, emoji and times as plain words", async () => {
    const h = start();
    const found = await read(h, { channel: "#general" });
    expect(found.columns).toEqual(["When", "Author", "Text", "Thread", "Id"]);
    expect(found.summary).toBe("3 messages in #general in Acme");
    expect(found.rows.map((row) => row[4])).toEqual([
      "500000000000000001",
      "500000000000000002",
      "500000000000000003",
    ]);
    expect(found.rows[0]).toEqual([
      "2025-11-20 10:30",
      "Ana L",
      "Deploy is out @jarod :tada: :ship: in #channel @role",
      `${THREAD_CHANNEL.id} (2)`,
      "500000000000000001",
    ]);
    expect(found.rows[1]?.slice(1, 3)).toEqual(["jarod", "Thanks @Ana L, at 2025-11-20 10:20"]);
    // A bot's post of a file and an embed has no text but still says what it carries.
    expect(found.rows[2]?.slice(1, 3)).toEqual(["ci-bot", "[file: report.pdf] [1 embed]"]);
    expect(found.notes).toEqual([expect.stringContaining("A Thread id is a channel")]);
  });

  it("goes through the consented GET destination with no Authorization header of its own", async () => {
    const h = start();
    await read(h, { channel: "general", limit: 7 });
    const [asked] = h.calls(MESSAGES);
    expect(asked).toMatchObject({
      destination: "discord-get",
      url: `${ENDPOINT}/channels/${GENERAL.id}/messages?limit=7`,
      body: {},
    });
    expect(h.sent.length).toBeGreaterThan(0);
    for (const entry of h.sent) {
      expect(Object.keys(entry.headers).toSorted()).toEqual(["Accept", "User-Agent"]);
      expect(entry.headers["User-Agent"]).toMatch(/^DiscordBot \(/u);
    }
  });

  it("takes a channel or a thread by id; a thread no longer active is looked up", async () => {
    const h = start();
    await read(h, { channel: GENERAL.id });
    expect(h.calls(`GET /channels/${GENERAL.id}`)).toEqual([]);
    const idle = "300000000000000777";
    const found = await read(
      start(
        {},
        {
          [`GET /channels/${idle}`]: {
            body: { ...THREAD_CHANNEL, id: idle, name: "old-thread" },
          },
          [`GET /channels/${idle}/messages`]: { body: [SECOND] },
        },
      ),
      { channel: idle },
    );
    expect(found.summary).toBe("1 message in #old-thread in Acme");
  });

  it("explains a name that is in two servers, and one that is nowhere", async () => {
    const h = start(
      {},
      { ...SECOND_GUILD, [`GET /channels/${SIDE_GENERAL.id}/messages`]: { body: [SECOND] } },
    );
    await expect(read(h, { channel: "general" })).rejects.toThrow(
      new RegExp(
        `in more than one place: Acme \\(${GENERAL.id}\\), Side project \\(${SIDE_GENERAL.id}\\)`,
        "u",
      ),
    );
    await expect(read(h, { channel: SIDE_GENERAL.id })).resolves.toMatchObject({
      summary: expect.stringContaining("Side project"),
    });
    await expect(read(start(), { channel: "nope" })).rejects.toThrow(
      /No channel “nope”. The bot sees: #general, #dev, #news, #deploy-talk/u,
    );
  });

  it("follows the limit setting and says when there may be older messages", async () => {
    const h = start({ limit: 3 });
    const found = await read(h, { channel: "general" });
    expect(h.calls(MESSAGES)[0]?.query.get("limit")).toBe("3");
    expect(found.notes).toContainEqual(expect.stringContaining("Older messages exist"));
    const fewer = await read(start(), { channel: "general" });
    expect(fewer.notes).not.toContainEqual(expect.stringContaining("Older messages exist"));
  });

  it("points at the Message Content intent when no message has any text", async () => {
    const blank = HISTORY.map((entry) => ({ ...entry, content: "", attachments: [], embeds: [] }));
    const h = start({}, { [MESSAGES]: { body: blank } });
    expect((await read(h, { channel: "general" })).notes).toContainEqual(
      expect.stringContaining("Message Content intent"),
    );
  });

  it("keeps the rows it read whole when the host cut the response", async () => {
    const cut = JSON.stringify(HISTORY).slice(
      0,
      JSON.stringify([HISTORY[0], HISTORY[1]]).length - 40,
    );
    const h = start({}, { [MESSAGES]: { body: cut, truncated: true } });
    const found = await read(h, { channel: "general" });
    expect(found.truncated).toBe(true);
    expect(found.rows.length).toBeGreaterThan(0);
    expect(found.rows.length).toBeLessThan(3);
  });

  it("explains Discord's refusals in words", async () => {
    const refuse = (status: number, message: string) =>
      start({}, { [MESSAGES]: { status, body: { code: 1, message } } });
    await expect(read(refuse(403, "Missing Access"), { channel: "general" })).rejects.toThrow(
      /HTTP 403 from GET \/channels\/\d+\/messages: Missing Access: the bot lacks access or a permission/u,
    );
    await expect(read(refuse(401, "401: Unauthorized"), { channel: "general" })).rejects.toThrow(
      /store the bot token with the Bot scheme/u,
    );
    await expect(read(refuse(404, "Unknown Channel"), { channel: "general" })).rejects.toThrow(
      /Unknown Channel: no such channel or message/u,
    );
    await expect(
      read(start({}, { [MESSAGES]: { body: "<html>", status: 200 } }), { channel: "general" }),
    ).rejects.toThrow(/empty or not JSON/u);
  });

  it("says when the host withheld the body", async () => {
    const h = start(
      {},
      { [MESSAGES]: { body: "", withheld: "credential-bearing response withheld" } },
    );
    await expect(read(h, { channel: "general" })).rejects.toThrow(/credentialed response bodies/u);
  });

  it("shows what it read in the panel; the list of channels leaves the panel as it was", async () => {
    const h = start();
    await read(h, {});
    expect(h.panelIds()).not.toContain("opened");
    await read(h, { channel: "general" });
    expect(h.panel()).toContain("#general");
    expect(h.panel()).toContain("Deploy is out @jarod");
  });

  it("is refused when no GET destination covers the endpoint, or nothing is connected", async () => {
    const h = start({ destinations: [{ ...SETTINGS.destinations[1] }] });
    await expect(read(h, { channel: "general" })).rejects.toThrow(
      /No GET destination covers https:\/\/discord.test\/api\/v10\//u,
    );
    expect(h.sent).toEqual([]);
    harness = undefined;
    await expect(read(start({ destinations: [] }), {})).rejects.toThrow(
      /Discord is not connected/u,
    );
  });
});

const answer = (status: number, headers: Record<string, string>, body: unknown): HttpResponse => ({
  status,
  headers,
  body: JSON.stringify(body),
  truncated: false,
});

describe("rate limits", () => {
  it("waits out Retry-After and repeats the call, at most twice", async () => {
    const answers = [
      answer(429, { "retry-after": "3" }, {}),
      answer(429, { "retry-after": "1" }, {}),
      answer(200, {}, []),
    ];
    const slept: number[] = [];
    const api = new Discord(
      () => Promise.resolve(answers.shift() as HttpResponse),
      20_000,
      (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
    );
    expect((await api.history(GENERAL.id, 5)).items).toEqual([]);
    expect(slept).toEqual([3000, 1000]);
    const stuck = new Discord(
      () => Promise.resolve(answer(429, { "retry-after": "1" }, {})),
      20_000,
      () => Promise.resolve(),
    );
    await expect(stuck.history(GENERAL.id, 5)).rejects.toThrow(
      /rate limit was reached on \/channels\/\d+\/messages; try again in 1 s/u,
    );
  });

  it("reads the wait from the body when the header is missing, rounding fractions up", async () => {
    const slept: number[] = [];
    const answers = [answer(429, {}, { retry_after: 0.4, global: false }), answer(200, {}, [])];
    const api = new Discord(
      () => Promise.resolve(answers.shift() as HttpResponse),
      20_000,
      (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
    );
    await api.history(GENERAL.id, 5);
    expect(slept).toEqual([1000]);
  });

  it("does not wait longer than the setting allows and says when to come back", async () => {
    const slept: number[] = [];
    const api = new Discord(
      () => Promise.resolve(answer(429, { "retry-after": "45" }, {})),
      20_000,
      (ms) => {
        slept.push(ms);
        return Promise.resolve();
      },
    );
    await expect(api.guilds()).rejects.toThrow(/try again in 45 s/u);
    expect(slept).toEqual([]);
    const h = start(
      { retryWaitSeconds: 0 },
      { [MESSAGES]: { status: 429, headers: { "retry-after": "5" }, body: "" } },
    );
    await expect(read(h, { channel: "general" })).rejects.toThrow(/try again in 5 s/u);
  });

  it("repeats a refused post: a 429 was not delivered", async () => {
    let calls = 0;
    const api = new Discord(
      () =>
        Promise.resolve(
          ++calls === 1
            ? answer(429, { "retry-after": "1" }, {})
            : answer(200, {}, { id: "500000000000000099" }),
        ),
      20_000,
      () => Promise.resolve(),
    );
    expect(await api.post(GENERAL.id, "hi", undefined)).toEqual({ id: "500000000000000099" });
    expect(calls).toBe(2);
  });
});
