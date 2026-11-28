import { afterEach, describe, expect, it } from "vitest";
import { SHA } from "./fixtures.ts";
import { createHarness, type Harness } from "./harness.ts";
import { API, CHECKOUT, forgeRoutes } from "./routes.ts";
import { json } from "./server.ts";

let current: Harness | undefined;
afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});
const start = async (git = true) => {
  current = await createHarness({ routes: forgeRoutes(), ...(git ? { git: CHECKOUT } : {}) });
  return current;
};
const asked = (h: Harness) => h.server.seen.map((entry) => `${entry.method} ${entry.path}`);
interface Reading {
  type: string;
  summary: string;
  path: string;
  meta: { key: string; value: string }[];
  columns: string[];
  rows: string[][];
  text: string;
  truncated: boolean;
  notes: string[];
}

describe("pull requests", () => {
  it("reads one pull request with files, checks and review state, and draws the card", async () => {
    const h = await start();
    const out = (await h.invoke("forgejo.pr.view", {
      repository: "acme/app",
      number: 7,
    })) as unknown as Reading;
    expect(out).toMatchObject({ type: "pull", path: "#7", summary: "#7 Add feature 7" });
    expect(out.meta).toContainEqual({ key: "branches", value: "feature/x → main" });
    expect(out.meta).toContainEqual({
      key: "checks",
      value: "failure: 1 passing, 1 failing, 1 pending",
    });
    expect(out.rows.map((row) => row[0])).toEqual(["src/feature.ts", "README.md"]);
    expect(h.server.seen.every((entry) => entry.method === "GET")).toBe(true);
    // The card: chips, checks table, files table, one diff per file, the reviews with their inline comments.
    expect(h.kinds()).toEqual(
      expect.arrayContaining(["badges", "table", "diff", "group", "button"]),
    );
    const diffs = h.nodes().flatMap((node) => (node.kind === "diff" ? [node] : []));
    expect(diffs.map((node) => node.label)).toEqual(["README.md", "src/feature.ts"]);
    expect(diffs[0]?.text).toBe("@@ -1,3 +1,2 @@\n-old\n+new");
    expect(h.texts()).toContain("bob requested changes: Please rename it.");
    expect(h.texts()).toContain("src/feature.ts:12  bob: Rename this to featureFlag.");
    expect(h.texts()).toContain("dave approved");
  });

  it("uses the open pull request of the checked-out branch when no number is given", async () => {
    const h = await start();
    const out = (await h.invoke("forgejo.pr.view", {})) as unknown as Reading;
    expect(out.path).toBe("#7");
    expect(asked(h)).toContain(`GET ${API}/pulls?state=open&limit=50&page=1`);
  });

  it("says so when the branch has no open pull request", async () => {
    const h = await start();
    h.server.routes[`GET ${API}/pulls?state=open&limit=50&page=1`] = json([]);
    await expect(h.invoke("forgejo.pr.view", {})).rejects.toThrow(
      "No open pull request for branch feature/x",
    );
  });

  it("reads reviews and their inline comments as rows", async () => {
    const h = await start();
    const out = (await h.invoke("forgejo.pr.comments", { number: 7 })) as unknown as Reading;
    expect(out.columns).toEqual(["author", "verdict", "where", "comment", "when"]);
    expect(out.rows.map((row) => row.slice(0, 4))).toEqual([
      ["bob", "request_changes", "", "Please rename it."],
      ["dave", "approved", "", ""],
      ["bob", "comment", "src/feature.ts:12", "Rename this to featureFlag."],
    ]);
  });

  it("lists pull requests by state with the configured page size", async () => {
    const h = await start();
    h.server.routes[`GET ${API}/pulls?state=closed&limit=5&page=2`] = json([]);
    const out = (await h.invoke("forgejo.pr.list", {
      state: "closed",
      page: 2,
    })) as unknown as Reading;
    expect(out.summary).toBe("0 pull requests");
    h.configure({ pageSize: 3 });
    h.server.routes[`GET ${API}/pulls?state=open&limit=3&page=1`] = json([]);
    await h.invoke("forgejo.pr.list", {});
    expect(asked(h).at(-1)).toBe(`GET ${API}/pulls?state=open&limit=3&page=1`);
  });

  it("reads the diff as text, capped for the model", async () => {
    const h = await start();
    const out = (await h.invoke("forgejo.pr.diff", { number: 7 })) as unknown as Reading;
    expect(out.type).toBe("diff");
    expect(out.text).toContain("+export const feature = 1;");
  });
});

