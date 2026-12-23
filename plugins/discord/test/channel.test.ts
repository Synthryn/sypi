import { afterEach, describe, expect, it, vi } from "vitest";
import { DiscordChannel, INTENTS } from "../src/channel.ts";
import { pieces } from "../src/text.ts";
import {
  BOT,
  GUILD,
  INTERVAL,
  ROOM,
  connect,
  dispatch,
  dm,
  instance,
  mention,
  ops,
  posts,
  startRig,
} from "./rig.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const fakeClock = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
// The rig's jitter puts the first beat a quarter of an interval after the hello.
const FIRST_BEAT = INTERVAL / 4;

describe("Gateway link", () => {
  it("identifies with the stored token and the message intents, and keeps the token out of the record", async () => {
    const r = await startRig();
    r.hub.attach(instance);
    await eventually(() => expect(ops(r, 2).length === 1).toBe(true));
    expect(ops(r, 2)[0]?.d).toMatchObject({ token: "bot-token", intents: INTENTS });
    expect(INTENTS).toBe((1 << 9) | (1 << 12));
    expect(JSON.stringify(r.records)).not.toContain("bot-token");
    expect(r.errors).toEqual([]);
  });

  it("beats at the interval the Gateway named, with the last sequence, and answers a beat it asks for", async () => {
    fakeClock();
    const r = await startRig();
    await connect(r);
    // Its answer also proves READY, sent before it, was handled.
    r.server.push({ op: 1, d: null });
    await eventually(() => expect(ops(r, 1).length === 1).toBe(true));
    await vi.advanceTimersByTimeAsync(FIRST_BEAT);
    await eventually(() => expect(ops(r, 1).length === 2).toBe(true));
    expect(ops(r, 1).map((f) => f.d)).toEqual([1, 1]);
  });

  it("opens a new link when a beat is never acknowledged, and resumes the session on it", async () => {
    fakeClock();
    const r = await startRig();
    await connect(r);
    r.server.mute = true;
    r.server.push({ op: 1, d: null });
    await eventually(() => expect(ops(r, 1).length === 1).toBe(true));
    await vi.advanceTimersByTimeAsync(FIRST_BEAT);
    await eventually(() => expect(ops(r, 1).length === 2).toBe(true));
    await vi.advanceTimersByTimeAsync(INTERVAL + 1);
    await eventually(() => expect(r.server.connections() === 2).toBe(true));
    r.server.mute = false;
    await eventually(() => expect(ops(r, 6).length === 1).toBe(true));
    expect(ops(r, 6)[0]?.d).toMatchObject({ token: "bot-token", session_id: "sess" });
    expect(ops(r, 2)).toHaveLength(1);
  });

  it("reconnects on a Gateway request and starts over when the session is voided", async () => {
    const r = await startRig();
    await connect(r);
    r.server.push({ op: 7, d: null });
    await eventually(() => expect(ops(r, 6).length === 1).toBe(true));
    r.server.push({ op: 9, d: false });
    await eventually(() => expect(ops(r, 2).length === 2).toBe(true));
    expect(r.server.connections()).toBe(3);
  });

  it("the link ending is reported to the package and stops its beat", async () => {
    fakeClock();
    const r = await startRig();
    await connect(r);
    r.server.hangUp();
    await eventually(() => expect(r.records.some((e) => e.event === "closed")).toBe(true));
    expect(r.records.at(-1)).toMatchObject({ event: "closed", channel: "discord" });
    const handled = vi.spyOn(r.hub, "handle");
    await vi.advanceTimersByTimeAsync(3 * INTERVAL);
    expect(handled.mock.calls.filter(([, f]) => f.method === "plugin.channel.send")).toEqual([]);
    expect(r.errors).toEqual([]);
  });

  it("stops asking for a link after a close code that refuses the login, until the token changes", async () => {
    const woke = vi.spyOn(DiscordChannel.prototype, "wake");
    const r = await startRig();
    await connect(r);
    r.server.hangUp(4004);
    await eventually(() => expect(r.records.some((e) => e.event === "closed")).toBe(true));
    const handled = vi.spyOn(r.hub, "handle");
    r.hub.attach(instance);
    expect(woke).toHaveBeenCalledTimes(2);
    await woke.mock.results[1]?.value;
    expect(handled.mock.calls.filter(([, f]) => f.method === "plugin.channel.connect")).toEqual([]);
    expect(r.server.connections()).toBe(1);
    expect(r.errors).toEqual([]);
  });

  it("asks again after a drop without a refusing code", async () => {
    const r = await startRig();
    await connect(r);
    r.server.hangUp(1006);
    await eventually(() => expect(r.records.some((e) => e.event === "closed")).toBe(true));
    r.hub.attach(instance);
    await eventually(() => expect(r.server.connections() === 2).toBe(true));
    expect(ops(r, 2)).toHaveLength(1);
  });

  it("delivers nothing and opens nothing when no user is listed", async () => {
    const woke = vi.spyOn(DiscordChannel.prototype, "wake");
    const r = await startRig({ settings: {} });
    r.hub.attach(instance);
    // The hub asks for a link from inside attach, so no call here means none is coming.
    expect(woke).not.toHaveBeenCalled();
  });
});

