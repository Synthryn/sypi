import { describe, expect, it } from "vitest";
import { TOKEN_SETTINGS, type Harness } from "./harness.ts";
import { BRANCH, ORIGIN, routes } from "./routes.ts";
import { harness } from "./use.ts";

type Out = Record<string, unknown> & {
  summary: string;
  rows: string[][];
  columns: string[];
  meta: { key: string; value: string }[];
  notes: string[];
  text: string;
};
const call = async (h: Harness, tool: string, input: unknown) =>
  (await h.invoke(tool, input)) as Out;
const meta = (out: Out, key: string) => out.meta.find((entry) => entry.key === key)?.value;

describe("read tools through the GitHub CLI", () => {
  it("lists pull requests as a table, asking the CLI for the configured host", async () => {
    const h = harness();
    const out = await call(h, "github.pr.list", {});
    expect(out).toMatchObject({ type: "table", repository: "acme/app", truncated: false });
    expect(out.columns).toEqual(["#", "title", "state", "author", "branch", "updated"]);
    expect(out.rows).toEqual([
      ["7", "Add the cache layer 7", "open", "bob", "feature/cache → main", "2026-02-03"],
      ["8", "Rework the cache", "draft", "carol", "feature/cache → main", "2026-02-03"],
      ["5", "Fix login redirect", "merged", "bob", "feature/cache → main", "2026-02-03"],
    ]);
    expect(h.ghCalls().find((entry) => entry.endpoint)).toMatchObject({
      host: "github.com",
      method: "GET",
      endpoint: "repos/acme/app/pulls?state=open&per_page=10&page=1",
    });
    expect(h.effects).toEqual([]);
  });

  it("the host, the default repository and the page size are settings", async () => {
    const h = harness({
      git: undefined,
      settings: { host: "ghe.example.com", repository: "acme/app", pageSize: 5 },
    });
    await call(h, "github.pr.list", {});
    expect(h.ghCalls().find((entry) => entry.endpoint)).toMatchObject({
      host: "ghe.example.com",
      endpoint: "repos/acme/app/pulls?state=open&per_page=5&page=1",
    });
  });

  it("takes the host of an Enterprise API root", async () => {
    const h = harness({
      settings: { baseUrl: "https://ghe.example.com/api/v3", repository: "acme/app" },
    });
    await call(h, "github.pr.list", {});
    expect(h.ghCalls().find((entry) => entry.endpoint)?.host).toBe("ghe.example.com");
  });

  it("shows a pull request with files, check results, review comments and a panel card", async () => {
    const h = harness();
    const out = await call(h, "github.pr.view", { number: 7 });
    expect(out).toMatchObject({ type: "pull", path: "#7", summary: "#7 Add the cache layer 7" });
    expect(meta(out, "branches")).toBe("feature/cache → main");
    expect(meta(out, "changes")).toBe("+40 −8 in 3 files");
    expect(meta(out, "checks")).toBe("failure: 2 passing, 1 failing, 1 pending");
    expect(out.rows.map((row) => row[0])).toEqual(["src/cache.ts", "src/store.ts", "README.md"]);
    expect(out.text).toContain("Adds a cache");
    const panel = h.panel();
    expect(panel).toContain("#7  Add the cache layer 7");
    expect(panel).toContain("✗ lint");
    expect(panel).toContain("… deploy preview");
    expect(panel).toContain("✓ ci/legacy");
    expect(panel).toContain("alice  src/cache.ts:12\nThis misses the TTL.");
    expect(panel).toContain("Files changed (3)");
  });

  it("the number of review comments in the card is a setting", async () => {
    const none = harness({ settings: { panelComments: 0 } });
    await call(none, "github.pr.view", { number: 7 });
    expect(none.panel()).not.toContain("Review comments");
    expect(none.ghCalls().map((entry) => entry.endpoint)).not.toContain(
      "repos/acme/app/pulls/7/comments?per_page=5&page=1",
    );
    const two = harness({ settings: { panelComments: 2 } });
    await call(two, "github.pr.view", { number: 7 });
    expect(two.panel()).toContain("This misses the TTL.");
    expect(two.panel()).not.toContain("Good catch");
  });

  it("without a number takes the open pull request of the workspace's branch", async () => {
    const h = harness({ git: BRANCH });
    const out = await call(h, "github.pr.view", {});
    expect(out["path"]).toBe("#7");
    expect(h.ghCalls().map((entry) => entry.endpoint)).toContain(
      "repos/acme/app/pulls?state=open&per_page=1&page=1&head=acme%3Afeature%2Fcache",
    );
  });

  it("says so when the branch has no open pull request", async () => {
    const h = harness({
      git: { config: ORIGIN, head: "ref: refs/heads/other\n" },
      routes: {
        ...routes,
        "GET /repos/acme/app/pulls?state=open&per_page=1&page=1&head=acme%3Aother": {
          status: 200,
          body: "[]",
        },
      },
    });
    await expect(h.invoke("github.pr.checks", {})).rejects.toThrow(
      "No open pull request for branch other in acme/app",
    );
  });

  it("lists check runs and commit statuses together", async () => {
    const h = harness();
    const out = await call(h, "github.pr.checks", { number: 7 });
    expect(out.summary).toBe("#7: failure: 2 passing, 1 failing, 1 pending");
    expect(out.rows).toEqual([
      ["build", "success"],
      ["lint", "failure"],
      ["deploy preview", "pending"],
      ["ci/legacy", "success"],
    ]);
  });

  it("returns the diff as text the card draws as a diff", async () => {
    const h = harness();
    const out = await call(h, "github.pr.diff", { number: 7 });
    expect(out["type"]).toBe("diff");
    expect(out.text).toContain("+export class Cache {");
  });

  it("lists review comments with their id and place", async () => {
    const h = harness();
    const out = await call(h, "github.pr.comments", { number: 7 });
    expect(out.rows[0]).toEqual([
      "31",
      "alice",
      "src/cache.ts:12",
      "This misses the TTL.",
      "2026-02-05",
    ]);
  });

  it("drops pull requests from the issue list and searches when given a query", async () => {
    const h = harness();
    const listed = await call(h, "github.issue.list", {});
    expect(listed.rows.map((row) => row[0])).toEqual(["9"]);
    const found = await call(h, "github.issue.list", { query: "redirect" });
    expect(found.rows.map((row) => row[0])).toEqual(["9"]);
  });

  it("shows an issue with its comments", async () => {
    const h = harness();
    const out = await call(h, "github.issue.view", { number: 9 });
    expect(out).toMatchObject({ type: "issue", path: "#9" });
    expect(out.rows).toEqual([["carol", "2026-02-04", "Same here on Safari."]]);
    expect(out.text).toBe("Steps: log in twice.");
  });

  it("says when an issue's comments could not be loaded instead of showing none", async () => {
    const h = harness({
      routes: {
        ...routes,
        "GET /repos/acme/app/issues/9/comments?per_page=10&page=1": {
          status: 500,
          body: '{"message":"Server Error"}',
        },
      },
    });
    const out = await call(h, "github.issue.view", { number: 9 });
    expect(out.rows).toEqual([]);
    expect(out.notes).toEqual([expect.stringContaining("Comments could not be loaded")]);
    expect(out.text).toBe("Steps: log in twice.");
  });

  it("reads workflow runs and one run with how far each job got", async () => {
    const h = harness();
    const list = await call(h, "github.run.list", {});
    expect(list.rows.map((row) => [row[0], row[3]])).toEqual([
      ["9", "failure"],
      ["8", "success"],
      ["7", "in_progress"],
    ]);
    const view = await call(h, "github.run.view", { runId: 9 });
    expect(view.rows).toEqual([
      ["501", "build", "success", "2/2 ok"],
      ["502", "test", "failure", "1/2 ok; ✗ Run tests"],
    ]);
    expect(h.panel()).toContain("✗ Run tests");
  });

  it("returns a job log as command output, filtered and from the end", async () => {
    const h = harness();
    const all = await call(h, "github.run.logs", { jobId: 502 });
    expect(all).toMatchObject({ exitCode: 0, jobId: 502, truncated: false, stderr: "" });
    expect(all["stdout"]).toContain("npm test");
    const filtered = await call(h, "github.run.logs", { jobId: 502, filter: "FAIL" });
    expect(filtered["stdout"]).toBe("2026-02-03T10:00:09.3Z FAIL src/cache.test.ts");
  });

  it("searches code within the repository", async () => {
    const h = harness();
    const out = await call(h, "github.search.code", { query: "Cache" });
    expect(out.summary).toBe("2 code matches for Cache");
    expect(out.rows[0]).toEqual(["acme/app", "src/cache.ts", "export class Cache { get(key) {}"]);
  });

  it("lists releases and shows one with its assets", async () => {
    const h = harness();
    const list = await call(h, "github.release.list", {});
    expect(list.rows.map((row) => [row[0], row[3]])).toEqual([
      ["v1.1.0-rc1", "pre-release"],
      ["v1.0.0", "release"],
    ]);
    const latest = await call(h, "github.release.view", {});
    expect(latest).toMatchObject({ type: "release", path: "v1.0.0" });
    expect(latest.rows).toEqual([["app-linux.tgz", "4096", "31"]]);
    expect((await call(h, "github.release.view", { tag: "v1.0.0" }))["path"]).toBe("v1.0.0");
  });

  it("shows the repository", async () => {
    const out = await call(harness(), "github.repo.view", {});
    expect(out.summary).toBe("The Acme application");
    expect(meta(out, "default branch")).toBe("main");
    expect(meta(out, "visibility")).toBe("private");
  });

  it("reports a refused request with the status, GitHub's words and a hint", async () => {
    const h = harness({
      routes: {
        "GET /repos/acme/app/pulls/7": {
          status: 404,
          body: '{"message":"Not Found","documentation_url":"https://docs.github.com"}',
        },
      },
    });
    await expect(h.invoke("github.pr.view", { number: 7 })).rejects.toThrow(
      "HTTP 404: Not Found: Not found, or not visible with this login.",
    );
  });

  it("names the missing program when the CLI is not installed", async () => {
    const h = harness({ settings: { auth: "gh", ghCommand: "/nonexistent/gh" } });
    await expect(h.invoke("github.pr.list", {})).rejects.toThrow(
      "The GitHub CLI (/nonexistent/gh) was not found",
    );
  });

  it("refuses a call that names no repository when the checkout is elsewhere", async () => {
    const h = harness({ git: undefined });
    await expect(h.invoke("github.pr.list", {})).rejects.toThrow("No repository");
  });
});

