import { setImmediate as tick } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DIFF,
  LOG,
  SHA,
  actionRun,
  changedFiles,
  combinedStatus,
  commentObject,
  issueObject,
  jobs,
  pullRequest,
  repository,
} from "./fixtures.ts";
import { READ, SETTINGS, commentUrl, createHarness, type HarnessOptions } from "./harness.ts";

const json = (value: unknown, status = 200) => ({ status, body: JSON.stringify(value) });
const API = "/api/v1/repos/acme/app";
const routes = {
  [`GET ${API}`]: json(repository()),
  [`GET ${API}/pulls?state=open&limit=5&page=1`]: json([
    pullRequest(7),
    pullRequest(8, { draft: true }),
  ]),
  [`GET ${API}/pulls/7`]: json(pullRequest(7, { head: "feature/x" })),
  [`GET ${API}/pulls/7/files?limit=6&page=1`]: json(changedFiles),
  [`GET ${API}/commits/${SHA}/status`]: json(combinedStatus),
  [`GET ${API}/pulls/7.diff`]: { status: 200, body: DIFF },
  [`GET ${API}/issues?state=open&type=issues&limit=5&page=1`]: json([issueObject(9)]),
  [`GET ${API}/issues/9`]: json(issueObject(9)),
  [`GET ${API}/issues/9/comments?limit=5&page=1`]: json([commentObject(1, "carol", "Same here")]),
  [`GET ${API}/actions/runs?limit=8&page=1`]: json({
    total_count: 1,
    workflow_runs: [actionRun(9)],
  }),
  [`GET ${API}/actions/runs/9`]: json(actionRun(9)),
  [`GET ${API}/actions/runs/9/jobs`]: json(jobs),
  [`GET ${API}/actions/jobs/502/logs?format=text`]: { status: 206, body: LOG },
  [`POST ${API}/issues/9/comments`]: json(
    { html_url: "https://git.example.org/acme/app/issues/9#issuecomment-5" },
    201,
  ),
  [`POST ${API}/pulls`]: json({ html_url: "https://git.example.org/acme/app/pulls/12" }, 201),
};
const ORIGIN =
  '[remote "origin"]\n\turl = git@git.example.org:acme/app.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n';

const open: { cleanup(): void }[] = [];
const harness = (options: Partial<HarnessOptions> = {}) => {
  const made = createHarness({ routes, git: { config: ORIGIN }, ...options });
  open.push(made);
  return made;
};
afterEach(() => {
  vi.useRealTimers();
});

/** The write call has published its Post / Discard card (real I/O settles between polls). */
async function cardShown(h: { panelIds(): string[] }): Promise<void> {
  for (let poll = 0; poll < 200; poll++) {
    if (h.panelIds().includes("approve-w1")) return;
    await tick();
  }
  throw new Error("the approval card never appeared");
}
afterEach(() => {
  for (const made of open.splice(0)) made.cleanup();
});

