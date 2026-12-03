import { afterEach, describe, expect, it } from "vitest";
import { createHarness, SETTINGS, type Harness, type Route } from "./harness.ts";
import { PARENT } from "./fixtures.ts";

let harness: Harness | undefined;
const start = (settings: Record<string, unknown> = {}, routes: Record<string, Route> = {}) => {
  harness = createHarness({ settings: { ...SETTINGS, ...settings }, routes });
  return harness;
};
afterEach(() => (harness = undefined));
const buttons = (h: Harness) => h.nodes().filter((node) => node.kind === "button");
const ids = (h: Harness) => h.panelIds();

describe("/slack", () => {
  it("lists the channels you are in as buttons that open them", async () => {
    const h = start();
    await h.command();
    expect(h.panel()).toContain("Channels (3)");
    expect(buttons(h).map((node) => [node.nodeId, node.label])).toEqual([
      ["open:C01GENERAL", "#general · 42"],
      ["open:G03SECRET0", "#leads · private · 4"],
      ["open:C02RANDOM0", "#random · 40"],
      ["refresh", "Refresh"],
    ]);
    expect(h.panels.at(-1)?.required).toEqual(["group", "button"]);
  });

  it("follows the settings: how many channels show, and which kinds", async () => {
    const h = start({ panelChannels: 2 });
    await h.command("refresh");
    expect(ids(h)).toContain("open:G03SECRET0");
    expect(ids(h)).not.toContain("open:C02RANDOM0");
    expect(h.panel()).toContain("… 1 more not shown");
  });

  it("says when you are in no channels", async () => {
    const h = start({}, { "users.conversations": { body: { ok: true, channels: [] } } });
    await h.command();
    expect(h.panel()).toContain("You are in no channels.");
  });

  it("opens a channel by name or id: newest messages with a reply button each, and a thread button where there are replies", async () => {
    const h = start();
    await h.command("#general");
    expect(h.panel()).toContain("#general");
    expect(h.calls("conversations.history")[0]?.params["limit"]).toBe("8");
    expect(ids(h)).toEqual(
      expect.arrayContaining([
        `client:insert:/slack reply C01GENERAL ${PARENT.ts} `,
        "client:insert:/slack reply C01GENERAL 1763632500.000200 ",
        "thread:0",
        "compose",
        "reload",
        "close",
      ]),
    );
    expect(h.nodes().find((node) => node.nodeId === "thread:0")?.label).toBe("Read 2 replies");
    expect(h.panels.at(-1)?.required).toEqual(["group", "text", "button", "input"]);
    await h.command("open C02RANDOM0");
    expect(h.calls("conversations.history")[1]?.params["channel"]).toBe("C02RANDOM0");
  });

  it("shows only the newest messages the setting allows, and says there are more", async () => {
    const h = start({ panelMessages: 2 });
    await h.command("#general");
    expect(h.panel()).toContain("(no text)");
    expect(h.panel()).not.toContain("Deploy is out");
    expect(h.panel()).toContain("… 1 more not shown");
  });

  it("clips a message to the characters setting", async () => {
    const h = start({ messageChars: 50 });
    await h.command("#general");
    expect(h.panel()).toContain("Deploy is out @Jarod K :tada: release notes (http…");
  });

  it("reads a thread from a message's button, then goes back to the channel", async () => {
    const h = start();
    await h.press("open:C01GENERAL");
    await h.press("thread:0");
    expect(h.calls("conversations.replies")[0]?.params).toMatchObject({
      channel: "C01GENERAL",
      ts: PARENT.ts,
    });
    expect(h.panel()).toContain("On it");
    expect(h.panel()).toContain("Shipped");
    expect(ids(h)).toContain("back");
    expect(ids(h).some((id) => id.startsWith("thread:"))).toBe(false);
    // One reply button serves the whole thread.
    expect(ids(h).filter((id) => id.startsWith("client:insert"))).toEqual([
      `client:insert:/slack reply C01GENERAL ${PARENT.ts} `,
    ]);
    await h.press("back");
    expect(h.panel()).toContain("Thanks <3");
    await h.command(`thread #general ${PARENT.ts}`);
    expect(h.panel()).toContain("Shipped");
  });

  it("searches, with the channel of each hit and a reply button that names it", async () => {
    const h = start();
    await h.command("search deploy from:@ana");
    expect(h.calls("search.messages")[0]?.params["query"]).toBe("deploy from:@ana");
    expect(h.panel()).toContain("Search: deploy from:@ana");
    expect(h.panel()).toContain("2025-11-20 09:50 · ana · #general");
    expect(ids(h)).toEqual(
      expect.arrayContaining([
        "client:insert:/slack reply C01GENERAL 1763632200.000100 ",
        "client:insert:/slack reply G03SECRET0 1763600000.000900 ",
      ]),
    );
    expect(ids(h)).not.toContain("compose");
    await h.press("reload");
    expect(h.calls("search.messages")).toHaveLength(2);
  });

  it("closes what it opened and reloads it", async () => {
    const h = start();
    await h.command("#general");
    await h.press("reload");
    expect(h.calls("conversations.history")).toHaveLength(2);
    await h.press("close");
    expect(ids(h)).not.toContain("opened");
  });

  it("puts Close, Reload and Back above the messages and the message field", async () => {
    const h = start();
    await h.press("open:C01GENERAL");
    for (const id of ["close", "reload"])
      expect(ids(h).indexOf(id), id).toBeLessThan(ids(h).indexOf("m0"));
    await h.press("thread:0");
    for (const id of ["back", "close", "reload"])
      expect(ids(h).indexOf(id), id).toBeLessThan(ids(h).indexOf("m0"));
    expect(ids(h).indexOf("back")).toBeLessThan(ids(h).indexOf("compose"));
    // The first button is drawn as primary: Reload, never a way out.
    expect(ids(h).indexOf("reload")).toBeLessThan(ids(h).indexOf("back"));
    expect(ids(h).indexOf("back")).toBeLessThan(ids(h).indexOf("close"));
  });

  it("says how to use it for words it does not know, and what a refusal was", async () => {
    const h = start();
    await h.command("frobnicate");
    expect(h.panel()).toContain("Use /slack");
    await h.command("post #general");
    expect(h.panel()).toContain("Use /slack");
    await h.command("#nowhere");
    expect(h.panel()).toContain("No channel “#nowhere”");
    await h.press("thread:9");
    expect(h.panel()).toContain("no longer available");
  });

  it("asks to connect with one action while there is no destination, without calling Slack", async () => {
    const h = start({ destinations: [] });
    expect(await h.command()).toMatchObject({ status: expect.stringContaining("not connected") });
    expect(h.panel()).toContain("Connect Slack");
    expect(buttons(h).map((node) => [node.nodeId, node.label])).toEqual([
      ["client:connect:api https://slack.com/api slack", "Connect"],
      ["refresh", "Refresh"],
    ]);
    expect(h.sent).toEqual([]);
  });

  it("keeps a view the host accepts however much there is to show: 16 KiB, 128 nodes, unique ids", async () => {
    const long = "word ".repeat(300);
    const many = Array.from({ length: 20 }, (_, at) => ({
      type: "message",
      user: "U01ANA0000",
      text: long,
      ts: `17636${String(at).padStart(5, "0")}.000100`,
      reply_count: 3,
    }));
    const channels = Array.from({ length: 30 }, (_, at) => ({
      id: `C0${String(at).padStart(8, "0")}`,
      name: `channel-${"x".repeat(60)}-${at}`,
      num_members: 5,
    }));
    const h = start(
      { panelMessages: 20, messageChars: 1000, panelChannels: 30 },
      {
        "conversations.history": { body: { ok: true, messages: many, has_more: true } },
        "users.conversations": { body: { ok: true, channels } },
      },
    );
    await h.command("refresh");
    await h.press(`open:${channels[0]?.id}`);
    // The harness throws on any view over 16 KiB, over 128 nodes, or with a repeated id.
    expect(h.panels.length).toBeGreaterThan(1);
    expect(h.panel()).toContain("more not shown");
    await h.command("post C01GENERAL " + "a".repeat(2900));
    expect(h.panel()).toContain("Approve: Post to");
  });
});
