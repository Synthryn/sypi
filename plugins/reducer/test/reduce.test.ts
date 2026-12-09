import { expect, it } from "vitest";
import { reduce } from "../src/reduce.ts";
import type { ResultProjectionInput } from "../../../packages/protocol/src/result-projection-contract.ts";
const input = (
  producer: ResultProjectionInput["producer"],
  result: unknown,
): ResultProjectionInput => ({
  phase: "tool.after_result",
  producer,
  result: JSON.stringify(result).match(/[\s\S]{1,2048}/gu) ?? [],
  reference: { submissionId: "submission", effectId: "effect" },
  maxBytes: 4096,
});
it("puts late command diagnostics before ordinary output without changing input", () => {
  const result = {
    status: "completed",
    operation: "command",
    exitCode: 2,
    stdout: "ordinary\n".repeat(2000) + "ERROR: late critical error",
    stderr: "WARN: check this\n",
  };
  const before = JSON.stringify(result);
  const projected = reduce(input("command", result));
  expect(projected.supported).toBe(true);
  expect(projected.text.indexOf("WARN: check this")).toBeLessThan(
    projected.text.indexOf("ERROR: late critical error"),
  );
  expect(projected.text).toContain("ERROR: late critical error");
  expect(Buffer.byteLength(projected.text)).toBeLessThanOrEqual(4096);
  expect(JSON.stringify(result)).toBe(before);
});
it("selects exact structured search matches and multibyte line excerpts deterministically", () => {
  const matches = Array.from({ length: 20 }, (_, index) => ({
    text: `match-${index}`,
    line: index,
  }));
  const search = input("search", { status: "completed", operation: "search", matches });
  expect(JSON.parse(reduce(search).text.split("\n[reduced;")[0] ?? "").matches).toEqual(
    matches.slice(0, 8),
  );
  const read = input("read", {
    status: "completed",
    operation: "read",
    text: "é".repeat(6000) + "\nERROR: tail",
  });
  const projected = reduce(read);
  expect(projected).toEqual(reduce(read));
  expect(projected.text.startsWith("2: ERROR: tail")).toBe(true);
  expect(projected.text).not.toContain("�");
  expect(Buffer.byteLength(projected.text)).toBeLessThanOrEqual(4096);
});
it("does not guess unknown JSON or binary producer formats", () => {
  expect(reduce(input("read", { status: "unknown", binary: "AA==" })).supported).toBe(false);
  expect(() => reduce({ ...input("read", {}), maxBytes: 8192 })).toThrow(TypeError);
});

it("keeps a middle compiler error ahead of ordinary stderr and head-tail excerpts", () => {
  const diagnostic = "source.ts(64,5): error TS2322: selected critical failure";
  const result = {
    status: "completed",
    operation: "command",
    exitCode: 2,
    stdout: "ordinary stdout\n".repeat(63) + diagnostic + "\n" + "ordinary stdout\n".repeat(60),
    stderr: "ordinary stderr ".repeat(500),
  };
  const before = JSON.stringify(result);
  // A compiler error line would also match a build shape; this pins the excerpt fallback the shape replaces.
  const projected = reduce(input("command", result), { shapes: false });
  expect(reduce(input("command", result)).text).toContain(diagnostic);
  expect(projected.supported).toBe(true);
  expect(projected.text).toContain(diagnostic);
  expect(projected.text).toContain("ordinary stderr");
  expect(projected.text.indexOf(diagnostic)).toBeLessThan(
    projected.text.indexOf("ordinary stderr"),
  );
  expect(Buffer.byteLength(projected.text)).toBeLessThanOrEqual(4096);
  expect(JSON.stringify(result)).toBe(before);
});

const command = (stdout: string, stderr = "", exitCode = 0) =>
  input("command", { status: "completed", operation: "command", exitCode, stdout, stderr });

it("summarises a failing test run as counts and failed tests ahead of the noise", () => {
  const stdout = [
    ...Array.from({ length: 300 }, (_, i) => ` ✓ test/ok${i}.test.ts (3 tests) 4ms`),
    " FAIL  test/bad.test.ts > parses dates",
    "AssertionError: expected 1 to be 2",
    " Test Files  1 failed | 299 passed (300)",
    "      Tests  1 failed | 897 passed (898)",
  ].join("\n");
  const projected = reduce(command(stdout, "", 1));
  expect(projected.text.startsWith("shape: test run (exit 1)\n")).toBe(true);
  expect(projected.text).toContain("Test Files  1 failed | 299 passed (300)");
  expect(projected.text).toContain("FAIL  test/bad.test.ts > parses dates");
  expect(projected.text).not.toContain("ok17.test.ts");
  expect(projected.text).toContain("original-read");
  // Without the setting the ordinary excerpts come back.
  const plain = reduce(command(stdout, "", 1), { shapes: false });
  expect(plain.text).toContain("stdout excerpts");
  expect(plain.text).not.toContain("shape:");
});

it("reduces git status, git diff and package installs to what changed", () => {
  const status = reduce(
    command(
      'On branch main\nChanges not staged for commit:\n  (use "git add")\n\tmodified:   a.ts\n\tmodified:   b.ts\n\nUntracked files:\n\tnew.ts\n',
    ),
  );
  expect(status.text).toContain("On branch main");
  expect(status.text).toContain("Changes not staged for commit: 2");
  expect(status.text).toContain("Untracked files: 1");
  const diff = reduce(
    command("diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1,2 @@\n-old\n+new\n+more\n"),
  );
  expect(diff.text).toContain("1 file changed, +2 -1");
  expect(diff.text).toContain("x.ts +2 -1");
  const npm = reduce(
    command(
      "npm warn deprecated left-pad@1.0.0: no\nnpm warn deprecated old@1.0.0: no\n\nadded 120 packages, and audited 121 packages in 4s\n",
    ),
  );
  expect(npm.text).toContain("added 120 packages, and audited 121 packages in 4s");
  expect(npm.text).toContain("2 warnings or deprecations");
});

it("keeps unrecognised command output on the ordinary failure-first path", () => {
  const projected = reduce(command("hello\nERROR: boom\n", "", 1));
  expect(projected.text).not.toContain("shape:");
  expect(projected.text).toContain("ERROR: boom");
});
it("marks reduced output with a notice, only when supported and within budget", () => {
  const noisy = {
    status: "completed",
    operation: "command",
    exitCode: 0,
    stdout: "x\n".repeat(3000),
    stderr: "",
  };
  const projected = reduce(input("command", noisy));
  expect(projected.text).toContain("[reduced;");
  expect(Buffer.byteLength(projected.text)).toBeLessThanOrEqual(4096);
  expect(reduce({ ...input("command", noisy), maxBytes: 20 }).text).not.toContain("[reduced;");
  expect(reduce(input("read", { status: "completed", operation: "unknown" })).text).toBe("");
});
it("reduces only the chosen programs, and never an excepted one", () => {
  const result = {
    status: "completed",
    operation: "command",
    exitCode: 0,
    stdout: "ok\n".repeat(3000),
    stderr: "",
  };
  const run = (program: string | undefined, options: { except?: string[]; only?: string[] }) =>
    reduce({ ...input("command", result), ...(program ? { program } : {}) }, options).supported;
  expect(run("git", {})).toBe(true);
  expect(run("git", { except: ["git"] })).toBe(false);
  expect(run("git", { only: ["git", "make"] })).toBe(true);
  expect(run("npm", { only: ["git"] })).toBe(false);
  expect(run(undefined, { only: ["git"] })).toBe(false);
  expect(run("git", { only: ["git"], except: ["git"] })).toBe(false);
});
