import { describe, expect, it } from "vitest";
import { createHarness, ENDPOINT, SETTINGS, type Harness, type Route } from "./harness.ts";
import { GENERAL, PARENT, POSTED, THREAD_CHANNEL } from "./fixtures.ts";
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
/** Runs discord_post, presses `kind` (approve or discard) on its card once it shows, and returns the answer. */
async function decide(h: Harness, input: unknown, kind: string) {
  const call = h.invoke("discord_post", input) as Promise<unknown> as Promise<Outcome>;
  await h.press(await shownButton(h, kind));
  return call;
}
/** The exact text of the first card; `panel()` squeezes runs of spaces. */
const card = (h: Harness) => h.nodes().find((node) => /^write-w\d+-text$/u.test(node.nodeId))?.text;
const POST = `POST /channels/${GENERAL.id}/messages`;
const posts = (h: Harness) => h.calls(POST);

describe("discord_post needs the user's word", () => {
  it("sends nothing until Post, shows the exact text and destination, then sends exactly that", async () => {
    const h = start();
    const text = "Deploy is **done** :tada:\nSee <https://example.org> @everyone";
    const call = h.invoke("discord_post", {
      channel: "#general",
      text,
    }) as Promise<unknown> as Promise<Outcome>;
    await shownButton(h, "approve");
    expect(posts(h)).toEqual([]);
    expect(h.panel()).toContain("Approve: Post to #general in Acme");
    expect(h.panel()).toContain(
      `#general in Acme (${GENERAL.id}) · new message · no mention in it notifies anyone · POST ${ENDPOINT}/channels/${GENERAL.id}/messages`,
    );
    expect(card(h)).toBe(text);
    await h.press(button(h, "approve") ?? "");
    const outcome = await call;
    expect(outcome).toMatchObject({
      status: "posted",
      action: "Post to #general in Acme",
      preview: text,
    });
    expect(outcome.note).toBe(`sent to #general as ${POSTED.id}`);
    expect(posts(h)).toHaveLength(1);
    expect(posts(h)[0]).toMatchObject({ destination: "discord-post" });
    expect(posts(h)[0]?.headers["Content-Type"]).toBe("application/json");
    // Nothing in the text can notify anyone.
    expect(posts(h)[0]?.body).toEqual({ content: text, allowed_mentions: { parse: [] } });
    expect(h.panel()).toContain(
      `Done: Post to #general in Acme (sent to #general as ${POSTED.id})`,
    );
    expect(h.panelIds().some((id) => id.startsWith("approve-"))).toBe(false);
  });

  it("shows Post with an icon and Discard in words", async () => {
    const h = start();
    const call = h.invoke("discord_post", { channel: "general", text: "hi" });
    await shownButton(h, "approve");
    expect(
      h
        .nodes()
        .filter((node) => /^(approve|discard)-/u.test(node.nodeId))
        .map((node) => [node.label, node.icon]),
    ).toEqual([
      ["Post", "success"],
      ["Discard", undefined],
    ]);
    await h.press(button(h, "discard") ?? "");
    await call;
  });

  it("replies to a message, naming it in the card and referencing it in the request", async () => {
    const h = start();
    const outcome = await decide(
      h,
      { channel: "general", text: "On it", reply_to: PARENT.id },
      "approve",
    );
    expect(outcome).toMatchObject({ status: "posted", action: "Reply in #general in Acme" });
    expect(posts(h)[0]?.body["message_reference"]).toEqual({
      message_id: PARENT.id,
      fail_if_not_exists: false,
    });
    expect(outcome.target).toContain(`reply to message ${PARENT.id}`);
  });

  it("posts into a thread, which is a channel", async () => {
    const h = start();
    await decide(h, { channel: "#deploy-talk", text: "Hello thread" }, "approve");
    expect(h.calls(`POST /channels/${THREAD_CHANNEL.id}/messages`)).toHaveLength(1);
  });

  it("shares a code block fenced, with a fence inside the code broken so it cannot end the block", async () => {
    const h = start();
    const call = h.invoke("discord_post", {
      channel: "general",
      text: "The fix:",
      code: "const a = 1;\n```\nconst b = 2;\n\n",
    }) as Promise<unknown> as Promise<Outcome>;
    await shownButton(h, "approve");
    const expected = "The fix:\n```\nconst a = 1;\n`\u200b`\u200b`\u200b\nconst b = 2;\n```";
    expect(card(h)).toBe(expected);
    await h.press(button(h, "approve") ?? "");
    expect((await call).preview).toBe(expected);
    expect(posts(h)[0]?.body["content"]).toBe(expected);
  });

  it("sends nothing on Discard and tells the model", async () => {
    const h = start();
    const outcome = await decide(h, { channel: "general", text: "never mind" }, "discard");
    expect(outcome).toMatchObject({
      status: "discarded",
      note: "The user discarded it; nothing was sent.",
    });
    expect(posts(h)).toEqual([]);
    expect(h.panel()).toContain("Discarded: Post to #general in Acme");
  });

  it("sends nothing when the user does not answer before the deadline", async () => {
    const h = start();
    const outcome = (await h.invoke(
      "discord_post",
      { channel: "general", text: "hello" },
      3010,
    )) as unknown as Outcome;
    expect(outcome).toMatchObject({
      status: "expired",
      note: expect.stringContaining("nothing was sent"),
    });
    expect(posts(h)).toEqual([]);
    expect(h.panel()).toContain("Expired: Post to #general in Acme. Nothing was sent.");
    expect(h.panelIds().some((id) => id.startsWith("approve-"))).toBe(false);
  });

  it("refuses a bad proposal before showing any card, and a message over 2000 characters", async () => {
    const h = start();
    await expect(h.invoke("discord_post", { channel: "general", text: "   " })).rejects.toThrow(
      /text is required/u,
    );
    await expect(
      h.invoke("discord_post", { channel: "general", text: "x".repeat(2000), code: "y" }),
    ).rejects.toThrow(/characters; Discord's limit is 2000/u);
    await expect(
      h.invoke("discord_post", { channel: "general", text: "x", reply_to: "yesterday" }),
    ).rejects.toThrow(/reply_to is a message id/u);
    await expect(h.invoke("discord_post", { channel: "nope", text: "x" })).rejects.toThrow(
      /No channel “nope”/u,
    );
    expect(h.panelIds().some((id) => id.startsWith("approve-"))).toBe(false);
    expect(posts(h)).toEqual([]);
    // Exactly 2000 characters is allowed, and the card shows all of them.
    const full = "界".repeat(2000);
    await decide(h, { channel: "general", text: full }, "approve");
    expect(posts(h)[0]?.body["content"]).toBe(full);
  });

  it("refuses when no POST destination covers the endpoint, before showing a card", async () => {
    const h = start({ destinations: [{ ...SETTINGS.destinations[0] }] });
    await expect(h.invoke("discord_post", { channel: "general", text: "x" })).rejects.toThrow(
      /No POST destination covers/u,
    );
  });

  it("reports a Discord refusal after Post as not confirmed, with the way out", async () => {
    const h = start(
      {},
      { [POST]: { status: 403, body: { code: 50013, message: "Missing Permissions" } } },
    );
    const outcome = await decide(h, { channel: "general", text: "hi" }, "approve");
    expect(outcome.status).toBe("failed");
    expect(outcome.note).toContain("Not confirmed: HTTP 403 from POST");
    expect(outcome.note).toContain("Missing Permissions: the bot lacks access or a permission");
  });

  it("says a message lost in transit may have been delivered, and that an outright refusal was not", async () => {
    const h = start({}, { [POST]: { failure: "failed" } });
    const lost = await decide(h, { channel: "general", text: "hi" }, "approve");
    expect(lost).toMatchObject({
      status: "failed",
      note: expect.stringContaining("may have been delivered"),
    });
    const refused = start({}, { [POST]: { failure: "refused" } });
    expect((await decide(refused, { channel: "general", text: "hi" }, "approve")).note).toContain(
      "Network refused",
    );
  });

  it("counts a send the host reported only by status as posted", async () => {
    const h = start({}, { [POST]: { body: "", withheld: "credential-bearing response withheld" } });
    const outcome = await decide(h, { channel: "general", text: "hi" }, "approve");
    expect(outcome).toMatchObject({ status: "posted", note: "sent to #general" });
  });

  it("waits out a rate limit before sending, then sends once", async () => {
    let calls = 0;
    const h = start(
      {},
      {
        [POST]: () =>
          ++calls === 1
            ? { status: 429, headers: { "retry-after": "1" }, body: { retry_after: 1 } }
            : { body: POSTED },
      },
    );
    const outcome = await decide(h, { channel: "general", text: "hi" }, "approve");
    expect(outcome.status).toBe("posted");
    expect(posts(h)).toHaveLength(2);
  });
});

describe("messages proposed in the panel", () => {
  it("/discord post stages a card; Post sends it", async () => {
    const h = start();
    await h.command("post #general Hello   there\nsecond line");
    expect(posts(h)).toEqual([]);
    expect(h.panel()).toContain("Approve: Post to #general in Acme");
    expect(card(h)).toBe("Hello   there\nsecond line");
    await h.press(button(h, "approve") ?? "");
    expect(posts(h)[0]?.body["content"]).toBe("Hello   there\nsecond line");
    expect(h.panel()).toContain("Done: Post to #general");
  });

  it("/discord reply stages a reply to a message id", async () => {
    const h = start();
    await h.command(`reply ${GENERAL.id} ${PARENT.id} Thanks, shipped`);
    expect(h.panel()).toContain("Approve: Reply in #general in Acme");
    await h.press(button(h, "approve") ?? "");
    expect(posts(h)[0]?.body).toMatchObject({
      content: "Thanks, shipped",
      message_reference: { message_id: PARENT.id },
    });
  });

  it("/discord share with a channel stages the text; /discord code fences it and keeps its lines", async () => {
    const h = start();
    await h.command("share #dev Release notes are up");
    expect(h.panel()).toContain("Approve: Post to #dev");
    await h.press(button(h, "discard") ?? "");
    await h.command("code #dev def f():\n    return 1\n\nprint(f())");
    expect(card(h)).toBe("```\ndef f():\n    return 1\n\nprint(f())\n```");
  });

  it("/discord share without a channel offers the channels, and picking one stages the text", async () => {
    const h = start();
    await h.command("share The summary of this chat");
    expect(h.panel()).toContain("Share this to…");
    expect(h.panelIds()).toEqual(
      expect.arrayContaining([`share:${GENERAL.id}`, "share:200000000000000003", "draft-clear"]),
    );
    // A thread is a place to read and answer, not one to offer for sharing.
    expect(h.panelIds()).not.toContain(`share:${THREAD_CHANNEL.id}`);
    expect(posts(h)).toEqual([]);
    await h.press(`share:${GENERAL.id}`);
    expect(h.panel()).toContain("Approve: Post to #general");
    expect(h.panel()).not.toContain("Share this to…");
    await h.press(button(h, "approve") ?? "");
    expect(posts(h)[0]?.body["content"]).toBe("The summary of this chat");
  });

  it("a shared code block waits for a channel too, and Cancel drops it", async () => {
    const h = start();
    await h.command("code x = 1");
    expect(h.panel()).toContain("Share this code to…");
    await h.press(`share:${GENERAL.id}`);
    expect(card(h)).toBe("```\nx = 1\n```");
    await h.press(button(h, "discard") ?? "");
    await h.command("share again");
    await h.press("draft-clear");
    expect(h.panel()).not.toContain("Share this");
  });

  it("submitting the message field of an opened channel stages a card; in a thread it posts there", async () => {
    const h = start();
    await h.press(`open:${GENERAL.id}`);
    expect(h.nodes().find((node) => node.nodeId === "compose")).toMatchObject({
      kind: "input",
      value: "",
    });
    await h.type("compose", "Hi team");
    expect(posts(h)).toEqual([]);
    expect(h.panel()).toContain("Approve: Post to #general");
    expect(h.nodes().find((node) => node.nodeId === "compose")?.value).toBe("");
    await h.press(button(h, "approve") ?? "");
    expect(posts(h)[0]?.body["content"]).toBe("Hi team");
    // The channel the panel shows is read again after the message went to it.
    expect(h.calls(`GET /channels/${GENERAL.id}/messages`)).toHaveLength(2);
    await h.press("thread:0");
    await h.type("compose", "Replying here");
    await h.press(button(h, "approve") ?? "");
    expect(h.calls(`POST /channels/${THREAD_CHANNEL.id}/messages`)[0]?.body["content"]).toBe(
      "Replying here",
    );
  });

  it("leaves what was typed in the field when the proposal is refused, and takes no other field", async () => {
    const h = start();
    await expect(h.type("compose", "hello")).resolves.toMatchObject({
      status: expect.stringContaining("Open a channel first"),
    });
    await h.press(`open:${GENERAL.id}`);
    await h.type("compose", "   ");
    expect(h.panel()).toContain("text is required");
    expect(h.nodes().find((node) => node.nodeId === "compose")?.value).toBe("   ");
    await expect(h.type("other", "x")).rejects.toThrow(/Unsupported Discord field/u);
    await expect(h.type("compose", "x".repeat(2401))).rejects.toThrow(/Unsupported Discord field/u);
    expect(posts(h)).toEqual([]);
  });

  it("Post with a revoked token is reported, never hidden", async () => {
    const h = start({}, { [POST]: { status: 401, body: { message: "401: Unauthorized" } } });
    await h.command("post #general hi");
    await h.press(button(h, "approve") ?? "");
    expect(h.panel()).toContain("Not confirmed: Post to #general");
    expect(h.panel()).toContain("401: Unauthorized");
  });
});

describe("a card the host did not show", () => {
  it("fails the call and is gone: the next message still works and Post cannot send the failed one", async () => {
    const h = start();
    h.refuseNextPanel();
    const failed = await h
      .invoke("discord_post", { channel: "#general", text: "Never seen" })
      .then(() => "", String);
    const next = h.invoke("discord_post", { channel: "#general", text: "Seen" });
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
    await h.press(`open:${GENERAL.id}`);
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
    await expect(h.press(`share:${GENERAL.id}`)).rejects.toThrow("Nothing was sent");
    await h.press("close");
    expect(h.panelIds()).toContain("draft");
    await h.press(`share:${GENERAL.id}`);
    await h.press(button(h, "approve") ?? "");
    expect(posts(h).map((post) => post.body["content"])).toEqual(["Some text"]);
  });
});
