import { describe, expect, it } from "vitest";
import { createHarness, P, SETTINGS, type Harness, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, settings: Record<string, unknown> = SETTINGS) =>
  createHarness({ settings, routes });
const mine = { project: "acme/web" };
const COMMENT = {
  kind: "merge_request",
  ...mine,
  number: 12,
  body: "Looks good, merging after CI.\n\n- a\n- “b”",
};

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
  preview: string;
  note: string;
}

describe("gitlab_comment", () => {
  it("shows the exact text and where it goes, sends nothing before Post, then sends exactly that text", async () => {
    const h = start();
    const call = h.invoke("gitlab_comment", COMMENT);
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Comment on !12");
    expect(h.panel()).toContain(
      "acme/web · !12 Add the login page · POST https://gitlab.test/api/v4/projects/…/merge_requests/12/notes",
    );
    expect(h.panel()).toContain("Looks good, merging after CI.\n\n- a\n- “b”");
    expect(h.sent.filter((entry) => entry.call.startsWith("POST"))).toHaveLength(0);
    await h.press(approve);
    const done = (await call) as unknown as Outcome;
    expect(done).toMatchObject({ status: "posted", action: "Comment on !12" });
    expect(done.note).toBe("commented on !12 (note 4444)");
    const posts = h.calls(`POST ${P}/merge_requests/12/notes`);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).toEqual({ body: COMMENT.body });
    expect(posts[0]?.destination).toBe("gitlab-post");
    expect(posts[0]?.headers["Content-Type"]).toBe("application/json");
    expect(h.panel()).toContain("Done: Comment on !12");
  });

  it("comments on an issue through the issue's own route", async () => {
    const h = start();
    const call = h.invoke("gitlab_comment", { kind: "issue", ...mine, number: 7, body: "On it." });
    await h.press(await waitFor(h, "approve-"));
    expect(((await call) as unknown as Outcome).status).toBe("posted");
    expect(h.calls(`POST ${P}/issues/7/notes`)[0]?.body).toEqual({ body: "On it." });
  });

  it("sends nothing when the user discards, and tells the model", async () => {
    const h = start();
    const call = h.invoke("gitlab_comment", COMMENT);
    await h.press(await waitFor(h, "discard-"));
    expect(((await call) as unknown as Outcome).status).toBe("discarded");
    expect(h.sent.filter((entry) => entry.call.startsWith("POST"))).toHaveLength(0);
  });

  it("expires without sending when nobody answers before the deadline", async () => {
    const h = start();
    const done = (await h.invoke("gitlab_comment", COMMENT, 3010)) as unknown as Outcome;
    expect(done.status).toBe("expired");
    expect(h.sent.filter((entry) => entry.call.startsWith("POST"))).toHaveLength(0);
    expect(h.panel()).toContain("Expired: Comment on !12. Nothing was sent.");
    expect(h.panelIds().some((id) => id.startsWith("approve-"))).toBe(false);
  });

  it("reports a failure as not confirmed, with what GitLab said", async () => {
    const h = start({
      [`POST ${P}/merge_requests/12/notes`]: { status: 403, body: { message: "403 Forbidden" } },
    });
    const call = h.invoke("gitlab_comment", COMMENT);
    await h.press(await waitFor(h, "approve-"));
    const done = (await call) as unknown as Outcome;
    expect(done.status).toBe("failed");
    expect(done.note).toMatch(/Not confirmed: HTTP 403: 403 Forbidden/u);
  });

  it("leaves a lost connection's outcome unknown rather than claiming it failed cleanly", async () => {
    const h = start({ [`POST ${P}/merge_requests/12/notes`]: { failure: "failed" } });
    const call = h.invoke("gitlab_comment", COMMENT);
    await h.press(await waitFor(h, "approve-"));
    const done = (await call) as unknown as Outcome;
    expect(done.status).toBe("failed");
    expect(done.note).toMatch(/may have been delivered/u);
  });

  it("refuses before any card when the target does not exist or the call is malformed", async () => {
    const h = start({
      [`GET ${P}/merge_requests/99`]: { status: 404, body: { message: "404 Not found" } },
    });
    await expect(h.invoke("gitlab_comment", { ...COMMENT, number: 99 })).rejects.toThrow(/404/u);
    await expect(h.invoke("gitlab_comment", { ...COMMENT, body: "  " })).rejects.toThrow(
      /body is required/u,
    );
    await expect(h.invoke("gitlab_comment", { ...COMMENT, kind: "pipeline" })).rejects.toThrow(
      /kind is/u,
    );
    await expect(h.invoke("gitlab_comment", { ...COMMENT, number: 0 })).rejects.toThrow(
      /positive/u,
    );
    await expect(
      h.invoke("gitlab_comment", { ...COMMENT, body: "x".repeat(8001) }),
    ).rejects.toThrow(/limit is 8000/u);
    await expect(
      h.invoke("gitlab_comment", { ...COMMENT, body: "\u0001".repeat(3000) }),
    ).rejects.toThrow(/too long to send once encoded/u);
    expect(h.panels).toHaveLength(0);
  });

  it("refuses up front when no POST destination covers the API, without asking the user", async () => {
    const h = start(
      {},
      {
        ...SETTINGS,
        destinations: SETTINGS.destinations.filter((entry) => entry.method === "GET"),
      },
    );
    await expect(h.invoke("gitlab_comment", COMMENT)).rejects.toThrow(
      /No POST destination covers/u,
    );
    expect(h.panelIds().some((id) => id.startsWith("approve-"))).toBe(false);
  });

  it("says how to connect when the package has no destinations", async () => {
    await expect(
      start({}, { destinations: [] as never }).invoke("gitlab_comment", COMMENT),
    ).rejects.toThrow(/not connected/u);
  });
});

