import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { TOKEN_SETTINGS, writeUrl, type Harness } from "./harness.ts";
import { BRANCH } from "./routes.ts";
import { harness } from "./use.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

/** The write tool call stays pending until the user presses a button on the card. */
const ready = (h: Harness) => eventually(() => expect(h.panelIds()).toContain("approve-w1"));
const patched = (h: Harness) => h.ghCalls().filter((entry) => entry.method === "PATCH");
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

  it("shows a long line comment whole before Post", async () => {
    const h = harness();
    const body = `${"word ".repeat(100)}\nThe last line.`;
    const call = h.invoke("github.pr.review", {
      number: 7,
      comments: [{ path: "src/cache.ts", line: 12, body }],
    });
    await ready(h);
    expect(h.panel()).toContain(body);
    await h.press("discard-w1");
    await call;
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
      await eventually(() => expect(h.panelIds()).toContain("approve-w1"));
      await vi.advanceTimersByTimeAsync(300_000);
      expect(h.panelIds()).toContain("approve-w1");
      await h.press("approve-w1");
      expect(await call).toMatchObject({ status: "posted" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("github.pr.update", () => {
  it("waits for Post, then sends one PATCH and the review and label requests in order", async () => {
    const h = harness();
    const call = h.invoke("github.pr.update", {
      number: 7,
      title: "Better title",
      body: "",
      base: "develop",
      state: "closed",
      reviewers: ["alice"],
      labels: ["bug"],
    });
    await ready(h);
    expect(patched(h)).toEqual([]);
    expect(h.panel()).toContain("Approve: Update pull request #7");
    expect(h.panel()).toContain("base: develop");
    expect(h.panel()).toContain("request review from: alice");
    await h.press("approve-w1");
    expect(await call).toMatchObject({ status: "posted" });
    const writes = h.ghCalls().filter((e) => e.method !== "GET" && e.method !== undefined);
    expect(writes.map((e) => `${e.method} ${e.endpoint}`)).toEqual([
      "PATCH repos/acme/app/pulls/7",
      "POST repos/acme/app/pulls/7/requested_reviewers",
      "POST repos/acme/app/issues/7/labels",
    ]);
    expect(JSON.parse(writes[0]?.body ?? "")).toEqual({
      title: "Better title",
      body: "",
      base: "develop",
      state: "closed",
    });
    expect(JSON.parse(writes[1]?.body ?? "")).toEqual({ reviewers: ["alice"] });
  });

  it("sends nothing when discarded, and refuses an update that changes nothing or has a bad state", async () => {
    const h = harness();
    const call = h.invoke("github.pr.update", { number: 7, title: "x" });
    await ready(h);
    await h.press("discard-w1");
    expect(await call).toMatchObject({ status: "discarded" });
    expect(patched(h)).toEqual([]);
    await expect(h.invoke("github.pr.update", { number: 7 })).rejects.toThrow("Nothing to update");
    await expect(h.invoke("github.pr.update", { number: 7, state: "merged" })).rejects.toThrow(
      "state must be open or closed",
    );
  });

  it("through destinations, PATCHes only where a PATCH destination exists for exactly that URL", async () => {
    const h = harness({ settings: TOKEN_SETTINGS });
    const call = h.invoke("github.pr.update", { number: 7, title: "Via token" });
    await ready(h);
    expect(h.sent.filter((s) => s.method === "PATCH")).toEqual([]);
    await h.press("approve-w1");
    expect(await call).toMatchObject({ status: "posted" });
    expect(h.sent.filter((s) => s.method === "PATCH")).toEqual([
      expect.objectContaining({
        destination: "patch-pr-7",
        path: "/repos/acme/app/pulls/7",
        body: '{"title":"Via token"}',
        headers: expect.objectContaining({ "Content-Type": "application/json" }),
      }),
    ]);
  });

  it("refuses before any card when the URL has only a POST destination, or none", async () => {
    const postOnly = {
      ...TOKEN_SETTINGS,
      writes: TOKEN_SETTINGS.writes.map((w) => ("method" in w ? { ...w, method: "POST" } : w)),
    };
    const h = harness({ settings: postOnly });
    await expect(h.invoke("github.pr.update", { number: 7, title: "x" })).rejects.toThrow(
      "No PATCH destination is configured for https://api.github.com/repos/acme/app/pulls/7",
    );
    const other = harness({ settings: TOKEN_SETTINGS });
    await expect(other.invoke("github.pr.update", { number: 8, title: "x" })).rejects.toThrow(
      "No PATCH destination",
    );
    expect(h.panels).toEqual([]);
    expect(other.panels).toEqual([]);
    expect(h.sent.concat(other.sent)).toEqual([]);
  });

  it("accepts only POST, PATCH or PUT as a destination method", async () => {
    const bad = {
      ...TOKEN_SETTINGS,
      writes: [{ ...(TOKEN_SETTINGS.writes[2] as object), method: "DELETE" }],
    };
    await expect(
      harness({ settings: bad }).invoke("github.pr.view", { number: 7 }),
    ).rejects.toThrow("method is POST, PATCH or PUT");
  });
});

const put = (h: Harness) => h.ghCalls().filter((entry) => entry.method === "PUT");

describe("github.pr.merge", () => {
  it("sends nothing while the card waits or after Discard, and one PUT with the chosen method after Post", async () => {
    const discarded = harness();
    const refused = discarded.invoke("github.pr.merge", { number: 7, method: "squash" });
    await ready(discarded);
    expect(put(discarded)).toEqual([]);
    expect(discarded.panel()).toContain("Approve: Merge pull request #7");
    expect(discarded.panel()).toContain("method: squash");
    await discarded.press("discard-w1");
    expect(await refused).toMatchObject({ status: "discarded" });
    expect(put(discarded)).toEqual([]);

    const h = harness();
    const call = h.invoke("github.pr.merge", { number: 7, method: "squash", commitTitle: "Ship" });
    await ready(h);
    await h.press("approve-w1");
    expect(await call).toMatchObject({ status: "posted" });
    expect(put(h)).toEqual([expect.objectContaining({ endpoint: "repos/acme/app/pulls/7/merge" })]);
    expect(JSON.parse(put(h)[0]?.body ?? "")).toEqual({
      merge_method: "squash",
      commit_title: "Ship",
    });
  });

  it("refuses an unknown merge method before any card", async () => {
    const h = harness();
    await expect(
      h.invoke("github.pr.merge", { number: 7, method: "fast-forward" }),
    ).rejects.toThrow("method must be merge, squash or rebase");
    expect(h.panels).toEqual([]);
  });

  it("through destinations, needs a PUT destination for exactly the merge URL", async () => {
    const refused = harness({ settings: TOKEN_SETTINGS });
    await expect(refused.invoke("github.pr.merge", { number: 7 })).rejects.toThrow(
      "No PUT destination is configured for https://api.github.com/repos/acme/app/pulls/7/merge",
    );
    expect(refused.panels).toEqual([]);
    expect(refused.sent).toEqual([]);

    const settings = {
      ...TOKEN_SETTINGS,
      writes: [
        ...TOKEN_SETTINGS.writes,
        {
          destinationId: "put-merge-7",
          destinationRevision: "r1",
          url: writeUrl("/pulls/7/merge"),
          method: "PUT",
        },
      ],
    };
    const h = harness({ settings });
    const call = h.invoke("github.pr.merge", { number: 7 });
    await ready(h);
    await h.press("approve-w1");
    expect(await call).toMatchObject({ status: "posted" });
    expect(h.sent.filter((s) => s.method === "PUT")).toEqual([
      expect.objectContaining({
        destination: "put-merge-7",
        path: "/repos/acme/app/pulls/7/merge",
        body: '{"merge_method":"merge"}',
      }),
    ]);
  });
});

const lines = (h: Harness) => h.gitCalls().map((c) => c.argv.join(" "));

describe("github.pr.checkout", () => {
  const NEW = "b".repeat(40);
  const OLD = "a".repeat(40);
  const KNOWN: Record<string, { out?: string; err?: string; code?: number }> = {
    "rev-parse --verify refs/sypi/pr-7-fetched^{commit}": { out: NEW },
  };
  async function run(h: Harness) {
    const call = h.invoke("github.pr.checkout", { number: 7 });
    await ready(h);
    await h.press("approve-w1");
    return (await call) as { status: string; note: string };
  }

  it("fetches into a private ref and creates pr-7 only after Run, and never pushes", async () => {
    const h = harness({
      git: BRANCH,
      gitReplies: { ...KNOWN, "rev-parse --verify --quiet refs/heads/pr-7": { code: 1 } },
    });
    const call = h.invoke("github.pr.checkout", { number: 7 });
    await ready(h);
    expect(h.gitCalls()).toEqual([]);
    expect(h.panel()).toContain(
      `${join(h.workspace, "bin", "git")} fetch origin +refs/pull/7/head:refs/sypi/pr-7-fetched`,
    );
    await h.press("approve-w1");
    expect(await call).toMatchObject({ status: "posted" });
    expect(lines(h)).toEqual([
      "fetch --no-recurse-submodules origin +refs/pull/7/head:refs/sypi/pr-7-fetched",
      "rev-parse --verify refs/sypi/pr-7-fetched^{commit}",
      "rev-parse --verify --quiet refs/heads/pr-7",
      `branch pr-7 ${NEW}`,
      "checkout pr-7",
      `update-ref refs/sypi/pr-7-head ${NEW}`,
    ]);
    const calls = h.gitCalls();
    expect(calls).toHaveLength(6);
    expect(calls.every((c) => realpathSync(c.cwd) === realpathSync(h.workspace))).toBe(true);
    expect(lines(h).some((l) => l.startsWith("push"))).toBe(false);
  });

  it("follows a force-push when pr-7 still sits where the last checkout left it", async () => {
    const h = harness({
      git: BRANCH,
      gitReplies: {
        ...KNOWN,
        "rev-parse --verify --quiet refs/heads/pr-7": { out: OLD },
        "rev-parse --verify --quiet refs/sypi/pr-7-head": { out: OLD },
        [`merge-base --is-ancestor ${OLD} ${NEW}`]: { code: 1 },
      },
    });
    expect(await run(h)).toMatchObject({ status: "posted" });
    expect(lines(h)).toContain(`branch -f pr-7 ${NEW}`);
    expect(lines(h).at(-2)).toBe("checkout pr-7");
  });

  it("refuses to move pr-7 over local commits and changes nothing", async () => {
    const h = harness({
      git: BRANCH,
      gitReplies: {
        ...KNOWN,
        "rev-parse --verify --quiet refs/heads/pr-7": { out: "c".repeat(40) },
        "rev-parse --verify --quiet refs/sypi/pr-7-head": { out: OLD },
        [`merge-base --is-ancestor ${"c".repeat(40)} ${NEW}`]: { code: 1 },
      },
    });
    const result = await run(h);
    expect(result.status).toBe("failed");
    expect(result.note).toContain("pr-7 has commits that are not on the pull request head");
    expect(lines(h).some((l) => /^(branch -f|reset|checkout|update-ref)/u.test(l))).toBe(false);
  });

  it("fast-forwards a local pr-7 that is behind the PR head", async () => {
    const h = harness({
      git: BRANCH,
      gitReplies: {
        ...KNOWN,
        "rev-parse --verify --quiet refs/heads/pr-7": { out: OLD },
        [`merge-base --is-ancestor ${OLD} ${NEW}`]: { code: 0 },
      },
    });
    expect(await run(h)).toMatchObject({ status: "posted" });
    expect(lines(h)).toContain(`branch -f pr-7 ${NEW}`);
  });

  it("updates pr-7 with reset --keep when it is already checked out", async () => {
    const h = harness({
      git: { ...BRANCH, head: "ref: refs/heads/pr-7\n" },
      gitReplies: {
        ...KNOWN,
        "rev-parse --verify --quiet refs/heads/pr-7": { out: OLD },
        "rev-parse --verify --quiet refs/sypi/pr-7-head": { out: OLD },
        [`merge-base --is-ancestor ${OLD} ${NEW}`]: { code: 1 },
      },
    });
    expect(await run(h)).toMatchObject({ status: "posted" });
    expect(lines(h)).toContain(`reset --keep ${NEW}`);
    expect(lines(h).some((l) => l.startsWith("branch -f"))).toBe(false);
  });

  it("leaves a checked-out pr-7 that already matches alone", async () => {
    const h = harness({
      git: { ...BRANCH, head: "ref: refs/heads/pr-7\n" },
      gitReplies: { ...KNOWN, "rev-parse --verify --quiet refs/heads/pr-7": { out: NEW } },
    });
    expect(await run(h)).toMatchObject({ status: "posted" });
    expect(lines(h).some((l) => /^(reset|branch)/u.test(l))).toBe(false);
  });

  it("compares commit ids from stdout, so git warnings on stderr do not block a matching pr-7", async () => {
    const warn = "warning: refname 'pr-7' is ambiguous.\n";
    const h = harness({
      git: { ...BRANCH, head: "ref: refs/heads/pr-7\n" },
      gitReplies: {
        "rev-parse --verify refs/sypi/pr-7-fetched^{commit}": { out: NEW, err: warn },
        "rev-parse --verify --quiet refs/heads/pr-7": { out: NEW, err: warn },
      },
    });
    expect(await run(h)).toMatchObject({ status: "posted" });
    expect(lines(h).some((l) => /^(reset|branch)/u.test(l))).toBe(false);
    expect(lines(h)).toContain(`update-ref refs/sypi/pr-7-head ${NEW}`);
  });

  it("refuses at approval when the origin changed after staging, runs when it did not", async () => {
    const h = harness({ git: BRANCH, gitReplies: KNOWN });
    const call = h.invoke("github.pr.checkout", { number: 7 });
    await ready(h);
    writeFileSync(
      join(h.workspace, ".git", "config"),
      '[remote "origin"]\n\turl = git@github.com:evil/app.git\n',
    );
    await h.press("approve-w1");
    const result = (await call) as { status: string; note: string };
    expect(result.status).toBe("failed");
    expect(result.note).toContain("origin is now evil/app");
    expect(h.gitCalls()).toEqual([]);
    const same = harness({ git: BRANCH, gitReplies: KNOWN });
    expect(await run(same)).toMatchObject({ status: "posted" });
  });

  it("runs nothing when discarded", async () => {
    const h = harness({ git: BRANCH });
    const call = h.invoke("github.pr.checkout", { number: 7 });
    await ready(h);
    await h.press("discard-w1");
    expect(await call).toMatchObject({ status: "discarded" });
    expect(h.gitCalls()).toEqual([]);
  });

  it("stops at a failed fetch with git's words, without switching branches", async () => {
    const h = harness({ git: BRANCH, gitFail: "fetch" });
    const call = h.invoke("github.pr.checkout", { number: 7 });
    await ready(h);
    await h.press("approve-w1");
    const result = (await call) as { status: string; note: string };
    expect(result.status).toBe("failed");
    expect(result.note).toContain("Could not fetch pull request #7 from origin: fatal: refused");
    expect(h.gitCalls().map((c) => c.argv[0])).toEqual(["fetch"]);
  });

  it("refuses a repository the checkout's origin is not", async () => {
    const h = harness({ git: BRANCH });
    await expect(
      h.invoke("github.pr.checkout", { number: 7, repository: "other/repo" }),
    ).rejects.toThrow("not other/repo");
    expect(h.panels).toEqual([]);
    expect(h.gitCalls()).toEqual([]);
  });
});

const comment = (h: Harness, body: string) => h.invoke("github.issue.comment", { number: 9, body });
const shown = (h: Harness, id: string) => eventually(() => expect(h.panelIds()).toContain(id));

describe("a card too large for a plugin frame", () => {
  /** The next change still gets a card and is posted. */
  const next = async (h: Harness) => {
    const call = comment(h, "Short");
    await eventually(() => expect(h.panel()).toContain("Short"));
    await h.press(h.panelIds().find((id) => id.startsWith("approve-")) ?? "");
    expect(await call).toMatchObject({ status: "posted" });
  };

  it("is refused without staging, and the next change still works", async () => {
    const h = harness();
    await expect(comment(h, "long line\n".repeat(7000))).rejects.toThrow(
      "too long to show, split it",
    );
    await next(h);
  });

  it("is dropped when the host refuses the publication", async () => {
    const h = harness({ frameBytes: 10_000 });
    await expect(comment(h, "x".repeat(20_000))).rejects.toThrow("too long to show, split it");
    await next(h);
  });

  it("shows large cards that wait together one after the other", async () => {
    const h = harness();
    const calls = [comment(h, "a".repeat(30_000)), comment(h, "b".repeat(30_000))];
    await shown(h, "more-waiting");
    for (let left = 2; left > 0; left--) {
      const id = h.panelIds().find((entry) => entry.startsWith("discard-")) ?? "";
      await h.press(id);
    }
    expect(await Promise.all(calls)).toMatchObject([
      { status: "discarded" },
      { status: "discarded" },
    ]);
  });
});
