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
    reduce(
      { ...input("command", result), ...(program ? { commandLine: `${program} -x` } : {}) },
      options,
    ).supported;
  expect(run("git", {})).toBe(true);
  expect(run("git", { except: ["git"] })).toBe(false);
  expect(run("git", { only: ["git", "make"] })).toBe(true);
  expect(run("npm", { only: ["git"] })).toBe(false);
  expect(run(undefined, { only: ["git"] })).toBe(false);
  expect(run("git", { only: ["git"], except: ["git"] })).toBe(false);
});

it("reads the command line: skips sudo, env, npx and assignments; backs off on pipes, heredocs, unreadable formats", () => {
  const result = {
    status: "completed",
    operation: "command",
    exitCode: 0,
    stdout: "ok\n".repeat(3000),
    stderr: "",
  };
  const run = (commandLine: string, options: { except?: string[]; only?: string[] } = {}) =>
    reduce({ ...input("command", result), commandLine }, options).supported;
  const onlyGit = { only: ["git"] };
  for (const line of [
    "git status",
    "sudo -u root git status",
    "FOO=1 BAR='a b' git log",
    "env -u HOME X=1 /usr/bin/git diff",
    "npx -y git status",
    "sudo env A=1 git status && echo done",
  ])
    expect(run(line, onlyGit), line).toBe(true);
  for (const line of [
    "git log | head",
    "git log |& head",
    "cat <<EOF\nhi\nEOF",
    "cat <<< word",
    "git status --porcelain=v2",
    "git status -z",
    "git ls-files --null",
    "git status 'unclosed",
    "FOO=1",
  ])
    expect(run(line), line).toBe(false);
  expect(run("git 'a | b'", onlyGit)).toBe(true);
  expect(run("sudo git status", { except: ["git"] })).toBe(false);
});

const body = (count: number, pad: string) =>
  Array.from({ length: count }, (_, n) => `${pad}step${n}();`);
const printed = (stdout: string, program = "cat", level?: "default" | "aggressive") =>
  reduce(
    {
      ...input("command", {
        status: "completed",
        operation: "command",
        exitCode: 0,
        stdout,
        stderr: "",
      }),
      commandLine: `${program} file.ts`,
    },
    level ? { sourceOutlineLevel: level } : {},
  ).text;
const tsSource = [
  'import { a } from "./a";',
  "/** Long note",
  " * about load.",
  " * more words.",
  " */",
  "export function load(path: string): string {",
  ...body(14, "  "),
  "}",
  "export function tiny(): number {",
  "  return 1;",
  "}",
  "export class Box {",
  "  size(): number {",
  ...body(12, "    "),
  "  }",
  "}",
  ...Array.from({ length: 10 }, (_, n) => `const v${n} = ${n};`),
].join("\n");
const pySource = [
  "import os",
  "class Box:",
  "    def size(self, x):",
  ...body(14, "        "),
  "    def tiny(self):",
  "        return 1",
  "def load(path):",
  ...body(14, "    "),
  "VALUE = 1",
  ...Array.from({ length: 10 }, (_, n) => `const v${n} = ${n};`),
].join("\n");

it("outlines a printed TypeScript file, keeping signatures with their line numbers", () => {
  const text = printed(tsSource);
  expect(text).toContain("1: import { a }");
  expect(text).toContain("6: export function load(path: string): string {");
  expect(text).toContain("… lines 7-20 elided");
  expect(text).toContain("23:   return 1;");
  expect(text).toContain("26:   size(): number {");
  expect(text).toContain("… lines 27-38 elided");
  expect(text).not.toContain("step3()");
  expect(text).toContain("about load.");
});

it("outlines a printed Python file by indentation", () => {
  const text = printed(pySource);
  expect(text).toContain("3:     def size(self, x):");
  expect(text).toContain("… lines 4-17 elided");
  expect(text).toContain("19:         return 1");
  expect(text).toContain("20: def load(path):");
  expect(text).toContain("… lines 21-34 elided");
  expect(text).not.toContain("step3()");
});

it("elides more at the aggressive level", () => {
  const normal = printed(tsSource, "cat", "default");
  const aggressive = printed(tsSource, "cat", "aggressive");
  expect(aggressive).toContain("22: ");
  expect(aggressive).not.toContain("return 1;");
  expect(aggressive).not.toContain("about load.");
  expect(aggressive).toContain("… lines 3-5 elided");
  expect(aggressive.length).toBeLessThan(normal.length);
});

it("leaves short files, other programs and non-source output alone", () => {
  const short = tsSource.split("\n").slice(0, 12).join("\n");
  expect(printed(short)).not.toContain("elided");
  expect(printed(tsSource, "grep")).not.toContain("elided");
  expect(printed("plain text line\n".repeat(80))).not.toContain("elided");
});
