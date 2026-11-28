import { afterEach, describe, expect, it } from "vitest";
import { SHA, issueObject, pullRequest } from "./fixtures.ts";
import { createHarness, type Harness, type Options } from "./harness.ts";
import { API, CHECKOUT, forgeRoutes } from "./routes.ts";
import { json } from "./server.ts";

const all: Harness[] = [];
afterEach(async () => {
  await Promise.all(all.splice(0).map((h) => h.cleanup()));
});
const start = async (options: Options = {}) => {
  const h = await createHarness({ routes: forgeRoutes(), git: CHECKOUT, ...options });
  all.push(h);
  return h;
};
const asked = (h: Harness) => h.server.seen.map((entry) => `${entry.method} ${entry.path}`);
const diffs = (h: Harness) => h.nodes().flatMap((node) => (node.kind === "diff" ? [node] : []));

describe("/forge", () => {
  it("lists the open pull requests with the tabs, the open buttons and the status of HEAD", async () => {
    const h = await start();
    await h.command();
    const tab = h.nodes().find((node) => node.kind === "choice" && node.nodeId === "tab");
    expect(tab).toMatchObject({ selectedId: "pulls" });
    const table = h.nodes().find((node) => node.kind === "table");
    expect(table).toMatchObject({
      columns: [
        { label: "#" },
        { label: "title" },
        { label: "state" },
        { label: "author" },
        { label: "branch" },
      ],
      rows: [
        ["#7", "Add feature 7", "● open", "alice", "feature/x → main"],
        ["#8", "Draft: rework cache", "◌ draft", "carol", "feature → main"],
      ],
    });
    expect(h.buttons()).toEqual(expect.arrayContaining(["open:pull:7", "open:pull:8", "refresh"]));
    expect(h.texts()).toContain("acme/app");
    // The command read HEAD's checks for the status line.
    expect(asked(h)).toContain(`GET ${API}/commits/${SHA}/status`);
  });

  it("keeps a plain-text account of what it shows for the saved session history", async () => {
    const h = await start();
    await h.command();
    expect(h.fallback()).toBe(
      "Pull requests in acme/app: #7 Add feature 7 (open); #8 Draft: rework cache (draft)",
    );
    await h.press("open:pull:7");
    expect(h.fallback()).toBe(
      "Pull request #7 in acme/app: Add feature 7 (open, feature/x → main)",
    );
    await h.command("nonsense");
    expect(h.fallback()).toContain("Use /forge");
  });

  it("declares exactly the node kinds it draws, whatever the screen", async () => {
    const h = await start();
    await h.command();
    expect(h.required().toSorted()).toEqual(h.kinds().toSorted());
    await h.press("open:pull:7");
    expect(h.required().toSorted()).toEqual(h.kinds().toSorted());
    expect(h.required()).toEqual(expect.arrayContaining(["badges", "table", "diff"]));
  });

  it("opens an item, goes back, and switches the tab and the state", async () => {
    const h = await start();
    h.server.routes[`GET ${API}/issues?state=closed&type=issues&limit=8&page=1`] = json([
      issueObject(10, "closed"),
    ]);
    await h.command();
    await h.press("open:pull:7");
    expect(h.texts()).toContain("#7 Add feature 7");
    await h.press("back");
    expect(h.buttons()).toContain("open:pull:8");
    await h.pick("tab", "issues");
    expect(h.buttons()).toEqual(expect.arrayContaining(["open:issue:9"]));
    await h.pick("state", "closed");
    expect(h.buttons()).toContain("open:issue:10");
    await h.pick("tab", "runs");
    expect(h.buttons()).toEqual(expect.arrayContaining(["open:run:9", "open:run:8"]));
    expect(h.nodes().some((node) => node.nodeId === "state")).toBe(false);
  });

  it("pages with Next and Previous, and reloads on Refresh", async () => {
    const h = await start();
    h.configure({ panelRows: 1 });
    h.server.routes[`GET ${API}/pulls?state=open&limit=1&page=1`] = json([pullRequest(7)]);
    h.server.routes[`GET ${API}/pulls?state=open&limit=1&page=2`] = json([pullRequest(8)]);
    await h.command("pulls");
    expect(h.buttons()).toEqual(expect.arrayContaining(["next", "open:pull:7"]));
    expect(h.buttons()).not.toContain("prev");
    await h.press("next");
    expect(h.buttons()).toEqual(expect.arrayContaining(["prev", "open:pull:8"]));
    await h.press("refresh");
    expect(asked(h).filter((line) => line.includes("page=2"))).toHaveLength(2);
    await h.press("prev");
    expect(h.buttons()).toContain("open:pull:7");
  });

  it("shows a run with its jobs, the failing job's log, and another job's log on press", async () => {
    const h = await start();
    await h.command("run 9");
    const code = () => h.nodes().find((node) => node.kind === "code");
    expect(code()).toMatchObject({
      text: expect.stringContaining("test\n##[group]run tests") as string,
    });
    expect(h.buttons()).toEqual(expect.arrayContaining(["log:501", "log:502", "rerun:9"]));
    await h.press("log:501");
    expect(code()).toMatchObject({ text: "build\ncompiled ok\n" });
  });

  it("understands a link to a pull request or an issue on its host", async () => {
    const h = await start();
    await h.command(`${h.server.origin}/acme/app/issues/9`);
    expect(h.texts()).toContain("#9 Crash when saving (9)");
    await h.command(`${h.server.origin}/acme/app/pulls/7`);
    expect(h.texts()).toContain("#7 Add feature 7");
  });

  it("says how to use it for words it does not know, and shows Forgejo's own errors", async () => {
    const h = await start();
    await h.command("nonsense");
    expect(h.texts()).toContain("Use /forge [pulls|issues|runs|status]");
    await h.command("issue 404");
    expect(h.texts()).toMatch(/HTTP 404/u);
  });

  it("asks to connect Forgejo when it is not configured", async () => {
    const h = await start({ settings: () => null });
    await h.command();
    expect(h.texts()).toContain("Connect a Git API");
    expect(h.status()).toBeUndefined();
  });
});

