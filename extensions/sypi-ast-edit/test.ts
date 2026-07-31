import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeProfile } from "../../core/profile.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import { DEFAULT_AST_EDIT_CONFIG, readAstEditConfig } from "./config.ts";
import {
  buildAstEdit,
  buildSgArgs,
  parseSgMatches,
  sgRunner,
  type SgRunner,
  type SgRunResult,
} from "./index.ts";
import { type EmbeddedBlob, resolveAstGrep } from "./resolve.ts";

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
    expect(calls[0]).toContain(realpathSync(h.cwd));
    expect(result.content[0]?.text).toContain("applied 3 rewrite(s) across 2 file(s)");
    expect(result.content[0]?.text).toContain("src/a.ts");
    expect(result.content[0]?.text).toContain("src/b.ts");
  });

  it("op:apply refuses an untrusted project before spawning ast-grep", async () => {
    const { h, calls } = await loadWith({ stdout: APPLY_JSON, stderr: "", code: 0 });
    h.projectTrusted = false;
    const result = await h.callTool("ast_edit", {
      op: "apply",
      pattern: "console.log($A)",
      rewrite: "log($A)",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("requires a trusted project");
    expect(calls).toEqual([]);
  });

  it("op:apply refuses paths outside the trusted project before spawning ast-grep", async () => {
    const { h, calls } = await loadWith({ stdout: APPLY_JSON, stderr: "", code: 0 });
    const result = await h.callTool("ast_edit", {
      op: "apply",
      pattern: "console.log($A)",
      rewrite: "log($A)",
      paths: ["../outside.ts"],
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("outside the project");
    expect(calls).toEqual([]);
  });

  it("keeps search read-only in an untrusted project", async () => {
    const { h, calls } = await loadWith({ stdout: SEARCH_JSON, stderr: "", code: 0 });
    h.projectTrusted = false;
    const result = await h.callTool("ast_edit", { op: "search", pattern: "console.log($A)" });
    expect(result.isError).not.toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("preview/apply without a rewrite fail cleanly, before running sg", async () => {
    const { h, calls } = await loadWith({ stdout: "", stderr: "", code: 0 });
    const preview = await h.callTool("ast_edit", { op: "preview", pattern: "x" });
    expect(preview.isError).toBe(true);
    const apply = await h.callTool("ast_edit", { op: "apply", pattern: "x" });
    expect(apply.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("reports a clean install hint when ast-grep is missing (code 127)", async () => {
    const { h } = await loadWith({ stdout: "", stderr: "sg: command not found", code: 127 });
    const result = await h.callTool("ast_edit", { op: "search", pattern: "x" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("ast-grep not found");
    expect(result.content[0]?.text).toContain("install it");
  });

  it("surfaces other ast-grep failures with the exit code and stderr", async () => {
    const { h } = await loadWith({ stdout: "", stderr: "invalid pattern", code: 2 });
    const result = await h.callTool("ast_edit", { op: "search", pattern: "((" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("ast-grep exited 2");
    expect(result.content[0]?.text).toContain("invalid pattern");
  });
});

const binaryName = platform() === "win32" ? "ast-grep.exe" : "ast-grep";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "sypi-ast-resolve-"));
}

function fakeBlob(content: string): EmbeddedBlob {
  return {
    name: `ast-grep-${platform()}-${process.arch}-abc123`,
    arrayBuffer: () => new Blob([content]).arrayBuffer(),
  };
}

describe("resolveAstGrep", () => {
  it("prefers a PATH install over the vendored and embedded copies", async () => {
    const pathDir = tempDir();
    const onPath = join(pathDir, binaryName);
    writeFileSync(onPath, "path copy", { mode: 0o755 });
    const resolved = await resolveAstGrep({
      env: { PATH: pathDir, PATHEXT: ".EXE" },
      vendorDir: tempDir(),
      binDir: tempDir(),
      embedded: [fakeBlob("embedded copy")],
    });
    expect(resolved).toBe(onPath);
  });

  it("prefers the vendored copy over the embedded one when PATH has nothing", async () => {
    const vendorDir = tempDir();
    const vendored = join(vendorDir, binaryName);
    writeFileSync(vendored, "vendored copy", { mode: 0o755 });
    const resolved = await resolveAstGrep({
      env: { PATH: tempDir() },
      vendorDir,
      binDir: tempDir(),
      embedded: [fakeBlob("embedded copy")],
    });
    expect(resolved).toBe(vendored);
  });

  it("unpacks the embedded copy when PATH and the vendor tree have nothing", async () => {
    const binDir = tempDir();
    const deps = {
      env: { PATH: tempDir() },
      vendorDir: tempDir(),
      binDir,
      embedded: [fakeBlob("embedded copy")],
    };
    const resolved = await resolveAstGrep(deps);
    const unpacked = join(binDir, binaryName);
    expect(resolved).toBe(unpacked);
    expect(readFileSync(unpacked, "utf-8")).toBe("embedded copy");
    const executable = (statSync(unpacked).mode & 0o111) !== 0;
    expect(executable || platform() === "win32").toBe(true);
    // A later run finds the unpacked copy without any blob to extract.
    expect(await resolveAstGrep({ ...deps, embedded: [] })).toBe(unpacked);
  });

  it("skips non-executable, symlink, and hardlink PATH candidates", async () => {
    const pathDir = tempDir();
    const vendorDir = tempDir();
    const vendor = join(vendorDir, binaryName);
    writeFileSync(vendor, "vendor copy", { mode: 0o755 });

    writeFileSync(join(pathDir, binaryName), "not executable", { mode: 0o644 });
    expect(
      await resolveAstGrep({ env: { PATH: pathDir }, vendorDir, binDir: tempDir(), embedded: [] }),
    ).toBe(vendor);

    const symlinkPath = join(pathDir, `${binaryName}.link`);
    symlinkSync(vendor, symlinkPath);
    const linkedName = join(pathDir, binaryName);
    rmSync(linkedName, { force: true });
    symlinkSync(symlinkPath, linkedName);
    expect(
      await resolveAstGrep({ env: { PATH: pathDir }, vendorDir, binDir: tempDir(), embedded: [] }),
    ).toBe(vendor);

    rmSync(linkedName, { force: true });
    const hardTarget = join(pathDir, `${binaryName}.target`);
    writeFileSync(hardTarget, "hardlink target", { mode: 0o755 });
    linkSync(hardTarget, linkedName);
    expect(
      await resolveAstGrep({ env: { PATH: pathDir }, vendorDir, binDir: tempDir(), embedded: [] }),
    ).toBe(vendor);
  });

  it("rejects empty embedded bytes and empty cached files", async () => {
    const binDir = tempDir();
    const cached = join(binDir, binaryName);
    writeFileSync(cached, "");
    const deps = { env: { PATH: tempDir() }, vendorDir: tempDir(), binDir };
    expect(await resolveAstGrep(deps)).toBeUndefined();
    expect(await resolveAstGrep({ ...deps, embedded: [fakeBlob("")] })).toBeUndefined();
  });

  it("resolves nothing when no layer has a binary", async () => {
    const resolved = await resolveAstGrep({
      env: { PATH: tempDir() },
      vendorDir: tempDir(),
      binDir: tempDir(),
      embedded: [],
    });
    expect(resolved).toBeUndefined();
  });

  it("renders the remedy end to end when no layer has a binary", async () => {
    const h = createHarness();
    const empty = {
      env: { PATH: tempDir() },
      vendorDir: tempDir(),
      binDir: tempDir(),
      embedded: [] as EmbeddedBlob[],
    };
    await h.load((pi) => buildAstEdit({ run: sgRunner(pi, () => resolveAstGrep(empty)) })(pi));
    const result = await h.callTool("ast_edit", { op: "search", pattern: "x" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("ast-grep not found");
    expect(result.content[0]?.text).toContain("install it");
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

  it("reads project timeout overrides only after project trust", () => {
    const h = createHarness();
    writeProfile({ name: "personal", astEdit: { sgTimeoutMs: 5_000 } });
    const projectState = join(h.cwd, ".sypi");
    mkdirSync(projectState);
    writeFileSync(
      join(projectState, "profile.json"),
      JSON.stringify({ astEdit: { sgTimeoutMs: 7_000 } }),
    );
    expect(readAstEditConfig(h.cwd, false).sgTimeoutMs).toBe(5_000);
    expect(readAstEditConfig(h.cwd, true).sgTimeoutMs).toBe(7_000);
  });
});
