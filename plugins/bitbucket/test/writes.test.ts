import { describe, expect, it } from "vitest";
import { createHarness, P, SETTINGS, type Harness, type Route } from "./harness.ts";
import { ENCODED, UUID } from "./fixtures.ts";

const start = (routes: Record<string, Route> = {}, settings: Record<string, unknown> = SETTINGS) =>
  createHarness({ settings, routes });
const PRS = `${P}/pullrequests`;
const BASE = "https://bitbucket.test/2.0/repositories/acme/web";
const COMMENT = {
  action: "comment",
  repo: "acme/web",
  number: 12,
  body: "Looks good, merging after CI.\n\n- a\n- “b”",
};
const without = (method: string) => ({
  ...SETTINGS,
  destinations: SETTINGS.destinations.filter((entry) => entry.method !== method),
});

const writes = (h: Harness) => h.sent.filter((entry) => !entry.call.startsWith("GET"));

/** The id of the first panel node whose id starts with `prefix`, waiting for the panel to show it. */
async function waitFor(h: Harness, prefix: string): Promise<string> {
  for (let tries = 0; tries < 200; tries++) {
    const found = h.panelIds().find((id) => id.startsWith(prefix));
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`no ${prefix} in ${h.panelIds().join(", ")}`);
}
interface Outcome {
  status: string;
  action: string;
  target: string;
  request: string;
  preview: string;
  note: string;
}
const update = (h: Harness, input: unknown, remainingMs?: number) =>
  h.invoke("bitbucket_update", input, remainingMs) as unknown as Promise<Outcome>;