describe("choosing how to reach GitHub", () => {
  it("prefers the CLI login when it is signed in, even with a token configured", async () => {
    const h = harness({ settings: { ...TOKEN_SETTINGS, auth: "auto" } });
    await call(h, "github.pr.list", {});
    expect(h.sent).toEqual([]);
    expect(
      h
        .ghCalls()
        .some(
          (entry) =>
            entry.endpoint?.includes("/pulls?") ||
            entry.endpoint?.startsWith("repos/acme/app/pulls?"),
        ),
    ).toBe(true);
  });

  it("falls back to the stored token's destinations when the CLI is signed out", async () => {
    const h = harness({ gh: "signed-out", settings: { ...TOKEN_SETTINGS, auth: "auto" } });
    await call(h, "github.pr.list", {});
    expect(h.sent.map((entry) => [entry.method, entry.destination, entry.path])).toEqual([
      ["GET", "github-read", "/repos/acme/app/pulls?state=open&per_page=10&page=1"],
    ]);
    expect(h.ghCalls().filter((entry) => entry.endpoint)).toEqual([]);
  });

  it("the auth setting forces the token way even when the CLI is signed in", async () => {
    const h = harness({ settings: TOKEN_SETTINGS });
    await call(h, "github.pr.list", {});
    expect(h.sent).toHaveLength(1);
    expect(h.ghCalls()).toEqual([]);
  });

  it("sends a User-Agent and never an Authorization header over the destinations", async () => {
    const h = harness({ settings: TOKEN_SETTINGS });
    await call(h, "github.repo.view", {});
    const headers = h.sent[0]?.headers ?? {};
    expect(headers["User-Agent"]).toBe("sypi-github");
    expect(Object.keys(headers).map((name) => name.toLowerCase())).not.toContain("authorization");
  });

  it("explains the two ways to connect when neither is available", async () => {
    const h = harness({ gh: "signed-out" });
    await expect(h.invoke("github.pr.list", {})).rejects.toThrow("gh auth login");
  });

  it("says job logs need the CLI when only destinations are configured", async () => {
    const h = harness({
      settings: TOKEN_SETTINGS,
      routes: { "GET /repos/acme/app/actions/jobs/502/logs": { status: 302, body: "" } },
    });
    await expect(h.invoke("github.run.logs", { jobId: 502 })).rejects.toThrow(
      "sign in with the GitHub CLI",
    );
  });

  it("rejects a token setup without destinations", async () => {
    const h = harness({ settings: { auth: "token" } });
    await expect(h.invoke("github.pr.list", {})).rejects.toThrow(
      "auth token needs baseUrl and read",
    );
  });

  it("rejects an unknown setting rather than ignoring it", async () => {
    const h = harness({ settings: { pagesize: 5 } });
    await expect(h.invoke("github.pr.list", {})).rejects.toThrow("unknown field in settings");
  });
});

