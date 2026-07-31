import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  assertProtectedCiReceipt,
  parseProtectedCiReceipt,
  PROTECTED_CI_COMMAND,
  PROTECTED_CI_GATE,
} from "../tooling/release/protected-ci-receipt.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
function receipt(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schema: 1,
    commit: SHA,
    ref: "master",
    workflow: "CI",
    gate: PROTECTED_CI_GATE,
    command: PROTECTED_CI_COMMAND,
    url: "https://github.com/synthryn/sypi/actions/runs/123456789",
    result: "success",
    ...overrides,
  });
}

describe("protected CI receipt", () => {
  it("accepts exact green-gate receipt bound to release commit", () => {
    expect(assertProtectedCiReceipt(receipt(), SHA)).toMatchObject({
      commit: SHA,
      command: "npm run check",
      gate: "green gate",
      result: "success",
    });
  });

  it("refuses mutable, local, failed, or mismatched evidence", () => {
    expect(() => parseProtectedCiReceipt(receipt({ commit: SHA.toUpperCase() }))).toThrow(
      "lowercase",
    );
    expect(() => parseProtectedCiReceipt(receipt({ url: "file:///tmp/green" }))).toThrow(
      "GitHub Actions",
    );
    expect(() => parseProtectedCiReceipt(receipt({ result: "failure" }))).toThrow(
      "result must be success",
    );
    expect(() =>
      assertProtectedCiReceipt(receipt(), "abcdefabcdefabcdefabcdefabcdefabcdefabcd"),
    ).toThrow("does not match release commit");
  });

  it("verifies the workflow receipt through its command boundary", () => {
    expect(
      execFileSync("npx", ["tsx", "tooling/release/protected-ci-receipt.ts", SHA], {
        cwd: process.cwd(),
        env: { ...process.env, SYPI_PROTECTED_CI_RECEIPT: receipt() },
        encoding: "utf8",
      }),
    ).toBe("");
  });

  it("makes release dispatch require receipt separate from local gate", () => {
    const workflow = readFileSync(join(process.cwd(), ".github/workflows/release.yml"), "utf8");
    expect(workflow).toContain("protected_ci_receipt:");
    expect(workflow).toContain('tooling/release/protected-ci-receipt.ts "$GITHUB_SHA"');
    expect(workflow).toContain("inputs.protected_ci_receipt");
    expect(workflow).toContain("SYPI_PROTECTED_CI_RECEIPT:");
  });
});
