import { describe, expect, it, vi } from "vitest";
import { TOKEN_SETTINGS, type Harness } from "./harness.ts";
import { BRANCH } from "./routes.ts";
import { harness } from "./use.ts";

/** The write tool call stays pending until the user presses a button on the card. */
const ready = (h: Harness) => vi.waitFor(() => expect(h.panelIds()).toContain("approve-w1"));
const posted = (h: Harness) => h.ghCalls().filter((entry) => entry.method === "POST");

describe("approval-gated writes through the GitHub CLI", () => {
  it("waits with a preview, sends nothing, and posts exactly that comment only after Post", async () => {
    const h = harness();
    const call = h.invoke("github.issue.comment", { number: 9, body: "Fixed in #12" });
    await ready(h);
    expect(posted(h)).toEqual([]);
    expect(h.panel()).toContain("Approve: Comment on issue #9");
    expect(h.panel()).toContain("acme/app#9");
    expect(h.panel()).toContain("Fixed in #12");
    expect(h.panels.at(-1)?.required).toContain("button");

    await h.press("approve-w1");
    expect(await call).toMatchObject({
      status: "posted",
      target: "acme/app#9",
      preview: "Fixed in #12",
      note: "HTTP 201 https://github.com/acme/app/issues/9#issuecomment-5",
    });
    expect(posted(h)).toEqual([
      expect.objectContaining({
        host: "github.com",
        endpoint: "repos/acme/app/issues/9/comments",
        body: '{"body":"Fixed in #12"}',
      }),
    ]);
    expect(h.panel()).toContain("Done: Comment on issue #9 (HTTP 201");
    expect(h.panelIds()).not.toContain("approve-w1");
    await expect(h.press("approve-w1")).rejects.toThrow("Unsupported GitHub action");
    expect(posted(h)).toHaveLength(1);
  });

  it("sends nothing and tells the model when the user discards", async () => {
    const h = harness();
    const call = h.invoke("github.pr.comment", { number: 7, body: "Not now" });
    await ready(h);
    await h.press("discard-w1");
    expect(await call).toMatchObject({ status: "discarded" });
    expect(posted(h)).toEqual([]);
    expect(h.panel()).toContain("Discarded: Comment on pull request #7");
  });

  it("expires without sending when the user never answers, and the card goes away", async () => {
    const h = harness();
    const call = h.invoke("github.pr.comment", { number: 7, body: "Too late" }, 3050);
    expect(await call).toMatchObject({ status: "expired" });
    expect(posted(h)).toEqual([]);
    expect(h.panel()).toContain("Expired: Comment on pull request #7");
    expect(h.panelIds()).not.toContain("approve-w1");
  });

  it("comments on the pull request of the current branch when no number is given", async () => {
    const h = harness({ git: BRANCH });
    const call = h.invoke("github.pr.comment", { body: "Rebased" });
    await ready(h);
    expect(h.panel()).toContain("Comment on pull request #7");
    await h.press("approve-w1");
    expect(await call).toMatchObject({ status: "posted" });
    expect(posted(h)[0]?.endpoint).toBe("repos/acme/app/issues/7/comments");
  });

  it("opens a pull request from the current branch against the default branch", async () => {
    const h = harness({ git: BRANCH });
    const call = h.invoke("github.pr.create", { title: "Add cache", body: "Details", draft: true });
    await ready(h);
    expect(h.panel()).toContain("Create draft pull request");
    expect(h.panel()).toContain("acme/app: feature/cache → main");
    expect(posted(h)).toEqual([]);
    await h.press("approve-w1");
    expect(await call).toMatchObject({ status: "posted" });
    expect(JSON.parse(posted(h)[0]?.body ?? "")).toEqual({
      title: "Add cache",
      head: "feature/cache",
      base: "main",
      body: "Details",
      draft: true,
    });
  });

  it("opens an issue with labels", async () => {
    const h = harness();
    const call = h.invoke("github.issue.create", { title: "Crash", labels: ["bug"] });
    await ready(h);
    expect(h.panel()).toContain("Labels: bug");
    await h.press("approve-w1");
    await call;
    expect(JSON.parse(posted(h)[0]?.body ?? "")).toEqual({
      title: "Crash",
      body: "",
      labels: ["bug"],
    });
  });

  it("posts a review with line comments on the new side of the diff", async () => {
    const h = harness();
    const call = h.invoke("github.pr.review", {
      number: 7,
      event: "REQUEST_CHANGES",
      body: "Needs a TTL.",
      comments: [{ path: "src/cache.ts", line: 12, body: "Expire this." }],
    });
    await ready(h);
    expect(h.panel()).toContain("Approve: Request changes on pull request #7");
    expect(h.panel()).toContain("src/cache.ts:12  Expire this.");
    await h.press("approve-w1");
    expect(await call).toMatchObject({ status: "posted" });
    expect(posted(h)[0]?.endpoint).toBe("repos/acme/app/pulls/7/reviews");
    expect(JSON.parse(posted(h)[0]?.body ?? "")).toEqual({
      event: "REQUEST_CHANGES",
      body: "Needs a TTL.",
      comments: [{ path: "src/cache.ts", line: 12, side: "RIGHT", body: "Expire this." }],
    });
  });

  it("refuses an empty review and a bad verdict before any card", async () => {
    const h = harness();
    await expect(h.invoke("github.pr.review", { number: 7 })).rejects.toThrow(
      "A review needs a body or comments",
    );
    await expect(h.invoke("github.pr.review", { number: 7, event: "MERGE" })).rejects.toThrow(
      "event must be one of",
    );
    expect(h.panels).toEqual([]);
  });

  it("reports a refused POST as failed, with GitHub's words", async () => {
    const h = harness({
      routes: {
        "POST /repos/acme/app/issues/9/comments": {
          status: 403,
          body: '{"message":"Resource not accessible by integration"}',
        },
      },
    });
    const call = h.invoke("github.issue.comment", { number: 9, body: "x" });
    await ready(h);
    await h.press("approve-w1");
    const result = (await call) as { status: string; note: string };
    expect(result.status).toBe("failed");
    expect(result.note).toContain("Resource not accessible by integration");
    expect(h.panel()).toContain("Not confirmed: Comment on issue #9");
  });
});

