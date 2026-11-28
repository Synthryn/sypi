import { describe, expect, it } from "vitest";
import { Forgejo, ForgejoError, type HttpRequest, type HttpResponse } from "../src/api.ts";
import { parseLenient } from "../src/lenient.ts";
import {
  BASE,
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

const ok = (value: unknown): HttpResponse => ({
  status: 200,
  body: typeof value === "string" ? value : JSON.stringify(value),
  truncated: false,
});

/** A Forgejo that answers one canned response and records what was asked. */
function serve(response: HttpResponse) {
  const seen: HttpRequest[] = [];
  const api = new Forgejo(`${BASE}/api/v1`, async (request) => {
    seen.push(request);
    return response;
  });
  return { api, seen };
}
const at = (request: HttpRequest | undefined) => {
  const url = new URL(request?.url ?? "");
  return `${url.pathname}${url.search}`;
};

describe("reading pull requests", () => {
  it("lists pulls with state chips, author and branches", async () => {
    const { api, seen } = serve(
      ok([
        pullRequest(1),
        pullRequest(2, { merged: true, state: "closed" }),
        pullRequest(3, { draft: true, head: "wip" }),
        pullRequest(4, { state: "closed", base: "dev" }),
      ]),
    );
    const listed = await api.pulls("acme/app", "all", { limit: 4, page: 2 });
    expect(at(seen[0])).toBe("/api/v1/repos/acme/app/pulls?state=all&limit=4&page=2");
    expect(seen[0]?.headers["Accept"]).toBe("application/json");
    expect(listed.items.map((p) => [p.number, p.state, p.author, p.head, p.base])).toEqual([
      [1, "open", "alice", "feature", "main"],
      [2, "merged", "alice", "feature", "main"],
      [3, "draft", "alice", "wip", "main"],
      [4, "closed", "alice", "feature", "dev"],
    ]);
    expect(listed.items[0]).toMatchObject({ title: "Add feature 1", labels: ["enhancement"] });
    expect(listed.truncated).toBe(false);
  });

  it("reads one pull request with size, labels and head commit", async () => {
    const { api, seen } = serve(ok(pullRequest(7, { body: "Body text" })));
    const { pull } = await api.pull("acme/app", 7);
    expect(at(seen[0])).toBe("/api/v1/repos/acme/app/pulls/7");
    expect(pull).toMatchObject({
      number: 7,
      body: "Body text",
      additions: 40,
      deletions: 6,
      changedFiles: 2,
      mergeable: true,
      headSha: SHA,
      comments: 3,
    });
  });

  it("keeps what survives when the host cut the response at 4 KB", async () => {
    const full = JSON.stringify(pullRequest(7));
    const cutAt = full.indexOf('"base"') + 30;
    const { api } = serve({ status: 200, body: full.slice(0, cutAt), truncated: true });
    const { pull, truncated } = await api.pull("acme/app", 7);
    expect(truncated).toBe(true);
    expect(pull).toMatchObject({
      number: 7,
      title: "Add feature 7",
      author: "alice",
      state: "open",
      additions: 40,
      head: "",
      headSha: "",
    });
  });

  it("drops a value that was cut mid-way instead of guessing it", async () => {
    const body = '{"number":7,"title":"Add fea';
    const { api } = serve({ status: 200, body, truncated: true });
    const { pull } = await api.pull("acme/app", 7);
    expect(pull.number).toBe(7);
    expect(pull.title).toBe("");
  });

  it("lists changed files and reads the diff as plain text", async () => {
    const files = serve(ok(changedFiles));
    const listed = await files.api.files("acme/app", 7, { limit: 6, page: 1 });
    expect(at(files.seen[0])).toBe("/api/v1/repos/acme/app/pulls/7/files?limit=6&page=1");
    expect(listed.items).toEqual([
      { path: "src/feature.ts", status: "added", additions: 38, deletions: 0 },
      { path: "README.md", status: "modified", additions: 2, deletions: 6 },
    ]);
    const diff = serve(ok(DIFF));
    expect(await diff.api.diff("acme/app", 7)).toEqual({ diff: DIFF, truncated: false });
    expect(at(diff.seen[0])).toBe("/api/v1/repos/acme/app/pulls/7.diff");
    expect(diff.seen[0]?.headers["Accept"]).toBe("text/plain");
  });

  it("turns commit statuses into checks", async () => {
    const { api, seen } = serve(ok(combinedStatus));
    const checks = await api.checks("acme/app", SHA);
    expect(at(seen[0])).toBe(`/api/v1/repos/acme/app/commits/${SHA}/status`);
    expect(checks.state).toBe("failure");
    expect(checks.checks).toEqual([
      { name: "ci / build (push)", state: "success" },
      { name: "ci / test (push)", state: "failure" },
      { name: "ci / lint (push)", state: "pending" },
    ]);
  });
});

describe("reading issues, runs and repositories", () => {
  it("lists issues only (never pulls) and reads one with its comments", async () => {
    const list = serve(ok([issueObject(9), issueObject(10, "closed")]));
    const issues = await list.api.issues("acme/app", "open", { limit: 2, page: 1 }, "crash");
    expect(at(list.seen[0])).toBe(
      "/api/v1/repos/acme/app/issues?state=open&type=issues&limit=2&page=1&q=crash",
    );
    expect(issues.items.map((i) => [i.number, i.state, i.author, i.labels])).toEqual([
      [9, "open", "bob", ["bug"]],
      [10, "closed", "bob", ["bug"]],
    ]);
    const one = serve(ok(issueObject(9)));
    expect((await one.api.issue("acme/app", 9)).issue).toMatchObject({
      number: 9,
      body: "Steps to reproduce:\n1. Save",
    });
    const comments = serve(ok([commentObject(1, "carol", "Same here")]));
    expect(await comments.api.comments("acme/app", 9, { limit: 2, page: 1 })).toMatchObject({
      items: [{ author: "carol", body: "Same here", createdAt: "2026-01-04T00:00:00Z" }],
    });
    expect(at(comments.seen[0])).toBe("/api/v1/repos/acme/app/issues/9/comments?limit=2&page=1");
  });

  it("lists runs from workflow_runs, filters by status, and reads one run with its jobs", async () => {
    const list = serve(
      ok({ total_count: 2, workflow_runs: [actionRun(9), actionRun(8, "success")] }),
    );
    const runs = await list.api.runs("acme/app", "failure", { limit: 2, page: 1 });
    expect(at(list.seen[0])).toBe(
      "/api/v1/repos/acme/app/actions/runs?status=failure&limit=2&page=1",
    );
    expect(runs.items.map((r) => [r.id, r.number, r.status, r.branch, r.event, r.actor])).toEqual([
      [9, 49, "failure", "main", "push", "alice"],
      [8, 48, "success", "main", "push", "alice"],
    ]);
    expect(runs.items[0]?.sha).toBe(SHA.slice(0, 8));
    const one = serve(ok(actionRun(9)));
    expect((await one.api.run("acme/app", 9)).run).toMatchObject({ id: 9, workflow: "ci.yml" });
    const listed = serve(ok(jobs));
    const found = await listed.api.jobs("acme/app", 9);
    expect(at(listed.seen[0])).toBe("/api/v1/repos/acme/app/actions/runs/9/jobs");
    expect(found.items[1]).toEqual({
      id: 502,
      name: "test",
      status: "failure",
      steps: [
        { name: "checkout", status: "success" },
        { name: "run tests", status: "failure" },
      ],
    });
  });

  it("asks for the tail of a job log, or filtered lines, as plain text", async () => {
    const tail = serve(ok(LOG));
    expect(await tail.api.logs("acme/app", 502, { tail: true })).toEqual({
      text: LOG,
      truncated: false,
    });
    expect(at(tail.seen[0])).toBe("/api/v1/repos/acme/app/actions/jobs/502/logs?format=text");
    expect(tail.seen[0]?.headers).toMatchObject({ Accept: "text/plain", Range: "bytes=-4000" });
    const filtered = serve(ok(LOG));
    await filtered.api.logs("acme/app", 502, { tail: true, step: 2, filter: "FAIL" });
    expect(at(filtered.seen[0])).toBe(
      "/api/v1/repos/acme/app/actions/jobs/502/logs?format=text&step=2&q=FAIL",
    );
    expect(filtered.seen[0]?.headers["Range"]).toBeUndefined();
  });

  it("reads repository facts", async () => {
    const { api, seen } = serve(ok(repository()));
    const { repo } = await api.repository("acme/app");
    expect(at(seen[0])).toBe("/api/v1/repos/acme/app");
    expect(repo).toMatchObject({
      fullName: "acme/app",
      defaultBranch: "main",
      private: true,
      stars: 12,
      openIssues: 5,
      openPulls: 2,
    });
  });
});

describe("failures and writes", () => {
  it("explains HTTP errors, and what to do about missing authentication", async () => {
    const missing = serve({
      status: 404,
      body: '{"message":"The target couldn\'t be found."}',
      truncated: false,
    });
    await expect(missing.api.pull("acme/app", 1)).rejects.toThrow(
      "HTTP 404: The target couldn't be found.: Not found, not visible without a token, or this Forgejo version has no such endpoint.",
    );
    const denied = serve({
      status: 401,
      body: '{"message":"token is required"}',
      truncated: false,
    });
    await expect(denied.api.pulls("acme/app", "open", { limit: 1, page: 1 })).rejects.toThrow(
      /HTTP 401: token is required: .*needs a Forgejo token/u,
    );
  });

  it("says so when the host withheld a credentialed response", async () => {
    const { api } = serve({
      status: 200,
      body: "",
      truncated: false,
      withheld: "credential-bearing response withheld",
    });
    await expect(api.repository("acme/app")).rejects.toThrow(
      /withheld.*credentialed response bodies/u,
    );
  });

  it("rejects bodies that are not JSON", async () => {
    const { api } = serve(ok("<html>login</html>"));
    await expect(api.repository("acme/app")).rejects.toBeInstanceOf(ForgejoError);
  });

  it("posts JSON to the given endpoint and reports where it landed", async () => {
    const { api, seen } = serve({
      status: 201,
      body: JSON.stringify({ html_url: `${BASE}/acme/app/issues/9#issuecomment-5` }),
      truncated: false,
    });
    const url = api.apiUrl("acme/app", "/issues/9/comments");
    expect(url).toBe(`${BASE}/api/v1/repos/acme/app/issues/9/comments`);
    expect(await api.post(url, { body: "Looks good" })).toEqual({
      status: 201,
      url: `${BASE}/acme/app/issues/9#issuecomment-5`,
      number: 0,
    });
    expect(seen[0]).toMatchObject({
      method: "POST",
      url,
      body: '{"body":"Looks good"}',
      headers: { "Content-Type": "application/json" },
    });
    const withheld = serve({
      status: 201,
      body: "",
      truncated: false,
      withheld: "credential-bearing response withheld",
    });
    expect(await withheld.api.post(url, { body: "x" })).toEqual({
      status: 201,
      url: "",
      number: 0,
    });
    const withheldFailure = serve({ status: 403, body: "", truncated: false, withheld: "w" });
    await expect(withheldFailure.api.post(url, {})).rejects.toThrow(/HTTP 403: .*scope/u);
    const refused = serve({ status: 422, body: '{"message":"title is empty"}', truncated: false });
    await expect(refused.api.post(url, {})).rejects.toThrow("HTTP 422: title is empty");
  });
});

const failure = (promise: Promise<unknown>) =>
  promise.catch((error: unknown) => (error instanceof ForgejoError ? error.effects : "other"));

describe("what a failure says about effects", () => {
  it("is none for a read and for a write the server refused, unknown only for a server error on a write", async () => {
    const url = new Forgejo(`${BASE}/api/v1`, async () => ok("")).apiUrl(
      "acme/app",
      "/issues/9/comments",
    );
    const missing = serve({ status: 404, body: "", truncated: false });
    expect(await failure(missing.api.pull("acme/app", 1))).toBe("none");
    const refused = serve({ status: 422, body: "{}", truncated: false });
    expect(await failure(refused.api.post(url, {}))).toBe("none");
    const broken = serve({ status: 502, body: "", truncated: false });
    expect(await failure(broken.api.post(url, {}))).toBe("unknown");
  });
});

describe("reading cut-off JSON", () => {
  it("returns complete documents untouched", () => {
    expect(parseLenient('{"a":[1,2]}')).toEqual({ value: { a: [1, 2] }, complete: true });
  });
  it("keeps finished items of a cut array and drops the half-read one", () => {
    expect(parseLenient('[{"n":1,"t":"a"},{"n":2,"t":"b"},{"n":3,"t":"c')).toEqual({
      value: [{ n: 1, t: "a" }, { n: 2, t: "b" }, { n: 3 }],
      complete: false,
    });
  });
  it("never invents a partial number", () => {
    expect(parseLenient('{"a":1,"b":12')).toEqual({ value: { a: 1 }, complete: false });
  });
  it("handles an escaped quote and a cut right after a key", () => {
    expect(parseLenient('{"a":"x\\"y","b":')).toEqual({ value: { a: 'x"y' }, complete: false });
  });
});
