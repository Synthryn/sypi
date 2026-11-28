import { afterEach, describe, expect, it, vi } from "vitest";
import { SHA, issueObject, pullRequest } from "./fixtures.ts";
import { createHarness, settingsFor, type Harness } from "./harness.ts";
import { API, CHECKOUT, forgeRoutes } from "./routes.ts";
import { json } from "./server.ts";

let current: Harness | undefined;
afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});
const start = async (settings?: (origin: string) => Record<string, unknown> | null) => {
  current = await createHarness({
    routes: forgeRoutes(),
    git: CHECKOUT,
    ...(settings ? { settings } : {}),
  });
  return current;
};
const waitingFor = (h: Harness, nodeId: string) =>
  vi.waitFor(() => expect(h.buttons()).toContain(nodeId), { timeout: 5000 });
interface Outcome {
  status: string;
  action: string;
  target: string;
  preview: string;
  note: string;
}

describe("comments and pull requests", () => {
  it("shows a preview, sends nothing, and posts exactly that comment only after Post", async () => {
    const h = await start();
    const call = h.invoke("forgejo.issue.comment", {
      repository: "acme/app",
      number: 9,
      body: "Fixed in #12",
    });
    await waitingFor(h, "approve-w1");
    expect(h.texts()).toContain("Approve: Comment on issue #9");
    expect(h.texts()).toContain("acme/app#9");
    expect(h.texts()).toContain("Fixed in #12");
    expect(h.posts()).toEqual([]);
    await h.press("approve-w1");
    const out = (await call) as unknown as Outcome;
    expect(out).toMatchObject({ status: "posted", target: "acme/app#9" });
    expect(out.note).toBe("HTTP 201 http://forge.test/acme/app/issues/9#c5");
    expect(h.posts().map((entry) => [entry.path, entry.body])).toEqual([
      [`${API}/issues/9/comments`, '{"body":"Fixed in #12"}'],
    ]);
    expect(h.texts()).toContain("Done: Comment on issue #9");
    expect(h.buttons()).not.toContain("approve-w1");
  });

  it("sends nothing and tells the model when the user discards", async () => {
    const h = await start();
    const call = h.invoke("forgejo.issue.comment", {
      repository: "acme/app",
      number: 9,
      body: "No",
    });
    await waitingFor(h, "discard-w1");
    await h.press("discard-w1");
    expect(await call).toMatchObject({ status: "discarded" });
    expect(h.posts()).toEqual([]);
  });

  it("expires three seconds before the call's budget runs out, without sending", async () => {
    const h = await start();
    const out = await h.invoke(
      "forgejo.issue.comment",
      { repository: "acme/app", number: 9, body: "Late" },
      3040,
    );
    expect(out).toMatchObject({ status: "expired" });
    expect(h.posts()).toEqual([]);
    expect(h.texts()).toContain("Expired: Comment on issue #9. Nothing was sent.");
    expect(h.buttons()).not.toContain("approve-w1");
  });

  it("comments on the pull request of the current branch", async () => {
    const h = await start();
    const call = h.invoke("forgejo.pr.comment", { body: "Rebased" });
    await waitingFor(h, "approve-w1");
    expect(h.texts()).toContain("Approve: Comment on pull request #7");
    await h.press("approve-w1");
    await call;
    expect(h.posts().map((entry) => entry.path)).toEqual([`${API}/issues/7/comments`]);
  });

  it("creates a pull request from the checked-out branch against the default branch", async () => {
    const h = await start();
    h.server.routes[`POST ${API}/pulls`] = json(
      { number: 13, html_url: "http://forge.test/acme/app/pulls/13" },
      201,
    );
    h.server.routes[`GET ${API}/pulls/13`] = json(pullRequest(13, { head: "feature/x" }));
    const call = h.invoke("forgejo.pr.create", { title: "Add the thing", body: "Details" });
    await waitingFor(h, "approve-w1");
    expect(h.texts()).toContain("acme/app: feature/x → main");
    await h.press("approve-w1");
    expect(await call).toMatchObject({ status: "posted" });
    expect(JSON.parse(h.posts()[0]?.body ?? "")).toEqual({
      title: "Add the thing",
      head: "feature/x",
      base: "main",
      body: "Details",
    });
    // The panel moved to the new pull request.
    expect(h.texts()).toContain("#13 Add feature 13");
  });

  it("refuses a write no POST destination covers, before any card is shown", async () => {
    const h = await start((origin) => settingsFor(origin, { writes: [] }));
    await expect(
      h.invoke("forgejo.issue.comment", { repository: "acme/app", number: 9, body: "x" }),
    ).rejects.toThrow(/No POST destination covers .*issues\/9\/comments/u);
    expect(h.published).toEqual([]);
  });

  it("reports a refused post to the model and does not offer it again", async () => {
    const h = await start();
    h.server.routes[`POST ${API}/issues/9/comments`] = json({ message: "issue is locked" }, 403);
    const call = h.invoke("forgejo.issue.comment", {
      repository: "acme/app",
      number: 9,
      body: "x",
    });
    await waitingFor(h, "approve-w1");
    await h.press("approve-w1");
    const out = (await call) as unknown as Outcome;
    expect(out.status).toBe("failed");
    expect(out.note).toContain("HTTP 403: issue is locked");
    expect(h.buttons()).not.toContain("approve-w1");
  });
});