describe("messages in", () => {
  it("routes a direct message from a listed user and replies in the conversation without notifying anyone", async () => {
    const r = await startRig();
    await connect(r);
    r.answer = "tests pass @everyone";
    r.server.push(dm("111", "run the tests"));
    await eventually(() => expect(posts(r).length === 1).toBe(true));
    expect(r.delivered).toEqual(["[via Discord from 111]\nrun the tests"]);
    expect(posts(r)[0]?.body).toMatchObject({
      content: "tests pass @everyone",
      allowed_mentions: { parse: [] },
    });
    expect(posts(r)[0]?.body["message_reference"]).toBeUndefined();
  });

  it("routes a mention without the mention itself and answers as a reply to it", async () => {
    const r = await startRig();
    await connect(r);
    r.server.push(mention("222", `<@${BOT}> build it`, { id: "m-77" }));
    await eventually(() => expect(posts(r, ROOM).length === 1).toBe(true));
    expect(r.delivered).toEqual(["[via Discord from 222]\nbuild it"]);
    expect(posts(r, ROOM)[0]?.body).toMatchObject({ message_reference: { message_id: "m-77" } });
  });

  it("answers a mention as a plain post when the setting says channel", async () => {
    const r = await startRig({ config: { discordMentionReply: "channel" } });
    await connect(r);
    r.server.push(mention("222", `<@!${BOT}> build it`));
    await eventually(() => expect(posts(r, ROOM).length === 1).toBe(true));
    expect(posts(r, ROOM)[0]?.body["message_reference"]).toBeUndefined();
  });

  it("answers mentions only in the listed channels, and ignores a server message that does not mention the bot", async () => {
    const r = await startRig({ config: { discordChannels: "300000000000000009" } });
    await connect(r);
    r.server.push(mention("111", "elsewhere", { id: "m-a" }));
    r.server.push(dm("111", "no mention", { guild_id: GUILD, channel_id: ROOM, id: "m-b" }));
    r.server.push(dm("111", "last"));
    await eventually(() => expect(r.delivered.length === 1).toBe(true));
    expect(r.delivered).toEqual(["[via Discord from 111]\nlast"]);
  });

  it("drops a message from a user who is not listed, answering nothing", async () => {
    const r = await startRig();
    await connect(r);
    r.server.push(dm("999", "do something"));
    await eventually(() => expect(r.records.some((e) => e.event === "dropped")).toBe(true));
    expect(r.delivered).toEqual([]);
    expect(posts(r)).toEqual([]);
    expect(r.records.at(-1)).toMatchObject({ event: "dropped", sender: "999" });
  });

  it("ignores bots, webhooks, other message kinds, other events and a repeated message", async () => {
    const r = await startRig();
    await connect(r);
    r.server.push(dm("111", "from a bot", { author: { id: "111", bot: true } }));
    r.server.push(dm("111", "from a hook", { webhook_id: "5" }));
    r.server.push(dm("111", "a pin", { type: 6 }));
    r.server.push(dispatch("TYPING_START", {}));
    r.server.push(dm("111", "once"));
    r.server.push(dm("111", "once"));
    r.server.push(dm("111", "last"));
    await eventually(() => expect(r.delivered.length >= 2).toBe(true));
    expect(r.delivered).toEqual(["[via Discord from 111]\nonce", "[via Discord from 111]\nlast"]);
  });

  it("sends a long answer in pieces Discord takes", async () => {
    const r = await startRig();
    await connect(r);
    r.answer = "a".repeat(2500);
    r.server.push(dm("111", "long"));
    await eventually(() => expect(posts(r).length === 2).toBe(true));
    expect(posts(r).map((p) => String(p.body["content"]).length)).toEqual([1900, 600]);
    expect(pieces("x".repeat(9000))).toHaveLength(4);
    expect(pieces("x".repeat(9000)).join("").endsWith("…")).toBe(true);
  });

  it("cuts a long CJK message and a split emoji to what the host accepts", async () => {
    const r = await startRig();
    await connect(r);
    const body = `${"世".repeat(2730)}\u{1f600}${"世".repeat(300)}\ud83d`;
    r.server.push(dm("111", body));
    await eventually(() => expect(r.delivered.length === 1).toBe(true));
    const text = r.delivered[0]?.replace(/^\[via Discord from 111\]\n/u, "") ?? "";
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(8192);
    expect(text.isWellFormed()).toBe(true);
    expect(r.errors).toEqual([]);
  });
});
