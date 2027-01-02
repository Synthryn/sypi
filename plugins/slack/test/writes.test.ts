import { describe, expect, it } from "vitest";
import { createHarness, ENDPOINT, SETTINGS, type Harness, type Route } from "./harness.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

const start = (settings: Record<string, unknown> = {}, routes: Record<string, Route> = {}) =>
  createHarness({ settings: { ...SETTINGS, ...settings }, routes });
interface Outcome {
  status: string;
  action: string;
  target: string;
  preview: string;
  note: string;
}

const button = (h: Harness, kind: string) =>
  h.panelIds().find((entry) => entry.startsWith(`${kind}-`));
/** The card's `kind` button, once the panel shows it. */
const shownButton = (h: Harness, kind: string) =>
  eventually(() => {
    const id = button(h, kind);
    if (id === undefined) throw new Error(`no ${kind} button`);
    return id;
  });
/** Runs slack_post, presses `kind` (approve or discard) on its card once it shows, and returns the answer. */
async function decide(h: Harness, input: unknown, kind: string) {
  const call = h.invoke("slack_post", input) as Promise<unknown> as Promise<Outcome>;
  await h.press(await shownButton(h, kind));
  return call;
}
/** The exact text of the first card; `panel()` squeezes runs of spaces. */
const card = (h: Harness) => h.nodes().find((node) => /^write-w\d+-text$/u.test(node.nodeId))?.text;
const posts = (h: Harness) => h.calls("chat.postMessage");