describe("issues", () => {
  it("resolves label names to the ids Forgejo takes and opens the new issue", async () => {
    const h = await start();
    h.server.routes[`GET ${API}/issues/12`] = json(issueObject(12));
    const call = h.invoke("forgejo.issue.create", {
      title: "Crash on save",
      body: "Steps",
      labels: ["bug"],
    });
    await waitingFor(h, "approve-w1");
    expect(h.texts()).toContain("Create issue");
    expect(h.texts()).toContain("Crash on save\n\nSteps\n\nLabels: bug");
    await h.press("approve-w1");
    expect(await call).toMatchObject({ status: "posted" });
    expect(JSON.parse(h.posts()[0]?.body ?? "")).toEqual({
      title: "Crash on save",
      body: "Steps",
      labels: [4],
    });
    expect(h.texts()).toContain("#12 Crash when saving (12)");
  });

  it("names the labels that exist when one does not", async () => {
    const h = await start();
    await expect(
      h.invoke("forgejo.issue.create", { title: "x", labels: ["nope"] }),
    ).rejects.toThrow("Unknown label nope; the repository has bug, docs.");
  });
});

describe("merging", () => {
  /** Starts the merge tool call and waits until its approval card is up; the call settles on Post. */
  const merge = async (h: Harness, args: object = { number: 7 }) => {
    const call = h.invoke("forgejo.pr.merge", args);
    await waitingFor(h, "approve-w1");
    return { call };
  };

  it("previews method and checks, then merges the head commit that was shown, once", async () => {
    const h = await start();
    h.server.routes[`GET ${API}/pulls/7`] = json(pullRequest(7, { head: "feature/x" }));
    const call = h.invoke("forgejo.pr.merge", { number: 7 });
    await waitingFor(h, "approve-w1");
    expect(h.texts()).toContain("Approve: Merge pull request #7");
    expect(h.texts()).toContain("Add feature 7\nMethod: merge\nChecks: failure");
    expect(h.posts()).toEqual([]);
    await h.press("approve-w1");
    expect(await call).toMatchObject({ status: "posted", target: "acme/app#7: feature/x → main" });
    expect(h.posts().map((entry) => [entry.path, JSON.parse(entry.body)])).toEqual([
      [
        `${API}/pulls/7/merge`,
        { Do: "merge", delete_branch_after_merge: false, head_commit_id: SHA },
      ],
    ]);
  });

  it("uses the merge method and branch deletion the settings and the call choose", async () => {
    const h = await start();
    h.configure({ mergeMethod: "squash", deleteBranch: true });
    const { call: first } = await merge(h);
    await h.press("approve-w1");
    await first;
    expect(JSON.parse(h.posts()[0]?.body ?? "")).toMatchObject({
      Do: "squash",
      delete_branch_after_merge: true,
    });
    const second = h.invoke("forgejo.pr.merge", {
      number: 7,
      method: "rebase",
      deleteBranch: false,
      title: "T",
      message: "M",
    });
    await waitingFor(h, "approve-w2");
    expect(h.texts()).toContain("Method: rebase");
    await h.press("approve-w2");
    await second;
    expect(JSON.parse(h.posts()[1]?.body ?? "")).toMatchObject({
      Do: "rebase",
      delete_branch_after_merge: false,
      MergeTitleField: "T",
      MergeMessageField: "M",
    });
  });

  it("refuses a pull request that is closed or has conflicts, showing no card", async () => {
    const h = await start();
    h.server.routes[`GET ${API}/pulls/7`] = json(pullRequest(7, { state: "closed" }));
    await expect(h.invoke("forgejo.pr.merge", { number: 7 })).rejects.toThrow("#7 is closed");
    h.server.routes[`GET ${API}/pulls/7`] = json({ ...pullRequest(7), mergeable: false });
    await expect(h.invoke("forgejo.pr.merge", { number: 7 })).rejects.toThrow(
      "#7 has conflicts with main",
    );
    expect(h.buttons().filter((id) => id.startsWith("approve"))).toEqual([]);
  });

  it("tells the model when Forgejo refuses the merge", async () => {
    const h = await start();
    h.server.routes[`POST ${API}/pulls/7/merge`] = json({ message: "Please try again later" }, 405);
    await merge(h);
    await h.press("approve-w1");
    expect(h.texts()).toContain(
      "Not confirmed: Merge pull request #7 (Not confirmed: HTTP 405: Please try again later",
    );
  });
});

describe("re-running", () => {
  it("previews the run, posts the re-run through the covering directory destination and shows the run", async () => {
    const h = await start();
    const call = h.invoke("forgejo.run.rerun", { runId: 9 });
    await waitingFor(h, "approve-w1");
    expect(h.texts()).toContain("Approve: Re-run Actions run 9");
    expect(h.texts()).toContain("Fix the thing\nWas: failure on main");
    await h.press("approve-w1");
    expect(await call).toMatchObject({ status: "posted" });
    expect(h.posts().map((entry) => entry.path)).toEqual([`${API}/actions/runs/9/rerun`]);
    expect(h.texts()).toContain("Run #49 Fix the thing");
  });

  it("is refused when only exact destinations exist and none covers the re-run", async () => {
    const h = await start((origin) => {
      const base = settingsFor(origin);
      return { ...base, writes: base.writes.filter((entry) => !("urlPrefix" in entry)) };
    });
    await expect(h.invoke("forgejo.run.rerun", { runId: 9 })).rejects.toThrow(
      /No POST destination covers .*actions\/runs\/9\/rerun/u,
    );
  });
});