describe("bitbucket_update", () => {
  it("shows the exact request and text, sends nothing before Send, then sends exactly that", async () => {
    const h = start();
    const call = update(h, COMMENT);
    const send = await waitFor(h, "send-");
    expect(h.panel()).toContain("Confirm: Comment on #12");
    expect(h.panel()).toContain("acme/web · #12 Add the login page");
    expect(h.panel()).toContain(`POST ${BASE}/pullrequests/12/comments`);
    expect(h.panel()).toContain("Looks good, merging after CI.\n\n- a\n- “b”");
    expect(writes(h)).toHaveLength(0);
    await h.press(send);
    const done = await call;
    expect(done).toMatchObject({ status: "sent", action: "Comment on #12" });
    expect(done.request).toBe(`POST ${BASE}/pullrequests/12/comments`);
    expect(done.note).toBe("commented on #12 (comment 4444)");
    const posts = h.calls(`POST ${PRS}/12/comments`);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({ content: { raw: COMMENT.body } });
    expect(posts[0]?.destination).toBe("bitbucket-post");
    expect(posts[0]?.headers["Content-Type"]).toBe("application/json");
    expect(h.panel()).toContain("Done: Comment on #12");
  });

  it("approves with a POST and no body, and unapproves with a DELETE", async () => {
    const h = start();
    let call = update(h, { action: "approve", repo: "acme/web", number: 12 });
    expect(await waitFor(h, "send-")).toBeTruthy();
    expect(h.panel()).toContain(`POST ${BASE}/pullrequests/12/approve`);
    expect(h.panel()).toContain("as the connected account. No body.");
    await h.press(await waitFor(h, "send-"));
    expect((await call).note).toBe("approved #12");
    expect(h.calls(`POST ${PRS}/12/approve`)[0]).toMatchObject({ body: {} });
    call = update(h, { action: "unapprove", repo: "acme/web", number: 12 });
    await waitFor(h, "send-");
    expect(h.panel()).toContain(`DELETE ${BASE}/pullrequests/12/approve`);
    await h.press(await waitFor(h, "send-"));
    expect((await call).note).toBe("unapproved #12");
    expect(h.calls(`DELETE ${PRS}/12/approve`)[0]?.destination).toBe("bitbucket-delete");
  });

  it("merges with the repository's strategy, or with exactly the options given", async () => {
    const h = start();
    let call = update(h, { action: "merge", repo: "acme/web", number: 12 });
    await waitFor(h, "send-");
    expect(h.panel()).toContain(`POST ${BASE}/pullrequests/12/merge`);
    expect(h.panel()).toContain("with the repository's default strategy. No body.");
    await h.press(await waitFor(h, "send-"));
    expect((await call).note).toBe("merged #12");
    expect(h.calls(`POST ${PRS}/12/merge`)[0]?.body).toEqual({});
    call = update(h, {
      action: "merge",
      repo: "acme/web",
      number: 12,
      strategy: "squash",
      close_source_branch: true,
    });
    await waitFor(h, "send-");
    expect(h.panel()).toContain('{"merge_strategy":"squash","close_source_branch":true}');
    await h.press(await waitFor(h, "send-"));
    await call;
    expect(h.calls(`POST ${PRS}/12/merge`)[1]?.body).toEqual({
      merge_strategy: "squash",
      close_source_branch: true,
    });
  });

  it("reruns a pipeline on the same branch and commit, found by its build number", async () => {
    const h = start();
    const call = update(h, { action: "rerun_pipeline", repo: "acme/web", number: 31 });
    await waitFor(h, "send-");
    expect(h.panel()).toContain("Confirm: Rerun pipeline #31");
    expect(h.panel()).toContain(`POST ${BASE}/pipelines/`);
    expect(h.panel()).toContain("feature/login");
    await h.press(await waitFor(h, "send-"));
    expect((await call).note).toBe("started pipeline #33 on feature/login");
    expect(h.calls(`POST ${P}/pipelines/`)[0]?.body).toEqual({
      target: {
        type: "pipeline_ref_target",
        ref_type: "branch",
        ref_name: "feature/login",
        commit: { type: "commit", hash: "0123456789abcdef0123456789abcdef01234567" },
      },
    });
  });

  it("sends nothing when the user discards, and tells the model", async () => {
    const h = start();
    const call = update(h, COMMENT);
    await h.press(await waitFor(h, "discard-"));
    expect((await call).status).toBe("discarded");
    expect(writes(h)).toHaveLength(0);
  });

  it("expires without sending when nobody answers before the deadline", async () => {
    const h = start();
    const done = await update(h, COMMENT, 3010);
    expect(done.status).toBe("expired");
    expect(writes(h)).toHaveLength(0);
    expect(h.panel()).toContain("Expired: Comment on #12. Nothing was sent.");
    expect(h.panelIds().some((id) => id.startsWith("send-"))).toBe(false);
  });

  it("reports a failure as not confirmed, with what Bitbucket said", async () => {
    const h = start({
      [`POST ${PRS}/12/comments`]: {
        status: 403,
        body: { type: "error", error: { message: "Forbidden" } },
      },
    });
    const call = update(h, COMMENT);
    await h.press(await waitFor(h, "send-"));
    const done = await call;
    expect(done.status).toBe("failed");
    expect(done.note).toMatch(/Not confirmed: HTTP 403: Forbidden/u);
  });

  it("leaves a lost connection's outcome unknown rather than claiming it failed cleanly", async () => {
    const h = start({ [`POST ${PRS}/12/merge`]: { failure: "failed" } });
    const call = update(h, { action: "merge", repo: "acme/web", number: 12 });
    await h.press(await waitFor(h, "send-"));
    const done = await call;
    expect(done.status).toBe("failed");
    expect(done.note).toMatch(/may have been delivered/u);
  });

  it("refuses before any card when the target does not exist or the call is malformed", async () => {
    const h = start({
      [`GET ${PRS}/99`]: { status: 404, body: { type: "error", error: { message: "gone" } } },
    });
    await expect(update(h, { ...COMMENT, number: 99 })).rejects.toThrow(/404/u);
    await expect(update(h, { ...COMMENT, body: "  " })).rejects.toThrow(/body is required/u);
    await expect(update(h, { ...COMMENT, action: "decline" })).rejects.toThrow(/action is one of/u);
    await expect(update(h, { ...COMMENT, number: 0 })).rejects.toThrow(/positive/u);
    await expect(update(h, { action: "approve", repo: "acme/web" })).rejects.toThrow(
      /number is required/u,
    );
    await expect(update(h, { ...COMMENT, body: "x".repeat(8001) })).rejects.toThrow(
      /limit is 8000/u,
    );
    await expect(update(h, { ...COMMENT, body: "\u0001".repeat(3000) })).rejects.toThrow(
      /too long to send once encoded/u,
    );
    await expect(
      update(h, { action: "merge", repo: "acme/web", number: 12, strategy: "yolo" }),
    ).rejects.toThrow(/strategy is one of/u);
    await expect(
      update(h, { action: "merge", repo: "acme/web", number: 12, close_source_branch: "yes" }),
    ).rejects.toThrow(/true or false/u);
    await expect(
      update(h, { action: "rerun_pipeline", repo: "acme/web", number: 5 }),
    ).rejects.toThrow(/No pipeline 5/u);
    expect(h.panels).toHaveLength(0);
  });

  it("refuses to approve or merge a pull request that is not open", async () => {
    const h = start({
      [`GET ${PRS}/12`]: { body: { ...JSON.parse("{}"), id: 12, state: "MERGED", title: "t" } },
    });
    await expect(update(h, { action: "merge", repo: "acme/web", number: 12 })).rejects.toThrow(
      /is merged; only an open one changes/u,
    );
    await expect(update(h, { action: "approve", repo: "acme/web", number: 12 })).rejects.toThrow(
      /only an open one/u,
    );
  });

  it("refuses up front when no destination of the request's method covers the API, without asking the user", async () => {
    await expect(update(start({}, without("POST")), COMMENT)).rejects.toThrow(
      /No POST destination covers/u,
    );
    const h = start({}, without("DELETE"));
    await expect(update(h, { action: "unapprove", repo: "acme/web", number: 12 })).rejects.toThrow(
      /No DELETE destination covers/u,
    );
    expect(h.panelIds().some((id) => id.startsWith("send-"))).toBe(false);
  });

  it("says how to connect when the package has no destinations", async () => {
    await expect(update(start({}, { destinations: [] as never }), COMMENT)).rejects.toThrow(
      /not connected/u,
    );
  });
});