describe("commit status", () => {
  it("reads the checks of the commit HEAD points at", async () => {
    const h = await start();
    const out = (await h.invoke("forgejo.commit.status", {})) as unknown as Reading;
    expect(asked(h)).toEqual([`GET ${API}/commits/${SHA}/status`]);
    expect(out.summary).toBe("failure: 1 passing, 1 failing, 1 pending");
    expect(out.rows).toContainEqual(["ci / test (push)", "failure"]);
  });

  it("reads a named ref instead, and asks for one when there is no checkout", async () => {
    const h = await start(false);
    h.server.routes[`GET ${API}/commits/main/status`] = json({ state: "success", statuses: [] });
    await expect(h.invoke("forgejo.commit.status", { repository: "acme/app" })).rejects.toThrow(
      "No commit",
    );
    const out = (await h.invoke("forgejo.commit.status", {
      repository: "acme/app",
      ref: "main",
    })) as unknown as Reading;
    expect(out.path).toBe("main");
  });
});

describe("issues, runs and repositories", () => {
  it("reads an issue with its comments and shows it in the panel", async () => {
    const h = await start();
    const out = (await h.invoke("forgejo.issue.view", { number: 9 })) as unknown as Reading;
    expect(out).toMatchObject({ type: "issue", path: "#9" });
    expect(out.rows[0]).toEqual(["alice", "2026-01-04", "Reproduced on main."]);
    expect(h.texts()).toContain("alice  2026-01-04: Reproduced on main.");
  });

  it("lists issues only, filtered by the search text", async () => {
    const h = await start();
    h.server.routes[`GET ${API}/issues?state=open&type=issues&limit=5&page=1&q=crash`] = json([]);
    await h.invoke("forgejo.issue.list", { query: "crash" });
    expect(asked(h)).toEqual([`GET ${API}/issues?state=open&type=issues&limit=5&page=1&q=crash`]);
  });

  it("reads a run with its jobs and the end of the first failed job's log", async () => {
    const h = await start();
    const out = (await h.invoke("forgejo.run.view", { runId: 9 })) as unknown as Reading;
    expect(out.rows.map((row) => row.slice(0, 3))).toEqual([
      ["501", "build", "success"],
      ["502", "test", "failure"],
    ]);
    expect(out.text).toContain("FAIL src/feature.test.ts");
    expect(out.rows[1]?.[3]).toBe("1/2 ok; ✗ run tests");
    expect(h.kinds()).toContain("code");
  });

  it("reads a job log with a filter, and the repository facts", async () => {
    const h = await start();
    h.server.routes[`GET ${API}/actions/jobs/502/logs?format=text&q=fail`] = {
      status: 200,
      body: "FAIL a\nok b\nFAIL c\n",
    };
    const logs = (await h.invoke("forgejo.run.logs", {
      jobId: 502,
      filter: "fail",
    })) as unknown as Reading;
    expect(logs.text).toBe("FAIL a\nFAIL c");
    const repo = (await h.invoke("forgejo.repo.view", {})) as unknown as Reading;
    expect(repo.meta).toContainEqual({ key: "default branch", value: "main" });
  });

  it("surfaces Forgejo's own error text and the repository it could not guess", async () => {
    const h = await start(false);
    h.server.routes[`GET ${API}/issues/404`] = json({ message: "issue does not exist" }, 404);
    await expect(
      h.invoke("forgejo.issue.view", { repository: "acme/app", number: 404 }),
    ).rejects.toThrow(/HTTP 404: issue does not exist/u);
    await expect(h.invoke("forgejo.issue.view", { number: 9 })).rejects.toThrow("No repository");
  });

  it("refuses a repository the checkout's remote does not name on this host", async () => {
    current = await createHarness({
      routes: forgeRoutes(),
      git: { config: '[remote "origin"]\n\turl = git@elsewhere.example:acme/app.git\n' },
    });
    await expect(current.invoke("forgejo.repo.view", {})).rejects.toThrow("No repository");
  });

  it("tells the user to connect Forgejo when nothing is configured", async () => {
    current = await createHarness({ settings: () => null });
    await expect(current.invoke("forgejo.repo.view", {})).rejects.toThrow("Connect a Git API");
  });
});
