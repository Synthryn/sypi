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
      endpoint: "https://slack.com/api",
      limit: 15,
      panelChannels: 20,
      panelMessages: 8,
      messageChars: 400,
      timeoutSeconds: 30,
      retryWaitSeconds: 20,
      channelTypes: ["public_channel", "private_channel", "mpim"],
    });
  });

  it("takes each setting and refuses the wrong kind", () => {
    const given = configuration({
      destinations: D,
      endpoint: "https://example.org/slack/api///",
      limit: 30,
      panelChannels: 5,
      panelMessages: 3,
      messageChars: 200,
      timeoutSeconds: 60,
      retryWaitSeconds: 0,
      channelTypes: ["im"],
    });
    expect(given).toMatchObject({
      endpoint: "https://example.org/slack/api",
      limit: 30,
      panelChannels: 5,
      panelMessages: 3,
      messageChars: 200,
      timeoutSeconds: 60,
      retryWaitSeconds: 0,
      channelTypes: ["im"],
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
      { channelTypes: [] },
      { channelTypes: ["everything"] },
      { token: "xoxb-1" },
    ])
      expect(() => configuration({ destinations: D, ...bad })).toThrow(
        /Invalid Slack configuration/u,
      );
  });

  it("refuses a destination without ids, with an unknown method or a non-http url", () => {
    for (const bad of [
      { method: "POST", url: "https://x/" },
      { ...D[0], method: "TRACE" },
      { ...D[0], url: "file:///x" },
      "x",
    ])
      expect(() => configuration({ destinations: [bad] })).toThrow(/Invalid Slack configuration/u);
  });
});
