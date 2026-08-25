/**
 * The review subsystem with no extension in sight: argument parsing, the ticket
 * token, ref resolution and the three-dot diff against a real temporary repo,
 * and the line budget that keeps a large diff readable.
 */
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  budgetDiff,
  buildReviewRequest,
  extractTicket,
  parseReviewArgs,
  prepareReview,
  resolveReviewRefs,
  validateTicket,
  type ReviewCommandResult as CommandResult,
} from "../src/index.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));

const execFileAsync = promisify(execFile);

const run = async (command: string, args: string[]): Promise<CommandResult> => {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, { encoding: "utf8" });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: failure.stdout ?? "", stderr: failure.stderr ?? "", code: failure.code ?? 1 };
  }
};

function git(repo: string, args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
}

const temporary: string[] = [];

/**
 * A repo with `main` and a diverged `feature`; `main` mutates base.txt after the
 * branch point, so a three-dot diff must show only feature.txt. Left on `feature`.
 */
function reviewRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "sypi-core-review-"));
  temporary.push(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.email", "test@sypi"]);
  git(repo, ["config", "user.name", "sypi test"]);
  git(repo, ["config", "commit.gpgsign", "false"]);
  writeFileSync(join(repo, "base.txt"), "base\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "base"]);
  git(repo, ["checkout", "-q", "-b", "feature"]);
  writeFileSync(join(repo, "feature.txt"), "hello from feature\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "add feature"]);
  git(repo, ["checkout", "-q", "main"]);
  writeFileSync(join(repo, "base.txt"), "main-side-change\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", "change base on main"]);
  git(repo, ["checkout", "-q", "feature"]);
  return repo;
}

afterEach(() => {
  while (temporary.length > 0) {
    const dir = temporary.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("resolving refs", () => {
  it("uses package git queries without a root helper", () => {
    expect(existsSync(join(ROOT, "core/git.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/checkpoint-review.ts"))).toBe(
      true,
    );
  });

  it("defaults compare to the current branch and base to the default branch", async () => {
    const repo = reviewRepo();
    expect(await resolveReviewRefs(run, repo, { base: undefined, compare: undefined })).toEqual({
      kind: "resolved",
      base: "main",
      compare: "feature",
    });
  });

  it("names which side does not exist rather than failing at the diff", async () => {
    const repo = reviewRepo();
    expect(await resolveReviewRefs(run, repo, { base: "nope", compare: "feature" })).toEqual({
      kind: "unresolved",
      refusal: { code: "missing-base", ref: "nope" },
    });
    expect(await resolveReviewRefs(run, repo, { base: "main", compare: "nope" })).toEqual({
      kind: "unresolved",
      refusal: { code: "missing-compare", ref: "nope" },
    });
  });
});

describe("preparing the request", () => {
  it("takes the three-dot view, so a change made on base after the branch point is excluded", async () => {
    const repo = reviewRepo();
    const prepared = await prepareReview({ run, cwd: repo, base: "main", compare: "feature" });
    expect(prepared.kind).toBe("ready");
    if (prepared.kind !== "ready") return;
    expect(prepared.request).toContain("feature.txt");
    expect(prepared.request).not.toContain("main-side-change");
  });

  it("reports no differences instead of sending an empty review", async () => {
    const repo = reviewRepo();
    expect(await prepareReview({ run, cwd: repo, base: "feature", compare: "feature" })).toEqual({
      kind: "empty",
      base: "feature",
      compare: "feature",
    });
  });

  it("carries a generic ticket cross-check only when a ticket is given", async () => {
    const repo = reviewRepo();
    const plain = await prepareReview({ run, cwd: repo, base: "main", compare: "feature" });
    const ticketed = await prepareReview({
      run,
      cwd: repo,
      base: "main",
      compare: "feature",
      ticket: "PROJ-123",
    });
    expect(plain.kind === "ready" && plain.request).not.toContain("PROJ-123");
    expect(ticketed.kind === "ready" && ticketed.request).toContain("PROJ-123");
    expect(ticketed.kind === "ready" && ticketed.request).not.toContain("atlassian");
  });
});

describe("extractTicket", () => {
  it("pulls a ticket token out from anywhere in the string, case-insensitively", () => {
    expect(extractTicket("main against feature TICKET:PROJ-123")).toEqual({
      ticket: "PROJ-123",
      rest: "main against feature",
    });
    expect(extractTicket("ticket:PROJ-123 main against feature")).toEqual({
      ticket: "PROJ-123",
      rest: "main against feature",
    });
  });

  it("leaves the string untouched when no ticket token is present", () => {
    expect(extractTicket("main against feature")).toEqual({
      ticket: undefined,
      rest: "main against feature",
    });
  });
});

describe("validateTicket", () => {
  it("accepts a Jira-shaped key", () => {
    expect(validateTicket("PROJ-123")).toBeUndefined();
  });

  it("rejects an empty or malformed key", () => {
    expect(validateTicket("  ")).toContain("cannot be empty");
    expect(validateTicket("not-a-key")).toContain("must look like a Jira key");
    expect(validateTicket("PROJ")).toContain("must look like a Jira key");
  });
});

describe("buildReviewRequest", () => {
  it("wraps the diff with review instructions naming both branches", () => {
    const request = buildReviewRequest("main", "feature", "DIFF-BODY");
    expect(request).toContain("code review");
    expect(request).toContain("`feature` adds over `main`");
    expect(request).toContain("DIFF-BODY");
    expect(request).toContain("git diff main...feature");
  });
});

describe("parseReviewArgs", () => {
  it("returns both undefined for empty input", () => {
    expect(parseReviewArgs("")).toEqual({ base: undefined, compare: undefined });
    expect(parseReviewArgs("   ")).toEqual({ base: undefined, compare: undefined });
  });
  it("treats a lone token as the base", () => {
    expect(parseReviewArgs("main")).toEqual({ base: "main", compare: undefined });
  });
  it("splits `<base> against <compare>` and trims surrounding whitespace", () => {
    expect(parseReviewArgs("  main   against   feature ")).toEqual({
      base: "main",
      compare: "feature",
    });
  });
  it("matches `against` case-insensitively", () => {
    expect(parseReviewArgs("main AGAINST feature")).toEqual({ base: "main", compare: "feature" });
  });
  it("handles a leading or trailing keyword", () => {
    expect(parseReviewArgs("against feature")).toEqual({ base: undefined, compare: "feature" });
    expect(parseReviewArgs("main against")).toEqual({ base: "main", compare: undefined });
  });
});

/** A synthetic unified-diff section: 4 header lines + `bodyLines` added lines. */
function fileSection(path: string, bodyLines: number): string {
  const header = [
    `diff --git a/${path} b/${path}`,
    "index 0000000..1111111 100644",
    `--- a/${path}`,
    `+++ b/${path}`,
  ];
  const body = Array.from({ length: bodyLines }, (_, i) => `+${path} line ${i}`);
  return [...header, ...body].join("\n");
}

describe("budgetDiff", () => {
  it("passes diffs within the budget through unchanged", () => {
    const diff = [fileSection("a.txt", 5), fileSection("b.txt", 5)].join("\n");
    expect(budgetDiff(diff, "main", "feature")).toBe(diff);
  });

  it("keeps small files whole and truncates the large one with a per-file fetch hint", () => {
    const diff = [
      fileSection("small1.txt", 6),
      fileSection("big.txt", 500),
      fileSection("small2.txt", 6),
    ].join("\n");
    const out = budgetDiff(diff, "main", "feature");
    // Small files survive intact, in original order around the big one.
    expect(out).toContain("+small1.txt line 5");
    expect(out).toContain("+small2.txt line 5");
    expect(out.indexOf("small1.txt")).toBeLessThan(out.indexOf("big.txt"));
    expect(out.indexOf("big.txt")).toBeLessThan(out.lastIndexOf("small2.txt"));
    // The big file is cut but present, with a scoped fetch hint.
    expect(out).toContain("+big.txt line 0");
    expect(out).not.toContain("+big.txt line 499");
    expect(out).toContain("line(s) hidden");
    expect(out).toContain("git diff main...feature -- big.txt");
    // Total stays at the budget plus the hint line.
    expect(out.split("\n").length).toBeLessThanOrEqual(401);
  });

  it("never drops a file — every diff header survives even when files outnumber the budget", () => {
    const count = 150; // floor(400 / 150) < 4 → the per-file header floor kicks in
    const diff = Array.from({ length: count }, (_, i) => fileSection(`f${i}.txt`, 20)).join("\n");
    const out = budgetDiff(diff, "main", "feature");
    for (let i = 0; i < count; i += 1) {
      expect(out).toContain(`diff --git a/f${i}.txt b/f${i}.txt`);
    }
    expect(out).toContain("git diff main...feature -- f0.txt");
  });

  it("caps a single huge file like a plain truncation, hint scoped to its path", () => {
    const out = budgetDiff(fileSection("only.txt", 500), "main", "feature");
    const lines = out.split("\n");
    expect(lines).toHaveLength(401);
    expect(lines[400]).toContain("line(s) hidden");
    expect(lines[400]).toContain("git diff main...feature -- only.txt");
    expect(out).not.toContain("+only.txt line 499");
  });

  it("honors a configured diff line budget", () => {
    const out = budgetDiff(fileSection("only.txt", 50), "main", "feature", 12);
    expect(out.split("\n")).toHaveLength(13);
    expect(out).toContain("line(s) hidden");
    expect(out).not.toContain("+only.txt line 49");
  });

  it("falls back to the unscoped command when the diff has no file headers", () => {
    const diff = Array.from({ length: 450 }, (_, i) => `line ${i}`).join("\n");
    const out = budgetDiff(diff, "main", "feature");
    const lines = out.split("\n");
    expect(lines).toHaveLength(401);
    expect(lines[400]).toContain("git diff main...feature`");
    expect(out).not.toContain("line 449");
  });
});