describe("slack_post needs the user's word", () => {
  it("sends nothing until Post, shows the exact text and destination, then sends exactly that", async () => {
    const h = start();
    const call = h.invoke("slack_post", {
      channel: "#general",
      text: "Deploy is *done* :tada:\nSee <https://example.org>",
    }) as Promise<unknown> as Promise<Outcome>;
    await shownButton(h, "approve");
    expect(posts(h)).toEqual([]);
    expect(h.panel()).toContain("Approve: Post to #general");
    expect(h.panel()).toContain(
      `#general (C01GENERAL) · new message · POST ${ENDPOINT}/chat.postMessage`,
    );
    expect(h.panel()).toContain("Deploy is *done* :tada:\nSee <https://example.org>");
    expect(h.nodes().find((node) => node.nodeId === button(h, "approve"))).toMatchObject({
      icon: "success",
    });
    expect(h.nodes().find((node) => node.nodeId === button(h, "discard"))).toMatchObject({
      icon: "close",
    });
    await h.press(button(h, "approve") ?? "");
    const outcome = await call;
    expect(outcome).toMatchObject({
      status: "posted",
      action: "Post to #general",
      preview: "Deploy is *done* :tada:\nSee <https://example.org>",
    });
    expect(outcome.note).toBe("sent to #general as 1763640000.000200");
    expect(posts(h)).toHaveLength(1);
    expect(posts(h)[0]).toMatchObject({ destination: "slack-post" });
    expect(posts(h)[0]?.params).toEqual({
      channel: "C01GENERAL",
      text: "Deploy is *done* :tada:\nSee <https://example.org>",
      unfurl_links: "false",
      unfurl_media: "false",
    });
    expect(h.panel()).toContain("Done: Post to #general (sent to #general as 1763640000.000200)");
    expect(h.panelIds().some((id) => id.startsWith("approve-"))).toBe(false);
  });

  it("replies in a thread, naming the thread in the card", async () => {
    const h = start();
    const outcome = await decide(
      h,
      { channel: "general", text: "On it", thread_ts: "1763632200.000100" },
      "approve",
    );
    expect(outcome).toMatchObject({ status: "posted", action: "Reply in #general" });
    expect(posts(h)[0]?.params["thread_ts"]).toBe("1763632200.000100");
    expect(outcome.target).toContain("reply in the thread of 1763632200.000100");
  });

  it("shares a code block fenced, with a fence inside the code broken so it cannot end the block", async () => {
    const h = start();
    const call = h.invoke("slack_post", {
      channel: "general",
      text: "The fix:",
      code: "const a = 1;\n```\nconst b = 2;\n\n",
    }) as Promise<unknown> as Promise<Outcome>;
    await shownButton(h, "approve");
    const expected = "The fix:\n```\nconst a = 1;\n``\u200b`\nconst b = 2;\n```";
    expect(h.panel()).toContain(expected);
    await h.press(button(h, "approve") ?? "");
    expect((await call).preview).toBe(expected);
    expect(posts(h)[0]?.params["text"]).toBe(expected);
  });

  it("sends nothing on Discard and tells the model", async () => {
    const h = start();
    const outcome = await decide(h, { channel: "general", text: "never mind" }, "discard");
    expect(outcome).toMatchObject({
      status: "discarded",
      note: "The user discarded it; nothing was sent.",
    });
    expect(posts(h)).toEqual([]);
    expect(h.panel()).toContain("Discarded: Post to #general");
  });

  it("sends nothing when the user does not answer before the deadline", async () => {
    const h = start();
    const outcome = (await h.invoke(
      "slack_post",
      { channel: "general", text: "hello" },
      3010,
    )) as unknown as Outcome;
    expect(outcome).toMatchObject({
      status: "expired",
      note: expect.stringContaining("nothing was sent"),
    });
    expect(posts(h)).toEqual([]);
    expect(h.panel()).toContain("Expired: Post to #general. Nothing was sent.");
    expect(h.panelIds().some((id) => id.startsWith("approve-"))).toBe(false);
  });

  it("refuses a bad proposal before showing any card", async () => {
    const h = start();
    await expect(h.invoke("slack_post", { channel: "general", text: "   " })).rejects.toThrow(
      /text is required/u,
    );
    await expect(
      h.invoke("slack_post", { channel: "general", text: "x".repeat(3000), code: "y" }),
    ).rejects.toThrow(/characters; the limit is 3000/u);
    await expect(
      h.invoke("slack_post", { channel: "general", text: "x", thread_ts: "yesterday" }),
    ).rejects.toThrow(/thread_ts is a Slack timestamp/u);
    await expect(h.invoke("slack_post", { channel: "nope", text: "x" })).rejects.toThrow(
      /No channel “nope”/u,
    );
    // 3000 characters that each encode to nine bytes do not fit the host's 16 KiB request.
    await expect(
      h.invoke("slack_post", { channel: "general", text: "界".repeat(2000) }),
    ).rejects.toThrow(/too long to send once encoded/u);
    expect(h.panelIds().some((id) => id.startsWith("approve-"))).toBe(false);
    expect(posts(h)).toEqual([]);
  });

  it("refuses when no POST destination covers the endpoint, before showing a card", async () => {
    const h = start({
      destinations: [
        {
          destinationId: "g",
          destinationRevision: "r",
          method: "GET",
          url: "https://slack.test/api",
        },
      ],
    });
    await expect(h.invoke("slack_post", { channel: "general", text: "x" })).rejects.toThrow(
      /No POST destination covers/u,
    );
  });

  it("reports a Slack refusal after Post as not confirmed, with the way out", async () => {
    const h = start({}, { "chat.postMessage": { body: { ok: false, error: "not_in_channel" } } });
    const outcome = await decide(h, { channel: "general", text: "hi" }, "approve");
    expect(outcome.status).toBe("failed");
    expect(outcome.note).toContain(
      "Not confirmed: Slack chat.postMessage: not_in_channel (the app is not in that channel",
    );
  });

  it("says a message lost in transit may have been delivered, and that an outright refusal was not", async () => {
    const h = start({}, { "chat.postMessage": { failure: "failed" } });
    const lost = await decide(h, { channel: "general", text: "hi" }, "approve");
    expect(lost).toMatchObject({
      status: "failed",
      note: expect.stringContaining("may have been delivered"),
    });
    const refused = start({}, { "chat.postMessage": { failure: "refused" } });
    expect((await decide(refused, { channel: "general", text: "hi" }, "approve")).note).toContain(
      "Network refused",
    );
  });

  it("waits out a rate limit before sending, then sends once", async () => {
    let calls = 0;
    const h = start(
      {},
      {
        "chat.postMessage": () =>
          ++calls === 1
            ? { status: 429, headers: { "retry-after": "1" }, body: "" }
            : { body: { ok: true, ts: "1.2", channel: "C01GENERAL" } },
      },
    );
    const outcome = await decide(h, { channel: "general", text: "hi" }, "approve");
    expect(outcome.status).toBe("posted");
    expect(posts(h)).toHaveLength(2);
  });
});