describe("merge and re-run buttons", () => {
  it("stage an approval card in the panel; Post sends it and the panel shows the result", async () => {
    const h = await start();
    await h.command("pr 7");
    expect(h.buttons()).toContain("merge:7");
    await h.press("merge:7");
    expect(h.texts()).toContain("Approve: Merge pull request #7");
    expect(h.texts()).toContain("Review Merge pull request #7 and press Post.");
    expect(h.posts()).toEqual([]);
    await h.press("approve-w1");
    expect(h.posts().map((entry) => entry.path)).toEqual([`${API}/pulls/7/merge`]);
    expect(h.texts()).toContain("Done: Merge pull request #7 (HTTP 200)");
  });

  it("discarding sends nothing", async () => {
    const h = await start();
    await h.command("run 9");
    await h.press("rerun:9");
    expect(h.texts()).toContain("Approve: Re-run Actions run 9");
    await h.press("discard-w1");
    expect(h.posts()).toEqual([]);
    expect(h.texts()).toContain("Discarded: Re-run Actions run 9");
  });

  it("offer no merge for a pull request that is not open or has conflicts", async () => {
    const h = await start();
    h.server.routes[`GET ${API}/pulls/7`] = json({
      ...pullRequest(7, { state: "closed", merged: true }),
    });
    await h.command("pr 7");
    expect(h.buttons()).not.toContain("merge:7");
    h.server.routes[`GET ${API}/pulls/7`] = json({ ...pullRequest(7), mergeable: false });
    await h.press("refresh");
    expect(h.buttons()).not.toContain("merge:7");
    expect(h.nodes().find((node) => node.kind === "badges")).toMatchObject({
      items: expect.arrayContaining([{ label: "has conflicts", tone: "danger" }]) as unknown,
    });
  });

  it("a stale approval press is refused without sending anything", async () => {
    const h = await start();
    await h.command("pr 7");
    await h.press("approve-w9");
    expect(h.texts()).toContain("That approval is no longer waiting.");
    expect(h.posts()).toEqual([]);
  });
});