describe("read tools", () => {
  it("shows a pull request with files and checks, using only the read destination", async () => {
    const h = harness();
    const out = (await h.invoke("forgejo.pr.view", { number: 7 })) as Record<string, unknown>;
    expect(out).toMatchObject({
      repository: "acme/app",
      pull: {
        number: 7,
        state: "open",
        author: "alice",
        head: "feature/x",
        base: "main",
        headSha: SHA,
      },
      checksState: "failure",
      truncated: false,
      notes: [],
    });
    expect(out["files"]).toHaveLength(2);
    expect(out["checks"]).toHaveLength(3);
    expect(h.sent.map((s) => [s.method, s.destination])).toEqual([
      ["GET", READ.destinationId],
      ["GET", READ.destinationId],
      ["GET", READ.destinationId],
    ]);
    expect(h.sent.length).toBeGreaterThan(0);
    expect(h.sent.every((s) => s.body === "")).toBe(true);
  });

  it("draws the pull request card in the panel with chip, branches, checks and files", async () => {
    const h = harness();
    await h.invoke("forgejo.pr.view", { number: 7 });
    expect(h.panel()).toContain("#7  Add feature 7");
    expect(h.panel()).toContain("● Open  ·  alice  ·  feature/x → main");
    expect(h.panel()).toContain(
      "Checks  ✗ failure\n✓ ci / build (push)\n✗ ci / test (push)\n… ci / lint (push)",
    );
    expect(h.panel()).toContain("Files changed (2)");
    expect(h.panel()).toContain("A  src/feature.ts  +38 −0");
    expect(h.panel()).toContain("M  README.md  +2 −6");
  });

  it("reads the repository from the workspace origin and refuses another host's", async () => {
    const other = harness({
      git: { config: '[remote "origin"]\n\turl = https://github.com/acme/app.git\n' },
    });
    await expect(other.invoke("forgejo.pr.list", {})).rejects.toThrow(/No repository/u);
    expect(other.sent).toEqual([]);
    const h = harness();
    const listed = (await h.invoke("forgejo.pr.list", {})) as {
      pulls: { number: number; state: string }[];
    };
    expect(listed.pulls.map((p) => [p.number, p.state])).toEqual([
      [7, "open"],
      [8, "draft"],
    ]);
  });

  it("reports the diff, issues with comments, runs with jobs, logs and repository facts", async () => {
    const h = harness();
    expect(await h.invoke("forgejo.pr.diff", { number: 7 })).toEqual({
      repository: "acme/app",
      number: 7,
      diff: DIFF,
      truncated: false,
    });
    expect(await h.invoke("forgejo.issue.view", { number: 9 })).toMatchObject({
      issue: { number: 9, state: "open", author: "bob" },
      comments: [{ author: "carol", body: "Same here" }],
    });
    expect(await h.invoke("forgejo.issue.list", {})).toMatchObject({
      issues: [{ number: 9, title: "Crash when saving (9)" }],
    });
    expect(await h.invoke("forgejo.run.list", {})).toMatchObject({
      runs: [{ id: 9, status: "failure", branch: "main" }],
    });
    expect(await h.invoke("forgejo.run.view", { runId: 9 })).toMatchObject({
      run: { id: 9 },
      jobs: [
        { name: "build" },
        { name: "test", steps: [{ name: "checkout" }, { name: "run tests", status: "failure" }] },
      ],
    });
    expect(await h.invoke("forgejo.run.logs", { jobId: 502 })).toMatchObject({
      jobId: 502,
      text: LOG,
    });
    expect(await h.invoke("forgejo.repo.view", {})).toMatchObject({
      repo: { fullName: "acme/app", defaultBranch: "main" },
    });
  });

  it("says what is missing when the response was cut off by the host cap", async () => {
    const full = JSON.stringify(pullRequest(7));
    const h = harness({
      routes: {
        ...routes,
        [`GET ${API}/pulls/7`]: {
          status: 200,
          body: full.slice(0, full.indexOf('"base"') + 30),
          truncated: true,
        },
      },
    });
    const out = (await h.invoke("forgejo.pr.view", { number: 7 })) as {
      notes: string[];
      truncated: boolean;
    };
    expect(out.truncated).toBe(true);
    expect(out.notes.join("\n")).toContain("cut the response at its size cap");
    expect(out.notes.join("\n")).toContain("head commit was not in the response");
    expect(h.sent.map((s) => s.path)).not.toContain(`${API}/commits/${SHA}/status`);
  });

  it("tells the user to configure the package instead of guessing a host", async () => {
    const h = harness({ settings: null });
    await expect(h.invoke("forgejo.pr.list", {})).rejects.toThrow(/Forgejo is not configured/u);
    expect(h.sent).toEqual([]);
  });

  it("surfaces Forgejo's own error text", async () => {
    const h = harness({
      routes: { [`GET ${API}/pulls/7`]: json({ message: "no such pull" }, 404) },
    });
    await expect(h.invoke("forgejo.pr.view", { number: 7 })).rejects.toThrow(
      "HTTP 404: no such pull",
    );
  });
});

