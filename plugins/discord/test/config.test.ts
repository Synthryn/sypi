import { describe, expect, it } from "vitest";
import { configuration } from "../src/config.ts";
import { SETTINGS } from "./harness.ts";

const D = SETTINGS.destinations;
describe("configuration", () => {
  it("is null until a destination is consented, and defaults the rest", () => {
    expect(configuration(null)).toBeNull();
    expect(configuration({})).toBeNull();
    expect(configuration({ destinations: [] })).toBeNull();
    expect(configuration({ destinations: D })).toEqual({
      destinations: D,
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
    });
  });

  it("takes the channel settings and refuses a wrong gateway or reply mode", () => {
    expect(
      configuration({
        destinations: D,
        gateway: "ws://127.0.0.1:9/",
        discordChannels: "1, 2  3",
        discordMentionReply: "channel",
        discordSenders: "5",
        discordApprovers: "7, 8",
      }),
    ).toMatchObject({
      gateway: "ws://127.0.0.1:9",
      channels: ["1", "2", "3"],
      mentionReply: "channel",
      approvers: ["7", "8"],
    });
    expect(() => configuration({ destinations: D, gateway: "https://x" })).toThrow(/gateway/u);
    expect(() => configuration({ destinations: D, discordMentionReply: "thread" })).toThrow(
      /discordMentionReply/u,
    );
  });

  it("takes each setting and refuses the wrong kind", () => {
    expect(
      configuration({
        destinations: D,
        endpoint: "https://example.org/discord/api///",
        limit: 30,
        panelChannels: 5,
        panelMessages: 3,
        messageChars: 200,
        timeoutSeconds: 60,
        retryWaitSeconds: 0,
      }),
    ).toMatchObject({
      endpoint: "https://example.org/discord/api",
      limit: 30,
      panelChannels: 5,
      panelMessages: 3,
      messageChars: 200,
      timeoutSeconds: 60,
      retryWaitSeconds: 0,
    });
    for (const bad of [
      { limit: 0 },
      { limit: 51 },
      { panelChannels: 31 },
      { panelMessages: 21 },
      { messageChars: 49 },
      { timeoutSeconds: 111 },
      { retryWaitSeconds: 61 },
      { limit: "5" },
      { endpoint: "ftp://x" },
      { endpoint: "https://user:pw@x/api" },
      { endpoint: "https://x/api?token=1" },
      { token: "Bot abc" },
    ])
      expect(() => configuration({ destinations: D, ...bad })).toThrow(
        /Invalid Discord configuration/u,
      );
  });

  it("refuses a destination without ids, with an unknown method or a non-http url", () => {
    for (const bad of [
      { method: "GET", url: "https://x/" },
      { ...D[0], method: "TRACE" },
      { ...D[0], url: "file:///x" },
      "x",
    ])
      expect(() => configuration({ destinations: [bad] })).toThrow(
        /Invalid Discord configuration/u,
      );
  });
});