describe("approval-gated writes through network destinations", () => {
  it("posts only to the destination provisioned for exactly that URL", async () => {
    const h = harness({ settings: TOKEN_SETTINGS });
    const call = h.invoke("github.issue.comment", { number: 9, body: "Fixed" });
    await ready(h);
    expect(h.sent).toEqual([]);
    await h.press("approve-w1");
    expect(await call).toMatchObject({ status: "posted" });
    expect(h.sent).toEqual([
      expect.objectContaining({
        method: "POST",
        destination: "post-comment-9",
        path: "/repos/acme/app/issues/9/comments",
        body: '{"body":"Fixed"}',
      }),
    ]);
    expect(h.ghCalls()).toEqual([]);
  });

  it("refuses a write with no destination for its URL, before showing any card", async () => {
    const h = harness({ settings: TOKEN_SETTINGS });
    await expect(h.invoke("github.issue.create", { title: "x" })).rejects.toThrow(
      "No POST destination is configured for https://api.github.com/repos/acme/app/issues",
    );
    expect(h.panels).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it("posts a late Post, far past the first minute, while the host's budget allows", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const h = harness({ settings: TOKEN_SETTINGS });
      const call = h.invoke("github.issue.comment", { number: 9, body: "Late" }, 600_000);
      await vi.waitFor(() => expect(h.panelIds()).toContain("approve-w1"));
      await vi.advanceTimersByTimeAsync(300_000);
      expect(h.panelIds()).toContain("approve-w1");
      await h.press("approve-w1");
      expect(await call).toMatchObject({ status: "posted" });
    } finally {
      vi.useRealTimers();
    }
  });
});