/** The write tool call stays pending until the user presses a button on the card. */
const ready = (h: { panelIds(): string[] }) =>
  vi.waitFor(() => expect(h.panelIds()).toContain("approve-w1"));

describe("approval-gated writes", () => {
  it("waits with a preview, sends nothing, and posts exactly that comment only after Post", async () => {
    const h = harness();
    const call = h.invoke("forgejo.issue.comment", { number: 9, body: "Fixed in #12" });
    await ready(h);
    expect(h.sent).toEqual([]);
    expect(h.panel()).toContain("Approve: Comment on issue #9");
    expect(h.panel()).toContain("acme/app#9");
    expect(h.panel()).toContain("Fixed in #12");
    expect(h.panels.at(-1)?.required).toContain("button");

    await h.press("approve-w1");
    expect(await call).toMatchObject({
      status: "posted",
      target: "acme/app#9",
      preview: "Fixed in #12",
      note: "HTTP 201 https://git.example.org/acme/app/issues/9#issuecomment-5",
    });
    expect(h.sent).toEqual([
      expect.objectContaining({
        method: "POST",
        destination: "post-comment-9",
        path: `${API}/issues/9/comments`,
        body: '{"body":"Fixed in #12"}',
      }),
    ]);
    expect(h.panel()).toContain("Done: Comment on issue #9 (HTTP 201");
    expect(h.panelIds()).not.toContain("approve-w1");
    await expect(h.press("approve-w1")).rejects.toThrow("Unsupported Forgejo action");
    expect(h.sent).toHaveLength(1);
  });

  it("sends nothing and tells the model when the user discards", async () => {
    const h = harness();
    const call = h.invoke("forgejo.pr.comment", { number: 9, body: "Not now" });
    await ready(h);
    await h.press("discard-w1");
    expect(await call).toMatchObject({ status: "discarded" });
    expect(h.sent).toEqual([]);
    expect(h.panel()).toContain("Discarded: Comment on pull request #9");
  });

  it("expires without sending when the user never answers, and the card goes away", async () => {
    const h = harness();
    const call = h.invoke("forgejo.pr.comment", { number: 9, body: "Too late" }, 3050);
    expect(await call).toMatchObject({ status: "expired" });
    expect(h.sent).toEqual([]);
    expect(h.panel()).toContain("Expired: Comment on pull request #9");
    expect(h.panelIds()).not.toContain("approve-w1");
    await expect(h.press("approve-w1")).rejects.toThrow("Unsupported Forgejo action");
  });

  it("keeps the card for as long as the host's budget allows and posts a late Post", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const h = harness();
    const call = h.invoke("forgejo.issue.comment", { number: 9, body: "Late" }, 600_000);
    await cardShown(h);
    // Far past the 30 s the host used to allow.
    await vi.advanceTimersByTimeAsync(300_000);
    expect(h.panelIds()).toContain("approve-w1");
    await h.press("approve-w1");
    expect(await call).toMatchObject({ status: "posted" });
    expect(h.sent).toHaveLength(1);
  });

  it("expires three seconds before a long budget runs out, not earlier", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const h = harness();
    const call = h.invoke("forgejo.pr.comment", { number: 9, body: "Never" }, 600_000);
    await cardShown(h);
    await vi.advanceTimersByTimeAsync(596_999);
    expect(h.panelIds()).toContain("approve-w1");
    await vi.advanceTimersByTimeAsync(1);
    expect(await call).toMatchObject({ status: "expired" });
    expect(h.sent).toEqual([]);
  });

  it("refuses a write the user has not provisioned a destination for, before showing any card", async () => {
    const h = harness();
    await expect(h.invoke("forgejo.pr.comment", { number: 10, body: "x" })).rejects.toThrow(
      `No POST destination is configured for ${commentUrl(10)}`,
    );
    expect(h.panels).toEqual([]);
    expect(h.sent).toEqual([]);
  });

  it("creates a pull request from the current branch against the default branch", async () => {
    const h = harness({ git: { config: ORIGIN, head: "ref: refs/heads/feature/login\n" } });
    const call = h.invoke("forgejo.pr.create", { title: "Add login", body: "Details" });
    await ready(h);
    expect(h.panel()).toContain("acme/app: feature/login → main");
    expect(h.panel()).toContain("Add login\n\nDetails");
    expect(h.sent.map((s) => s.method)).toEqual(["GET"]);
    await h.press("approve-w1");
    expect(await call).toMatchObject({
      status: "posted",
      target: "acme/app: feature/login → main",
      preview: "Add login\n\nDetails",
    });
    expect(h.sent[1]).toMatchObject({
      method: "POST",
      destination: "post-pr",
      path: `${API}/pulls`,
    });
    expect(JSON.parse(h.sent[1]?.body ?? "")).toEqual({
      title: "Add login",
      head: "feature/login",
      base: "main",
      body: "Details",
    });
    expect(h.panel()).toContain("https://git.example.org/acme/app/pulls/12");
  });

  it("reports a failed post to the model and does not offer it again", async () => {
    const h = harness({
      routes: { ...routes, [`POST ${API}/issues/9/comments`]: json({ message: "locked" }, 403) },
    });
    const call = h.invoke("forgejo.issue.comment", { number: 9, body: "hi" });
    await ready(h);
    await h.press("approve-w1");
    expect(await call).toMatchObject({ status: "failed" });
    expect(await call).toMatchObject({ note: expect.stringContaining("HTTP 403: locked") });
    expect(h.panel()).toContain("Not confirmed: Comment on issue #9");
    expect(h.panelIds()).not.toContain("approve-w1");
  });

  it("needs a head branch when the workspace is not on one", async () => {
    const h = harness({ git: { config: ORIGIN, head: "0123456789abcdef\n" } });
    await expect(h.invoke("forgejo.pr.create", { title: "x" })).rejects.toThrow(/No head branch/u);
  });
});

