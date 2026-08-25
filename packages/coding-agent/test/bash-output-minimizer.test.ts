import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { executeBashWithOperations } from "../src/core/bash-executor.ts";
import type { BashOperations } from "../src/core/tools/bash.ts";

const rawPaths: string[] = [];
const rawDirectories: string[] = [];

afterEach(() => {
  for (const path of rawPaths.splice(0)) rmSync(path, { force: true });
  for (const path of rawDirectories.splice(0)) rmSync(path, { force: true, recursive: true });
});

function operations(...outputs: readonly (Buffer | string)[]): BashOperations {
  return {
    exec: async (_command, _cwd, options) => {
      for (const output of outputs) {
        options.onData(typeof output === "string" ? Buffer.from(output) : output);
      }
      return { exitCode: 0 };
    },
  };
}

describe("bash output minimizer", () => {
  it("minimizes verbose test output and retains raw capture with retrieval instruction", async () => {
    const rawDirectory = mkdtempSync(join(tmpdir(), "sypi bash's test-"));
    rawDirectories.push(rawDirectory);
    const output = [
      " RUN  v4.1.0 /work",
      "stdout | unit/a.test.ts > setup",
      "setup complete",
      " ✓ unit/a.test.ts (1 test) 4ms",
      "stdout | unit/b.test.ts > setup",
      "setup complete",
      " ✓ unit/b.test.ts (1 test) 5ms",
      "stdout | unit/c.test.ts > setup",
      "setup complete",
      " ✓ unit/c.test.ts (1 test) 6ms",
      "stdout | unit/d.test.ts > setup",
      "setup complete",
      " ✓ unit/d.test.ts (1 test) 7ms",
      "stdout | unit/e.test.ts > setup",
      "setup complete",
      " ✓ unit/e.test.ts (1 test) 8ms",
      "stdout | unit/f.test.ts > setup",
      "setup complete",
      " ✓ unit/f.test.ts (1 test) 9ms",
      " Test Files  6 passed (6)",
      "      Tests  6 passed (6)",
      "   Duration  1.00s",
    ].join("\n");
    const result = await executeBashWithOperations("vitest run", "/work", operations(output), {
      minimizeOutput: true,
      rawOutputDirectory: rawDirectory,
    });

    expect(result.truncated).toBe(true);
    expect(result.output).toContain("Test Files  6 passed (6)");
    expect(result.output).toContain("SyPi minimized vitest output");
    expect(result.fullOutputPath).toBeDefined();
    const rawPath = result.fullOutputPath;
    if (rawPath === undefined) throw new Error("expected raw output path");
    rawPaths.push(rawPath);
    expect(rawPath.startsWith(`${rawDirectory}/`)).toBe(true);
    expect(result.output).toContain(`sed -n '1,240p' '${rawPath.replaceAll("'", "'\"'\"'")}'`);
    expect(readFileSync(rawPath, "utf8")).toBe(output);
  });

  it("keeps failure detail for compiler diagnostics", async () => {
    const output = [
      "src/a.ts(1,2): error TS2322: Type 'string' is not assignable to type 'number'.",
      "  1 | const value: number = 'wrong';",
      "    |       ^^^^^",
      "progress 1",
      "progress 2",
      "progress 3",
      "progress 4",
      "progress 5",
    ].join("\n");
    const result = await executeBashWithOperations("tsc --noEmit", "/work", operations(output), {
      minimizeOutput: true,
    });

    expect(result.output).toContain("error TS2322");
    expect(result.output).toContain("const value: number");
    expect(result.output).toContain("^^^^^");
  });

  it("retains a recoverable raw capture for every supported program recognizer", async () => {
    const rawDirectory = mkdtempSync(join(tmpdir(), "sypi-bash-test-"));
    rawDirectories.push(rawDirectory);
    const cases = [
      { command: "jest", program: "jest", retained: "Tests: 1 passed, 1 total" },
      { command: "npm test", program: "npm", retained: "Tests 1 passed (1)" },
      { command: "bun test", program: "bun", retained: "Tests 1 passed (1)" },
      {
        command: "tsc --noEmit",
        program: "tsc",
        retained: "src/a.ts(1,1): error TS2322: incompatible types",
      },
      { command: "oxlint", program: "oxlint", retained: "src/a.ts:1:1 warning unused variable" },
      { command: "git status", program: "git", retained: "On branch main" },
    ] as const;
    for (const { command, program, retained } of cases) {
      const progress =
        program === "git"
          ? "Counting objects: 10% (1/10)"
          : "verbose progress line that model does not need";
      const output = [...Array.from({ length: 12 }, () => progress), retained].join("\n");
      const result = await executeBashWithOperations(command, "/work", operations(output), {
        minimizeOutput: true,
        rawOutputDirectory: rawDirectory,
      });

      expect(result.output).toContain(retained);
      expect(result.output).toContain(`SyPi minimized ${program} output`);
      expect(result.output.length).toBeLessThan(output.length * 0.75);
      const rawPath = result.fullOutputPath;
      if (rawPath === undefined) throw new Error(`expected ${program} raw output path`);
      rawPaths.push(rawPath);
      expect(readFileSync(rawPath, "utf8")).toBe(output);
    }
  });

  it("leaves unrecognized programs byte-identical", async () => {
    const output =
      "line one\nline two\nline three\nline four\nline five\nline six\nline seven\nline eight";
    const result = await executeBashWithOperations("custom-tool", "/work", operations(output), {
      minimizeOutput: true,
    });

    expect(result.output).toBe(output);
    expect(result.truncated).toBe(false);
    expect(result.fullOutputPath).toBeUndefined();
  });

  it("does not mistake a program name in arguments for an executable", async () => {
    const output = Array.from({ length: 12 }, () => "git verbose progress").join("\n");
    const result = await executeBashWithOperations("echo git", "/work", operations(output), {
      minimizeOutput: true,
    });

    expect(result.output).toBe(output);
    expect(result.truncated).toBe(false);
  });

  it("recognizes the command after a shell setup prefix", async () => {
    const rawDirectory = mkdtempSync(join(tmpdir(), "sypi-bash-test-"));
    rawDirectories.push(rawDirectory);
    const output = Array.from({ length: 12 }, () => "verbose progress")
      .concat("Tests 1 passed (1)")
      .join("\n");
    const result = await executeBashWithOperations(
      "set -e\nnpm test",
      "/work",
      operations(output),
      {
        minimizeOutput: true,
        rawOutputDirectory: rawDirectory,
      },
    );

    expect(result.output).toContain("SyPi minimized npm output");
  });

  it("flushes split UTF-8 output into minimized results and raw captures", async () => {
    const rawDirectory = mkdtempSync(join(tmpdir(), "sypi-bash-test-"));
    rawDirectories.push(rawDirectory);
    const output = [
      ...Array.from({ length: 12 }, () => "verbose progress"),
      "Tests 1 passed (1) \u{1f9ea}",
    ].join("\n");
    const bytes = Buffer.from(output);
    const emojiStart = bytes.indexOf(Buffer.from("\u{1f9ea}"));
    const result = await executeBashWithOperations(
      "vitest run",
      "/work",
      operations(bytes.subarray(0, emojiStart + 2), bytes.subarray(emojiStart + 2)),
      { minimizeOutput: true, rawOutputDirectory: rawDirectory },
    );

    expect(result.output).toContain("Tests 1 passed (1) \u{1f9ea}");
    const rawPath = result.fullOutputPath;
    if (rawPath === undefined) throw new Error("expected raw output path");
    rawPaths.push(rawPath);
    expect(readFileSync(rawPath, "utf8")).toBe(output);
  });
});