describe("what the panel proposes itself", () => {
  it("comments from the field on an open merge request: a card with the text, sent on Post", async () => {
    const h = start();
    await h.command("!12 acme/web");
    expect(h.panelIds()).toContain("compose");
    await h.type("compose", "Ship it");
    expect(h.panel()).toContain("Approve: Comment on !12");
    expect(h.panel()).toContain("Ship it");
    expect(h.calls(`POST ${P}/merge_requests/12/notes`)).toHaveLength(0);
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(`POST ${P}/merge_requests/12/notes`)[0]?.body).toEqual({ body: "Ship it" });
    // The merge request is read again so the new comment shows.
    expect(h.calls(`GET ${P}/merge_requests/12`).length).toBeGreaterThanOrEqual(2);
    expect(h.panel()).toContain("Done: Comment on !12");
  });

  it("refuses a field from a list, a long text and the wrong field", async () => {
    const h = start();
    await h.command("acme/web");
    await h.type("compose", "hi");
    expect(h.panel()).toContain("Open a merge request or an issue first.");
    await expect(h.type("compose", "x".repeat(8001))).rejects.toThrow(/Unsupported/u);
    await expect(h.type("other", "x")).rejects.toThrow(/Unsupported/u);
  });

  it("retries a failed job after the card, and sends a POST to that job's route only on Post", async () => {
    const h = start();
    await h.command("pipelines 9001 acme/web");
    // Only a failed job has a Retry button.
    expect(h.panelIds().filter((id) => id.startsWith("retry:"))).toEqual(["retry:1", "retry:2"]);
    await h.press("retry:1");
    expect(h.panel()).toContain("Approve: Retry job rspec");
    expect(h.panel()).toContain("Run job 77002 “rspec” (stage test) again.");
    expect(h.calls(`POST ${P}/jobs/77002/retry`)).toHaveLength(0);
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(`POST ${P}/jobs/77002/retry`)).toHaveLength(1);
    expect(h.calls(`POST ${P}/jobs/77002/retry`)[0]?.body).toEqual({});
    expect(h.panel()).toContain("Done: Retry job rspec (retrying rspec as job 77010)");
  });

  it("discarding the retry card sends nothing; a newer card replaces an older panel card", async () => {
    const h = start();
    await h.command("pipelines 9001 acme/web");
    await h.press("retry:1");
    await h.press(await waitFor(h, "discard-"));
    expect(h.calls(`POST ${P}/jobs/77002/retry`)).toHaveLength(0);
    await h.press("retry:1");
    await h.press("retry:2");
    expect(h.panelIds().filter((id) => id.startsWith("approve-"))).toHaveLength(1);
    expect(h.panel()).toContain("Retry job slow-e2e");
  });

  it("refuses a retry the panel offers no longer, and one without a POST destination", async () => {
    const h = start(
      {},
      {
        ...SETTINGS,
        destinations: SETTINGS.destinations.filter((entry) => entry.method === "GET"),
      },
    );
    await h.command("pipelines 9001 acme/web");
    await h.press("retry:1");
    expect(h.panel()).toContain("No POST destination covers");
    await h.press("retry:9");
    expect(h.panel()).toContain("That job is no longer shown.");
  });
});
