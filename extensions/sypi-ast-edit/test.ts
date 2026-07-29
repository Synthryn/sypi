import { describe, expect, it } from "vitest";
import { writeProfile } from "../../core/profile.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import { DEFAULT_AST_EDIT_CONFIG, readAstEditConfig } from "./config.ts";
import {
  buildAstEdit,
  buildSgArgs,
  parseSgMatches,
  type SgRunner,
  type SgRunResult,
} from "./index.ts";

function fakeRunner(result: SgRunResult): { run: SgRunner; calls: string[][] } {
  const calls: string[][] = [];
  const run: SgRunner = (args) => {
    calls.push([...args]);
    return Promise.resolve(result);
  };
  return { run, calls };
}

/** One `sg --json=stream` match line (NDJSON). Lines/columns are 0-based in sg. */
function matchLine(file: string, line: number, text: string, replacement?: string): string {
  return JSON.stringify({
    text,
    range: {
      byteOffset: { start: 0, end: text.length },
      start: { line, column: 0 },
      end: { line, column: text.length },
    },
    file,
    lines: text,
    ...(replacement !== undefined ? { replacement } : {}),
    language: "TypeScript",
  });
}

const SEARCH_JSON = [
  matchLine("src/a.ts", 2, "console.log(x)"),
  matchLine("src/b.ts", 9, "console.log(y)"),
].join("\n");

const APPLY_JSON = [
  matchLine("src/a.ts", 2, "console.log(x)", "log(x)"),
  matchLine("src/a.ts", 5, "console.log(z)", "log(z)"),
  matchLine("src/b.ts", 9, "console.log(y)", "log(y)"),
].join("\n");

async function loadWith(result: SgRunResult): Promise<{ h: Harness; calls: string[][] }> {
  const { run, calls } = fakeRunner(result);
  const h = createHarness();
  await h.load(buildAstEdit({ run }));
  return { h, calls };
}

describe("buildSgArgs", () => {
  it("search: pattern + --json=stream, no rewrite, no update", () => {
    const args = buildSgArgs("search", { pattern: "console.log($A)", lang: "ts" });
    expect(args.slice(0, 5)).toEqual(["run", "--pattern", "console.log($A)", "--lang", "ts"]);
    expect(args).toContain("--json=stream");
    expect(args).not.toContain("--rewrite");
    expect(args).not.toContain("--update-all");
  });

  it("preview: has --rewrite, no --update-all, no --json", () => {
    const args = buildSgArgs("preview", {
      pattern: "console.log($A)",
      rewrite: "log($A)",
      lang: "ts",
    });
    expect(args).toContain("--rewrite");
    expect(args[args.indexOf("--rewrite") + 1]).toBe("log($A)");
    expect(args).not.toContain("--update-all");
    expect(args).not.toContain("--json=stream");
  });

  it("apply: has --rewrite AND --update-all AND --json=stream", () => {
    const args = buildSgArgs("apply", { pattern: "console.log($A)", rewrite: "log($A)" });
    expect(args).toContain("--rewrite");
    expect(args).toContain("--update-all");
    expect(args).toContain("--json=stream");
  });

  it("appends globs and positional paths", () => {
    const args = buildSgArgs("search", {
      pattern: "x",
      globs: ["!**/*.test.ts"],
      paths: ["src", "lib"],
    });
    expect(args).toContain("--globs");
    expect(args[args.indexOf("--globs") + 1]).toBe("!**/*.test.ts");
    expect(args.slice(-2)).toEqual(["src", "lib"]);
  });
});

describe("parseSgMatches", () => {
  it("parses NDJSON stream output into 1-based matches", () => {
    const matches = parseSgMatches(SEARCH_JSON);
    expect(matches).toHaveLength(2);
    expect(matches[0]).toMatchObject({
      file: "src/a.ts",
      line: 3,
      column: 1,
      text: "console.log(x)",
    });
    expect(matches[1]?.file).toBe("src/b.ts");
  });

  it("parses a pretty JSON array too", () => {
    const array = JSON.stringify([JSON.parse(matchLine("src/c.ts", 0, "foo()"))], null, 2);
    const matches = parseSgMatches(array);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ file: "src/c.ts", line: 1, column: 1 });
  });

  it("returns empty for empty output", () => {
    expect(parseSgMatches("")).toEqual([]);
    expect(parseSgMatches("   \n  ")).toEqual([]);
  });
});

