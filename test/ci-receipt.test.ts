import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  assertCiReceipt,
  assertCiRun,
  ciRunId,
  parseCiReceipt,
} from "../tooling/release/ci-receipt.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const SHA = "0123456789abcdef0123456789abcdef01234567";
const REPO = "synthryn/sypi";
function receipt(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schema: 1,
    commit: SHA,
    workflow: "CI",
    url: `https://github.com/${REPO}/actions/runs/123456789`,
    result: "success",
    ...overrides,
  });
}

/** One GitHub Actions run object, trimmed to the fields the check reads. */
function run(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 123456789,
    name: "CI",
    status: "completed",
    conclusion: "success",
    head_sha: SHA,
    repository: { full_name: REPO },
    ...overrides,
  };
}

describe("CI receipt", () => {
  it("accepts exact success receipt bound to release commit", () => {
    expect(assertCiReceipt(receipt(), SHA)).toMatchObject({
      commit: SHA,
      result: "success",
      workflow: "CI",
    });
  });

  it("refuses mutable, local, failed, or mismatched evidence", () => {
    expect(() => parseCiReceipt(receipt({ commit: SHA.toUpperCase() }))).toThrow("lowercase");
    expect(() => parseCiReceipt(receipt({ url: "file:///tmp/green" }))).toThrow("GitHub Actions");
    expect(() => parseCiReceipt(receipt({ result: "failure" }))).toThrow("result must be success");
    expect(() => assertCiReceipt(receipt(), "abcdefabcdefabcdefabcdefabcdefabcdefabcd")).toThrow(
      "does not match release commit",
    );
  });

  it("binds the run url to the releasing repository", () => {
    expect(() => parseCiReceipt(receipt(), "someone-else/sypi")).toThrow(
      "not the releasing repository",
    );
    expect(parseCiReceipt(receipt(), REPO).url).toContain(REPO);
    expect(ciRunId(parseCiReceipt(receipt()))).toBe("123456789");
  });

  it("accepts a run that is this repository's completed success at the release commit", () => {
    const parsed = assertCiReceipt(receipt(), SHA, REPO);
    expect(() => assertCiRun(run(), parsed, REPO)).not.toThrow();
  });

  it.each([
    ["a run that is still going", run({ status: "in_progress" }), "in_progress"],
    ["a failed run", run({ conclusion: "failure" }), "concluded failure"],
    ["a run on another commit", run({ head_sha: "f".repeat(40) }), "not " + SHA],
    ["a run in another repository", run({ repository: { full_name: "x/y" } }), "belongs to x/y"],
    ["a run the receipt does not name", run({ id: 42 }), "not the receipt's 123456789"],
    ["another workflow", run({ name: "Release" }), "workflow Release"],
    ["no run object at all", null, "returned no run object"],
  ])("refuses %s", (_name, response, message) => {
    const parsed = assertCiReceipt(receipt(), SHA, REPO);
    expect(() => assertCiRun(response, parsed, REPO)).toThrow(message);
  });

  it("refuses to run without a repository to check the run against", () => {
    const attempt = (): string =>
      execFileSync("npx", ["tsx", "tooling/release/ci-receipt.ts", SHA], {
        cwd: ROOT,
        env: {
          ...process.env,
          GITHUB_REPOSITORY: "",
          SYPI_CI_RECEIPT: receipt(),
        },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    expect(attempt).toThrow(/usage/u);
  });

  it("makes release dispatch require receipt separate from local gate", () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8");
    expect(workflow).toContain("ci_receipt:");
    expect(workflow).toContain('tooling/release/ci-receipt.ts "$GITHUB_SHA"');
    expect(workflow).toContain("inputs.ci_receipt");
    expect(workflow).toContain("SYPI_CI_RECEIPT:");
  });
});
