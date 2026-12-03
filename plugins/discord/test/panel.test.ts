import { afterEach, describe, expect, it } from "vitest";
import { createHarness, SETTINGS, type Harness, type Route } from "./harness.ts";
import { ACME, DEV, GENERAL, PARENT, SECOND, THREAD_CHANNEL } from "./fixtures.ts";

let harness: Harness | undefined;
const start = (settings: Record<string, unknown> = {}, routes: Record<string, Route> = {}) => {
  harness = createHarness({ settings: { ...SETTINGS, ...settings }, routes });
  return harness;
};
afterEach(() => (harness = undefined));
const buttons = (h: Harness) => h.nodes().filter((node) => node.kind === "button");
const ids = (h: Harness) => h.panelIds();
const MESSAGES = `GET /channels/${GENERAL.id}/messages`;

describe("/discord", () => {
  it("lists the channels and active threads as buttons that open them, refresh last", async () => {
    const h = start();
    await h.command();
    expect(h.panel()).toContain("Channels (4)");
    // A channel's name is content, so those buttons carry no icon: the host draws only a row's first
    // button with words when the button has an icon.
    expect(buttons(h).map((node) => [node.nodeId, node.label, node.icon])).toEqual([
      [`open:${GENERAL.id}`, "#general", undefined],
      [`open:${DEV.id}`, "#dev", undefined],
      ["open:200000000000000004", "#news", undefined],
      [`open:${THREAD_CHANNEL.id}`, "↳ deploy-talk", undefined],
      ["refresh", "Refresh", "refresh"],
    ]);
    expect(h.panels.at(-1)?.required).toEqual(["group", "button"]);
  });

  it("follows the settings: how many channels show", async () => {
    const h = start({ panelChannels: 2 });
    await h.command("refresh");
    expect(ids(h)).toContain(`open:${DEV.id}`);
    expect(ids(h)).not.toContain("open:200000000000000004");
    expect(h.panel()).toContain("… 2 more not shown");
  });

  it("says when the bot sees no channels", async () => {
    const h = start(
      {},
      {
        [`GET /guilds/${ACME.id}/channels`]: { body: [] },
        [`GET /guilds/${ACME.id}/threads/active`]: { body: { threads: [] } },
      },
    );
    await h.command();
    expect(h.panel()).toContain("The bot sees no channels.");
  });

  it("opens a channel by name or id: newest messages with an icon Reply each, and a thread button where one was started", async () => {
    const h = start();
    await h.command("#general");
    expect(h.panel()).toContain("#general · Acme");
    expect(h.calls(MESSAGES)[0]?.query.get("limit")).toBe("8");
    expect(ids(h)).toEqual(
      expect.arrayContaining([
        `client:insert:/discord reply ${GENERAL.id} ${PARENT.id} `,
        `client:insert:/discord reply ${GENERAL.id} ${SECOND.id} `,
        "thread:0",
        "compose",
        "reload",
        "close",
      ]),
    );
    expect(h.nodes().find((node) => node.nodeId === "thread:0")).toMatchObject({
      label: "deploy-talk · 2 messages",
    });
    expect(h.nodes().find((node) => node.nodeId === "thread:0")?.icon).toBeUndefined();
    expect(h.nodes().find((node) => node.nodeId.startsWith("client:insert"))?.icon).toBe("quote");
    expect(h.panels.at(-1)?.required).toEqual(["group", "text", "button", "input"]);
    await h.command(`open ${DEV.id}`);
    expect(h.calls(`GET /channels/${DEV.id}/messages`)).toHaveLength(1);
  });

  it("shows only the newest messages the setting allows, and says there are older ones", async () => {
    const h = start({ panelMessages: 2 });
    await h.command("#general");
    expect(h.panel()).toContain("Thanks @Ana L");
    expect(h.panel()).not.toContain("Deploy is out");
    expect(h.panel()).toContain("… 2+ older not shown");
  });

  it("clips a message to the characters setting", async () => {
    const h = start({ messageChars: 50 });
    await h.command("#general");
    expect(h.panel()).toContain("Deploy is out @jarod :tada: :ship: in #channel @r…");
  });

  it("reads a thread from a message's button, then goes back to its channel", async () => {
    const h = start();
    await h.press(`open:${GENERAL.id}`);
    await h.press("thread:0");
    expect(h.calls(`GET /channels/${THREAD_CHANNEL.id}/messages`)).toHaveLength(1);
    expect(h.panel()).toContain("On it");
    expect(h.panel()).toContain("Shipped");
    expect(ids(h)).toContain("back");
    expect(ids(h).some((id) => id.startsWith("thread:") || id.startsWith("client:insert"))).toBe(
      false,
    );
    await h.press("back");
    expect(h.panel()).toContain("Thanks @Ana L");
    await h.command("#deploy-talk");
    expect(h.panel()).toContain("Shipped");
  });

  it("says Discord does not let bots search", async () => {
    const h = start();
    await h.command("search deploy");
    expect(h.panel()).toContain("Discord does not let bots search messages");
    expect(h.sent).toEqual([]);
  });

  it("closes what it opened and reloads it", async () => {
    const h = start();
    await h.command("#general");
    await h.press("reload");
    expect(h.calls(MESSAGES)).toHaveLength(2);
    await h.press("close");
    expect(ids(h)).not.toContain("opened");
  });

  it("puts Close, Reload and Back above the messages and the message field", async () => {
    const h = start();
    await h.press(`open:${GENERAL.id}`);
    for (const id of ["close", "reload"])
      expect(ids(h).indexOf(id), id).toBeLessThan(ids(h).indexOf("m0"));
    await h.press("thread:0");
    for (const id of ["back", "close", "reload"])
      expect(ids(h).indexOf(id), id).toBeLessThan(ids(h).indexOf("m0"));
    expect(ids(h).indexOf("back")).toBeLessThan(ids(h).indexOf("compose"));
  });

  it("says how to use it for words it does not know, and what a refusal was", async () => {
    const h = start();
    await h.command("frobnicate");
    expect(h.panel()).toContain("Use /discord");
    await h.command("post #general");
    expect(h.panel()).toContain("Use /discord");
    await h.command("#nowhere");
    expect(h.panel()).toContain("No channel “#nowhere”");
    await h.press("thread:9");
    expect(h.panel()).toContain("no longer available");
  });

  it("asks to connect with one action while there is no destination, without calling Discord", async () => {
    const h = start({ destinations: [] });
    expect(await h.command()).toMatchObject({ status: expect.stringContaining("not connected") });
    expect(h.panel()).toContain("Connect Discord");
    expect(buttons(h).map((node) => [node.nodeId, node.label])).toEqual([
      ["client:connect:api https://discord.com/api/v10 discord", "Connect"],
      ["refresh", "Refresh"],
    ]);
    expect(h.sent).toEqual([]);
  });

  it("keeps a view the host accepts however much there is to show: 16 KiB, 128 nodes, unique ids", async () => {
    const long = "word ".repeat(300);
    const many = Array.from({ length: 20 }, (_, at) => ({
      ...PARENT,
      id: `5000000000001${String(at).padStart(5, "0")}`,
      content: long,
    }));
    const channels = Array.from({ length: 30 }, (_, at) => ({
      ...GENERAL,
      id: `20000000000010${String(at).padStart(4, "0")}`,
      name: `channel-${"x".repeat(60)}-${at}`,
      position: at,
    }));
    const h = start(
      { panelMessages: 20, messageChars: 1000, panelChannels: 30 },
      {
        [`GET /guilds/${ACME.id}/channels`]: { body: channels },
        [`GET /channels/${channels[0]?.id}/messages`]: { body: many },
      },
    );
    await h.command("refresh");
    await h.press(`open:${channels[0]?.id}`);
    // The harness throws on any view over 16 KiB, over 128 nodes, or with a repeated id.
    expect(h.panels.length).toBeGreaterThan(1);
    expect(h.panel()).toContain("more not shown");
    await h.command(`post ${channels[0]?.id} ${"a".repeat(1900)}`);
    expect(h.panel()).toContain("Approve: Post to");
  });
});
