import { describe, expect, it } from "vitest";
import {
  AGAINST,
  budgetDiff,
  parseReviewArgs,
  prepareReview,
  resolveReviewRefs,
  type CommandRunner,
} from "../src/core/checkpoint-review.ts";

const run: CommandRunner = async (_command, args) => {
  const joined = args.join(" ");
  if (joined.includes("--abbrev-ref")) return { code: 0, stdout: "feature\n", stderr: "" };
  if (joined.includes("origin/HEAD"))
    return { code: 0, stdout: "refs/remotes/origin/main\n", stderr: "" };
  if (joined.includes("refs/heads/")) return { code: 0, stdout: "commit\n", stderr: "" };
  if (joined.includes(" diff ")) {
    return { code: 0, stdout: "diff --git a/a.ts b/a.ts\n+new line\n", stderr: "" };
  }
  return { code: 0, stdout: "", stderr: "" };
};

describe("checkpoint review package policy", () => {
  it("resolves default refs through injected git runner", async () => {
    expect(AGAINST).toBe("against");
    expect(parseReviewArgs("main against feature")).toEqual({ base: "main", compare: "feature" });
    expect(
      await resolveReviewRefs(run, "/project", { base: undefined, compare: undefined }),
    ).toEqual({
      kind: "resolved",
      base: "origin/main",
      compare: "feature",
    });
  });

  it("prepares bounded model request without root compatibility imports", async () => {
    const prepared = await prepareReview({
      run,
      cwd: "/project",
      base: "main",
      compare: "feature",
    });
    expect(prepared.kind).toBe("ready");
    if (prepared.kind !== "ready") throw new Error("expected review request");
    expect(prepared.request).toContain("diff --git");
    expect(budgetDiff("one\ntwo", "main", "feature", 2)).toBe("one\ntwo");
  });
});
