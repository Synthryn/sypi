import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createHarness, P, SETTINGS, type Harness, type Route } from "./harness.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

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
function waitFor(h: Harness, prefix: string): Promise<string> {
  return eventually(() => {
    const found = h.panelIds().find((id) => id.startsWith(prefix));
    if (found === undefined) throw new Error(`no ${prefix} in ${h.panelIds().join(", ")}`);
    return found;
  });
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

/** A checkout on `feature/login` whose origin is the project on this GitLab. */
function checkout(): string {
  const dir = mkdtempSync(join(tmpdir(), "gitlab-mr-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/feature/login\n");
  writeFileSync(
    join(dir, ".git", "config"),
    '[remote "origin"]\n\turl = git@gitlab.test:acme/web.git\n',
  );
  return dir;
}
const BRANCH = `GET ${P}/repository/branches/feature%2Flogin`;
const onRemote: Record<string, Route> = { [BRANCH]: { body: { name: "feature/login" } } };
const MR_POST = `POST ${P}/merge_requests`;
const posts = (h: Harness) => h.sent.filter((entry) => entry.call.startsWith("POST"));

describe("gitlab_mr_create", () => {
  it("stages a card, sends nothing before Post, then sends exactly the previewed request", async () => {
    const h = createHarness({ routes: onRemote, workspace: checkout() });
    const call = h.invoke("gitlab_mr_create", {
      ...mine,
      title: "Add login",
      description: "Adds /login.",
    });
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Create merge request");
    expect(h.panel()).toContain(
      "acme/web · feature/login → main · POST https://gitlab.test/api/v4/projects/…/merge_requests",
    );
    expect(h.panel()).toContain("Add login\n\nAdds /login.");
    expect(h.panel()).not.toContain("git push");
    expect(posts(h)).toHaveLength(0);
    await h.press(approve);
    const done = (await call) as unknown as Outcome;
    expect(done.status).toBe("posted");
    expect(done.note).toBe("created !13 https://gitlab.test/acme/web/-/merge_requests/13");
    expect(h.calls(MR_POST)).toHaveLength(1);
    expect(h.calls(MR_POST)[0]?.body).toEqual({
      source_branch: "feature/login",
      target_branch: "main",
      title: "Add login",
      description: "Adds /login.",
    });
  });

  it("takes the named source and target, and prefixes Draft: once", async () => {
    const h = createHarness({
      routes: { [`GET ${P}/repository/branches/fix`]: { body: {} } },
    });
    for (const title of ["Fix it", "Draft: Fix it"]) {
      const call = h.invoke("gitlab_mr_create", {
        ...mine,
        title,
        source: "fix",
        target: "release",
        draft: true,
      });
      await h.press(await waitFor(h, "approve-"));
      expect(((await call) as unknown as Outcome).action).toBe("Create draft merge request");
    }
    expect(h.calls(MR_POST).map((entry) => entry.body)).toEqual([
      { source_branch: "fix", target_branch: "release", title: "Draft: Fix it" },
      { source_branch: "fix", target_branch: "release", title: "Draft: Fix it" },
    ]);
    expect(h.calls(`GET ${P}`)).toHaveLength(0);
  });

  it("pushes a branch that is not on the remote first, on Post only, and shows the command", async () => {
    const ran: string[][] = [];
    const h = createHarness({
      workspace: checkout(),
      git: async (argv) => (ran.push([...argv]), { ok: true, text: "" }),
    });
    const call = h.invoke("gitlab_mr_create", { ...mine, title: "Add login" });
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain("First run: git push -u origin feature/login");
    expect(ran).toEqual([]);
    await h.press(approve);
    expect(((await call) as unknown as Outcome).note).toMatch(
      /^pushed feature\/login; created !13/u,
    );
    expect(ran).toEqual([["push", "-u", "origin", "feature/login"]]);
    expect(h.calls(MR_POST)).toHaveLength(1);
  });

  it("stops before the merge request when the push fails", async () => {
    const h = createHarness({
      workspace: checkout(),
      git: async () => ({ ok: false, text: "remote: permission denied" }),
    });
    const call = h.invoke("gitlab_mr_create", { ...mine, title: "Add login" });
    await h.press(await waitFor(h, "approve-"));
    const done = (await call) as unknown as Outcome;
    expect(done.status).toBe("failed");
    expect(done.note).toMatch(/git push failed.*permission denied/u);
    expect(h.calls(MR_POST)).toHaveLength(0);
  });

  it("refuses an empty title, a missing branch, and a push this checkout cannot make", async () => {
    const h = createHarness({ routes: onRemote, workspace: checkout() });
    await expect(h.invoke("gitlab_mr_create", { ...mine, title: "  " })).rejects.toThrow(
      /title is required/u,
    );
    await expect(
      h.invoke("gitlab_mr_create", { ...mine, title: "x", source: "--force" }),
    ).rejects.toThrow(/not a usable branch/u);
    await expect(
      h.invoke("gitlab_mr_create", { ...mine, title: "x", source: "main" }),
    ).rejects.toThrow(/nothing to merge/u);
    const bare = createHarness({
      workspace: checkout(),
      routes: { "GET /projects/other%2Frepo": { body: { default_branch: "main" } } },
    });
    await expect(
      bare.invoke("gitlab_mr_create", { project: "other/repo", title: "x" }),
    ).rejects.toThrow(/cannot be pushed/u);
    const detached = createHarness();
    await expect(detached.invoke("gitlab_mr_create", { ...mine, title: "x" })).rejects.toThrow(
      /No source branch/u,
    );
    expect(h.panels).toHaveLength(0);
  });
});

describe("a card the host did not show", () => {
  const NOTE = `POST ${P}/merge_requests/12/notes`;

  it("fails the call and is gone: the next comment still works and Post cannot send the failed one", async () => {
    const h = start();
    h.refuseNextPanel();
    const failed = await h
      .invoke("gitlab_comment", { ...COMMENT, body: "Never seen" })
      .then(() => "", String);
    const next = h.invoke("gitlab_comment", { ...COMMENT, body: "Seen" });
    await waitFor(h, "approve-");
    expect(h.panel()).not.toContain("Never seen");
    await h.press("approve-w1");
    expect(h.calls(NOTE)).toEqual([]);
    await h.press("approve-w2");
    expect(await next).toMatchObject({ status: "posted", preview: "Seen" });
    expect(h.calls(NOTE)).toHaveLength(1);
    expect(failed).toContain("Nothing was sent: the change is too long to show, split it.");
  });

  it("does not stay when the person wrote it, and the text goes back into the field", async () => {
    const h = start();
    await h.command("!12 acme/web");
    h.refuseNextPanel();
    const typed = await h.type("compose", "Never seen").then(() => "", String);
    await h.press("approve-w1");
    expect(h.calls(NOTE)).toEqual([]);
    expect(h.panelIds()).not.toContain("approve-w1");
    expect(h.nodes().find((node) => node.nodeId === "compose")?.value).toBe("Never seen");
    expect(typed).toContain("Nothing was sent: the change is too long to show, split it.");

    await h.command("pipelines 9001 acme/web");
    h.refuseNextPanel();
    const retry = h.panelIds().find((id) => id.startsWith("retry:")) ?? "";
    await expect(h.press(retry)).rejects.toThrow("Nothing was sent");
    await h.press("refresh");
    expect(h.panelIds().filter((id) => id.startsWith("approve-"))).toEqual([]);
  });
});