describe("messages proposed in the panel", () => {
  it("/slack post stages a card; Post sends it", async () => {
    const h = start();
    await h.command("post #general Hello   there\nsecond line");
    expect(posts(h)).toEqual([]);
    expect(h.panel()).toContain("Approve: Post to #general");
    expect(card(h)).toBe("Hello   there\nsecond line");
    await h.press(button(h, "approve") ?? "");
    expect(posts(h)[0]?.params["text"]).toBe("Hello   there\nsecond line");
    expect(h.panel()).toContain("Done: Post to #general");
  });

  it("/slack reply stages a thread reply", async () => {
    const h = start();
    await h.command("reply C01GENERAL 1763632200.000100 Thanks, shipped");
    expect(h.panel()).toContain("Approve: Reply in #general");
    await h.press(button(h, "approve") ?? "");
    expect(posts(h)[0]?.params).toMatchObject({
      channel: "C01GENERAL",
      thread_ts: "1763632200.000100",
      text: "Thanks, shipped",
    });
  });

  it("/slack share with a channel stages the text; /slack code fences it and keeps its lines", async () => {
    const h = start();
    await h.command("share #random Release notes are up");
    expect(h.panel()).toContain("Approve: Post to #random");
    await h.press(button(h, "discard") ?? "");
    await h.command("code #random def f():\n    return 1\n\nprint(f())");
    expect(card(h)).toBe("```\ndef f():\n    return 1\n\nprint(f())\n```");
  });

  it("/slack share without a channel offers the channels, and picking one stages the text", async () => {
    const h = start();
    await h.command("share The summary of this chat");
    expect(h.panel()).toContain("Share this to…");
    expect(h.panelIds()).toEqual(
      expect.arrayContaining([
        "share:C01GENERAL",
        "share:G03SECRET0",
        "share:C02RANDOM0",
        "draft-clear",
      ]),
    );
    expect(posts(h)).toEqual([]);
    await h.press("share:G03SECRET0");
    expect(h.panel()).toContain("Approve: Post to #leads");
    expect(h.panel()).not.toContain("Share this to…");
    await h.press(button(h, "approve") ?? "");
    expect(posts(h)[0]?.params).toMatchObject({
      channel: "G03SECRET0",
      text: "The summary of this chat",
    });
  });

  it("a shared code block waits for a channel too, and Cancel drops it", async () => {
    const h = start();
    await h.command("code x = 1");
    expect(h.panel()).toContain("Share this code to…");
    await h.press("share:C01GENERAL");
    expect(h.panel()).toContain("```\nx = 1\n```");
    await h.press(button(h, "discard") ?? "");
    await h.command("share again");
    await h.press("draft-clear");
    expect(h.panel()).not.toContain("Share this");
  });

  it("submitting the message field of an opened channel stages a card; in a thread it replies there", async () => {
    const h = start();
    await h.press("open:C01GENERAL");
    expect(h.nodes().find((node) => node.nodeId === "compose")).toMatchObject({
      kind: "input",
      value: "",
    });
    expect(h.panelIds()).not.toContain("send");
    await h.type("compose", "Hi team");
    expect(posts(h)).toEqual([]);
    expect(h.panel()).toContain("Approve: Post to #general");
    expect(h.nodes().find((node) => node.nodeId === "compose")?.value).toBe("");
    await h.press(button(h, "approve") ?? "");
    expect(posts(h)[0]?.params["text"]).toBe("Hi team");
    // The channel the panel shows is read again after the message went to it.
    expect(h.calls("conversations.history")).toHaveLength(2);
    await h.press("thread:0");
    await h.type("compose", "Replying here");
    await h.press(button(h, "approve") ?? "");
    expect(posts(h)[1]?.params).toMatchObject({
      text: "Replying here",
      thread_ts: "1763632200.000100",
    });
  });

  it("leaves what was typed in the field when the proposal is refused, and takes no other field", async () => {
    const h = start();
    await expect(h.type("compose", "hello")).resolves.toMatchObject({
      status: expect.stringContaining("Open a channel first"),
    });
    await h.press("open:C01GENERAL");
    await h.type("compose", "   ");
    expect(h.panel()).toContain("text is required");
    expect(h.nodes().find((node) => node.nodeId === "compose")?.value).toBe("   ");
    await expect(h.type("other", "x")).rejects.toThrow(/Unsupported Slack field/u);
    await expect(h.type("compose", "x".repeat(3001))).rejects.toThrow(/Unsupported Slack field/u);
    expect(posts(h)).toEqual([]);
  });

  it("Post with a revoked token is reported, never sent", async () => {
    const h = start({}, { "chat.postMessage": { body: { ok: false, error: "token_revoked" } } });
    await h.command("post #general hi");
    await h.press(button(h, "approve") ?? "");
    expect(h.panel()).toContain("Not confirmed: Post to #general");
    expect(h.panel()).toContain("token_revoked");
  });
});