describe("what the panel proposes itself", () => {
  it("comments from the field on an open pull request: a card with the text, sent on Send", async () => {
    const h = start();
    await h.command("#12 acme/web");
    await h.type("compose", "Ship it");
    expect(h.panel()).toContain("Confirm: Comment on #12");
    expect(h.panel()).toContain("Ship it");
    expect(h.calls(`POST ${PRS}/12/comments`)).toHaveLength(0);
    await h.press(await waitFor(h, "send-"));
    expect(h.calls(`POST ${PRS}/12/comments`)[0]?.body).toEqual({ content: { raw: "Ship it" } });
    // The pull request is read again so the new comment shows.
    expect(h.calls(`GET ${PRS}/12`).length).toBeGreaterThanOrEqual(2);
    expect(h.panel()).toContain("Done: Comment on #12");
  });

  it("refuses a field from a list, a long text and the wrong field", async () => {
    const h = start();
    await h.command("prs acme/web");
    await h.type("compose", "hi");
    expect(h.panel()).toContain("Open a pull request first.");
    await expect(h.type("compose", "x".repeat(8001))).rejects.toThrow(/Unsupported/u);
    await expect(h.type("other", "x")).rejects.toThrow(/Unsupported/u);
  });

  it("approves, unapproves and merges from the buttons: a card each, a request only on Send", async () => {
    const h = start();
    await h.command("#12 acme/web");
    await h.press("act:approve");
    expect(h.panel()).toContain("Confirm: Approve #12");
    expect(h.calls(`POST ${PRS}/12/approve`)).toHaveLength(0);
    await h.press(await waitFor(h, "send-"));
    expect(h.calls(`POST ${PRS}/12/approve`)).toHaveLength(1);
    expect(h.panel()).toContain("Done: Approve #12 (approved #12)");
    await h.press("act:unapprove");
    await h.press(await waitFor(h, "send-"));
    expect(h.calls(`DELETE ${PRS}/12/approve`)).toHaveLength(1);
    await h.press("act:merge");
    expect(h.panel()).toContain(`POST ${BASE}/pullrequests/12/merge`);
    await h.press(await waitFor(h, "discard-"));
    expect(h.calls(`POST ${PRS}/12/merge`)).toHaveLength(0);
    await h.press("act:merge");
    await h.press(await waitFor(h, "send-"));
    expect(h.calls(`POST ${PRS}/12/merge`)).toHaveLength(1);
    expect(h.panel()).toContain("Done: Merge #12 (merged #12)");
  });

  it("reruns a pipeline from its button after the card, and a newer card replaces an older panel card", async () => {
    const h = start();
    await h.command("pipelines 31 acme/web");
    await h.press("act:rerun");
    expect(h.panel()).toContain("Confirm: Rerun pipeline #31");
    expect(h.calls(`POST ${P}/pipelines/`)).toHaveLength(0);
    await h.press(await waitFor(h, "discard-"));
    expect(h.calls(`POST ${P}/pipelines/`)).toHaveLength(0);
    await h.press("act:rerun");
    await h.press("act:rerun");
    expect(h.panelIds().filter((id) => id.startsWith("send-"))).toHaveLength(1);
    await h.press(await waitFor(h, "send-"));
    expect(h.calls(`POST ${P}/pipelines/`)).toHaveLength(1);
    expect(h.panel()).toContain("Done: Rerun pipeline #31 (started pipeline #33 on feature/login)");
    expect(h.calls(`GET ${P}/pipelines/${ENCODED}/steps/`).length).toBeGreaterThanOrEqual(2);
    expect(UUID).toContain("0000003");
  });

  it("refuses a proposal without a destination for its method", async () => {
    const h = start(
      {},
      {
        ...SETTINGS,
        destinations: SETTINGS.destinations.filter((entry) => entry.method !== "POST"),
      },
    );
    await h.command("#12 acme/web");
    await h.press("act:approve");
    expect(h.panel()).toContain("No POST destination covers");
    await h.press("act:bogus");
    expect(h.panel()).toContain("That action is no longer available.");
  });
});