describe("slash commands", () => {
  it("/pr lists open pull requests and /pr 7 draws the card", async () => {
    const h = harness();
    expect(await h.command("pr")).toEqual({ status: "acme/app" });
    expect(h.panel()).toContain("Pull requests (2)");
    expect(h.panel()).toContain("◌ Draft  ·  alice  ·  feature → main");
    await h.command("pr", "#7");
    expect(h.panel()).toContain("#7  Add feature 7");
    expect(h.panel()).toContain("Files changed (2)");
    expect(h.panel()).not.toContain("Pull requests (2)");
  });

  it("/runs lists runs and /runs 9 shows jobs and steps with status icons", async () => {
    const h = harness();
    await h.command("runs");
    expect(h.panel()).toContain("Actions runs (1)");
    expect(h.panel()).toContain("✗ failure  ·  main  ·  push");
    await h.command("runs", "9");
    expect(h.panel()).toContain("✓ build  (job 501)");
    expect(h.panel()).toContain("✗ run tests");
  });

  it("names the repository when given and shows a failure in the panel", async () => {
    const h = harness();
    await h.command("pr", "acme/other 3");
    expect(h.panel()).toContain("HTTP 404");
    expect(h.sent[0]?.path).toBe("/api/v1/repos/acme/other/pulls/3");
  });

  it("keeps settings strict: unknown fields are refused", async () => {
    const h = harness({ settings: { ...SETTINGS, token: "secret" } });
    await expect(h.invoke("forgejo.pr.list", {})).rejects.toThrow(/unknown field/u);
    expect(h.sent).toEqual([]);
  });
});