describe("/pr and /runs", () => {
  it("shows the card of the workspace branch's pull request", async () => {
    const h = harness({ git: BRANCH });
    const result = (await h.command("pr")) as { status: string };
    expect(result.status).toBe("acme/app  ·  feature/cache");
    expect(h.panel()).toContain("● Open  ·  bob  ·  feature/cache → main");
    expect(h.panel()).toContain("This misses the TTL.");
  });

  it("lists the open pull requests when the branch has none", async () => {
    const h = harness({
      git: { config: ORIGIN, head: "ref: refs/heads/other\n" },
      routes: {
        ...routes,
        "GET /repos/acme/app/pulls?state=open&per_page=1&page=1&head=acme%3Aother": {
          status: 200,
          body: "[]",
        },
      },
    });
    const result = (await h.command("pr")) as { status: string };
    expect(result.status).toBe("acme/app  ·  no open pull request for other");
    expect(h.panel()).toContain("Open pull requests (1)");
  });

  it("opens a named pull request in another repository checkout", async () => {
    const h = harness({ git: undefined });
    await h.command("pr", "acme/app #7");
    expect(h.panel()).toContain("#7  Add the cache layer 7");
  });

  it("lists recent runs and shows one", async () => {
    const h = harness();
    await h.command("runs");
    expect(h.panel()).toContain("Actions runs (1)");
    await h.command("runs", "9");
    expect(h.panel()).toContain("(job 502)");
  });

  it("reports a failure in the panel instead of throwing", async () => {
    const h = harness({ gh: "signed-out" });
    const result = (await h.command("pr")) as { status: string };
    expect(result.status).toContain("gh auth login");
  });

  it("publishes the pull request's check state to the status line and clears it when none is open", async () => {
    const h = harness({
      git: BRANCH,
      routes: {
        ...routes,
        "GET /repos/acme/app/pulls?state=open&per_page=1&page=1&head=acme%3Afeature%2Fcache": {
          status: 200,
          body: "[]",
        },
      },
    });
    await h.invoke("github.pr.view", { number: 7 });
    expect(h.statuses.at(-1)?.required).toEqual(["badges"]);
    expect(h.statuses.at(-1)?.root).toMatchObject({
      kind: "badges",
      items: [{ label: "PR #7 checks failing", tone: "danger" }],
    });
    await h.command("pr");
    expect(h.statuses.at(-1)?.root).toMatchObject({ kind: "text", text: "" });
  });
});