describe("sypi-ast-edit tool", () => {
  it("loads as an extension without throwing and registers exactly one tool", async () => {
    const { h } = await loadWith({ stdout: "", stderr: "", code: 0 });
    expect([...h.tools.keys()]).toEqual(["ast_edit"]);
  });

  it("op:search returns parsed matches", async () => {
    const { h } = await loadWith({ stdout: SEARCH_JSON, stderr: "", code: 0 });
    const result = await h.callTool("ast_edit", {
      op: "search",
      pattern: "console.log($A)",
      lang: "ts",
    });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("2 match(es)");
    expect(result.content[0]?.text).toContain("src/a.ts:3:1");
  });

  it("op:preview returns a diff and never passes an update flag", async () => {
    const diff = "@@ src/a.ts @@\n- console.log(x)\n+ log(x)";
    const { h, calls } = await loadWith({ stdout: diff, stderr: "", code: 0 });
    const result = await h.callTool("ast_edit", {
      op: "preview",
      pattern: "console.log($A)",
      rewrite: "log($A)",
      lang: "ts",
    });
    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toContain("log(x)");
    expect(result.content[0]?.text).toContain("preview only");
    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toContain("--update-all");
  });

  it("op:apply passes the update flag and summarizes changed files", async () => {
    const { h, calls } = await loadWith({ stdout: APPLY_JSON, stderr: "", code: 0 });
    const result = await h.callTool("ast_edit", {
      op: "apply",
      pattern: "console.log($A)",
      rewrite: "log($A)",
    });
    expect(result.isError).not.toBe(true);
    expect(calls[0]).toContain("--update-all");
    expect(result.content[0]?.text).toContain("applied 3 rewrite(s) across 2 file(s)");
    expect(result.content[0]?.text).toContain("src/a.ts");
    expect(result.content[0]?.text).toContain("src/b.ts");
  });

  it("preview/apply without a rewrite fail cleanly, before running sg", async () => {
    const { h, calls } = await loadWith({ stdout: "", stderr: "", code: 0 });
    const preview = await h.callTool("ast_edit", { op: "preview", pattern: "x" });
    expect(preview.isError).toBe(true);
    const apply = await h.callTool("ast_edit", { op: "apply", pattern: "x" });
    expect(apply.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("reports a clean install hint when sg is missing (code 127)", async () => {
    const { h } = await loadWith({ stdout: "", stderr: "sg: command not found", code: 127 });
    const result = await h.callTool("ast_edit", { op: "search", pattern: "x" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("ast-grep");
    expect(result.content[0]?.text).toContain("not installed");
  });

  it("surfaces other sg failures with the exit code and stderr", async () => {
    const { h } = await loadWith({ stdout: "", stderr: "invalid pattern", code: 2 });
    const result = await h.callTool("ast_edit", { op: "search", pattern: "((" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("sg exited 2");
    expect(result.content[0]?.text).toContain("invalid pattern");
  });
});

describe("sypi-ast-edit config", () => {
  it("reads astEdit.sgTimeoutMs off the profile and rejects a bad value", () => {
    createHarness();
    writeProfile({ name: "personal", astEdit: { sgTimeoutMs: 5_000 } });
    expect(readAstEditConfig().sgTimeoutMs).toBe(5_000);
    writeProfile({ name: "personal", astEdit: { sgTimeoutMs: -1 } });
    expect(readAstEditConfig().sgTimeoutMs).toBe(DEFAULT_AST_EDIT_CONFIG.sgTimeoutMs);
    writeProfile({ name: "personal" });
    expect(readAstEditConfig().sgTimeoutMs).toBe(DEFAULT_AST_EDIT_CONFIG.sgTimeoutMs);
  });
});