describe("what the person can change", () => {
  const pull = async (settings: Record<string, unknown>) => {
    const h = await start();
    h.configure(settings);
    await h.command("pr 7");
    return h;
  };

  it("diffFiles decides how many files' diffs the card draws", async () => {
    expect(diffs(await pull({ diffFiles: 0 }))).toHaveLength(0);
    expect(diffs(await pull({ diffFiles: 1 })).map((node) => node.label)).toEqual(["README.md"]);
    expect(diffs(await pull({ diffFiles: 2 }))).toHaveLength(2);
  });

  it("diffLines cuts each file's diff and marks the cut", async () => {
    const h = await start();
    h.server.routes[`GET ${API}/pulls/7.diff`] = {
      status: 200,
      body: `diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n${Array.from({ length: 30 }, (_, n) => `+line ${n}`).join("\n")}\n`,
    };
    h.configure({ diffLines: 10 });
    await h.command("pr 7");
    expect(diffs(h)[0]?.text.split("\n")).toHaveLength(11);
    expect(diffs(h)[0]?.text.endsWith("\n…")).toBe(true);
    h.configure({ diffLines: 40 });
    await h.press("refresh");
    expect(diffs(h)[0]?.text.endsWith("\n…")).toBe(false);
  });

  it("reviewComments limits the inline comments, 0 hides the reviews", async () => {
    const h = await pull({ reviewComments: 0 });
    expect(h.texts()).not.toContain("featureFlag");
    expect(h.texts()).not.toContain("bob requested changes");
    expect(asked(h).some((line) => line.includes("/reviews"))).toBe(false);
  });

  it("labels rename the buttons", async () => {
    const h = await pull({
      labels: { merge: "Land it", refresh: "Reload", back: "Up", copy: "Copy URL" },
    });
    const labels = h.nodes().flatMap((node) => (node.kind === "button" ? [node.label] : []));
    expect(labels).toEqual(expect.arrayContaining(["Land it", "Reload", "Up", "Copy URL"]));
    await h.press("merge:7");
    expect(h.nodes().flatMap((node) => (node.kind === "button" ? [node.label] : []))).toEqual(
      expect.arrayContaining(["Post", "Discard"]),
    );
  });

  it("logLines limits the log of a run to its last lines", async () => {
    const h = await start();
    h.server.routes[`GET ${API}/actions/jobs/502/logs?format=text`] = {
      status: 200,
      body: "one\ntwo\nthree\nfour\nfive\nsix\nseven",
    };
    h.configure({ logLines: 5 });
    await h.command("run 9");
    expect(h.nodes().find((node) => node.kind === "code")).toMatchObject({
      text: "test (end of the log)\nthree\nfour\nfive\nsix\nseven",
    });
    h.configure({ logLines: 10 });
    await h.press("refresh");
    expect(h.nodes().find((node) => node.kind === "code")).toMatchObject({
      text: "test\none\ntwo\nthree\nfour\nfive\nsix\nseven",
    });
  });

  it("falls back to text and buttons when the client draws none of the optional kinds", async () => {
    const h = await start({
      drawn: { badges: false, table: false, code: false, diff: false, choice: false },
    });
    await h.command();
    expect(h.kinds().toSorted()).toEqual(["button", "group", "text"]);
    expect(h.buttons()).toEqual(expect.arrayContaining(["pick:tab:issues", "pick:state:closed"]));
    await h.press("pick:tab:issues");
    expect(h.buttons()).toContain("open:issue:9");
    await h.press("open:issue:9");
    expect(h.required().toSorted()).toEqual(["button", "group", "text"]);
  });

  it("keeps a huge diff inside one host frame", async () => {
    const h = await start();
    const hunk = Array.from({ length: 400 }, (_, n) => `+${"x".repeat(150)} ${n}`).join("\n");
    h.server.routes[`GET ${API}/pulls/7.diff`] = {
      status: 200,
      body: Array.from(
        { length: 6 },
        (_, n) => `diff --git a/f${n}.ts b/f${n}.ts\n@@ -0,0 +1 @@\n${hunk}\n`,
      ).join(""),
    };
    h.configure({ diffFiles: 6, diffLines: 200 });
    await h.command("pr 7");
    const frame = JSON.stringify(h.published.findLast((entry) => entry.viewId === "forgejo")?.root);
    expect(Buffer.byteLength(frame)).toBeLessThan(57000);
    expect(diffs(h)).toHaveLength(6);
  });
});