describe("a card the host did not show", () => {
  it("fails the call and is gone: the next message still works and Post cannot send the failed one", async () => {
    const h = start();
    h.refuseNextPanel();
    const failed = await h
      .invoke("slack_post", { channel: "#general", text: "Never seen" })
      .then(() => "", String);
    const next = h.invoke("slack_post", { channel: "#general", text: "Seen" });
    await shownButton(h, "approve");
    expect(h.panel()).not.toContain("Never seen");
    await h.press("approve-w1");
    expect(posts(h)).toEqual([]);
    await h.press(button(h, "approve") ?? "");
    expect(await next).toMatchObject({ status: "posted", preview: "Seen" });
    expect(posts(h)).toHaveLength(1);
    expect(failed).toContain("Nothing was sent: the change is too long to show, split it.");
  });

  it("does not stay when the person wrote it, and the text goes back where it was", async () => {
    const h = start();
    await h.press("open:C01GENERAL");
    h.refuseNextPanel();
    const typed = await h.type("compose", "Never seen").then(() => "", String);
    await h.press("reload");
    expect(button(h, "approve")).toBeUndefined();
    await h.press("approve-w1");
    expect(posts(h)).toEqual([]);
    expect(h.nodes().find((node) => node.nodeId === "compose")?.value).toBe("Never seen");
    expect(typed).toContain("Nothing was sent: the change is too long to show, split it.");

    h.refuseNextPanel();
    const command = await h.command("post #general Not seen either").then(() => "", String);
    await h.command("share Some text");
    expect(button(h, "approve")).toBeUndefined();
    expect(command).toContain("Nothing was sent");

    h.refuseNextPanel();
    await expect(h.command("post #general Refused as well")).rejects.toThrow("Nothing was sent");
    await h.press("close");
    expect(h.panel()).toContain("Some text");

    h.refuseNextPanel();
    await expect(h.press("share:C01GENERAL")).rejects.toThrow("Nothing was sent");
    await h.press("close");
    expect(h.panelIds()).toContain("draft");
    await h.press("share:C01GENERAL");
    await h.press(button(h, "approve") ?? "");
    expect(posts(h).map((post) => post.params["text"])).toEqual(["Some text"]);
  });
});
