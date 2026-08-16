import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  boundToolResultText,
  boundToolResultDetails,
  condenseMcpToolResult,
  condenseOversizedToolResult,
  condenseToolResult,
  condenseWebToolResult,
  condenseMysqlToolResult,
  condenseSwaggerToolResult,
  createToolResultVirtualReadResolver,
  createToolResultSessionLedger,
  DEFAULT_TOOL_RESULT_LIMITS,
  estimateToolResultTokens,
  normalizeToolResultText,
  readToolResultLimits,
  toolResultTruncationNote,
  ToolResultReadCache,
  ToolResultStateStore,
  TOOL_RESULT_SPILL_TTL_MS,
} from "../src/core/tool-results.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "sypi-tool-results-"));
  roots.push(root);
  return root;
}

describe("tool-result profile limits", () => {
  it("authorizes virtual tool-result reads only from a trusted profile", () => {
    const root = tempRoot();
    const agentDir = join(root, "state");
    const cwd = join(root, "project");
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ toolresult: { virtualRead: true } }),
    );
    const store = new ToolResultStateStore(agentDir);
    const path = store.write("retained output");
    if (path === undefined) throw new Error("spill fixture unavailable");
    const id = path.slice(path.lastIndexOf("/") + 1, -4);

    expect(
      createToolResultVirtualReadResolver({ cwd, agentDir, projectTrusted: false }),
    ).toBeUndefined();
    const resolver = createToolResultVirtualReadResolver({ cwd, agentDir, projectTrusted: true });
    if (resolver === undefined) throw new Error("trusted resolver unavailable");
    expect(
      resolver({ path: `sypi://toolresult/${id}`, offset: undefined, limit: undefined }),
    ).toEqual({
      kind: "text",
      text: "retained output",
    });
    expect(
      resolver({ path: "sypi://toolresult/not-valid", offset: undefined, limit: undefined }),
    ).toEqual({
      kind: "schema-correction",
      message: "use sypi://toolresult/<12-hex-id>",
    });
  });

  it("pages virtual results with an exact next selector and range correction", () => {
    const root = tempRoot();
    const agentDir = join(root, "state");
    const cwd = join(root, "project");
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ toolresult: { virtualRead: true } }),
    );
    const store = new ToolResultStateStore(agentDir);
    const path = store.write(
      Array.from({ length: 405 }, (_unused, index) => `line ${index + 1}`).join("\n"),
    );
    if (path === undefined) throw new Error("spill fixture unavailable");
    const id = path.slice(path.lastIndexOf("/") + 1, -4);
    const virtualPath = `sypi://toolresult/${id}`;
    const resolver = createToolResultVirtualReadResolver({ cwd, agentDir, projectTrusted: true });
    if (resolver === undefined) throw new Error("trusted resolver unavailable");

    const first = resolver({ path: virtualPath, offset: undefined, limit: undefined });
    expect(first).toEqual({
      kind: "text",
      text: expect.stringContaining(`re-read ${virtualPath}:201-400`),
    });
    if (first?.kind !== "text") throw new Error("virtual page missing");
    expect(first.text).toContain("line 1");
    expect(first.text).toContain("line 200");
    expect(first.text).not.toContain("line 201");

    expect(resolver({ path: virtualPath, offset: 201, limit: 20 })).toEqual({
      kind: "text",
      text: expect.stringContaining(`re-read ${virtualPath}:221-240`),
    });
    expect(resolver({ path: virtualPath, offset: 0, limit: 20 })).toEqual({
      kind: "schema-correction",
      message: `use ${virtualPath}:1-405 with positive integer offset and limit`,
    });
  });

  it("bounds oversized virtual lines without losing their recovery selector", () => {
    const root = tempRoot();
    const agentDir = join(root, "state");
    const cwd = join(root, "project");
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ toolresult: { virtualRead: true } }),
    );
    const store = new ToolResultStateStore(agentDir);
    const path = store.write("x".repeat(20_000));
    if (path === undefined) throw new Error("spill fixture unavailable");
    const id = path.slice(path.lastIndexOf("/") + 1, -4);
    const virtualPath = `sypi://toolresult/${id}`;
    const resolver = createToolResultVirtualReadResolver({ cwd, agentDir, projectTrusted: true });
    if (resolver === undefined) throw new Error("trusted resolver unavailable");

    const result = resolver({ path: virtualPath, offset: undefined, limit: undefined });
    if (result?.kind !== "text") throw new Error("virtual page missing");
    expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(16 * 1024);
    expect(result.text).toContain(`re-read ${virtualPath}:1-1 with a narrower limit`);
  });

  it("accepts safe overrides and rejects invalid values", () => {
    const root = tempRoot();
    const agentDir = join(root, "state");
    const cwd = join(root, "project");
    const profileDir = join(agentDir, "profiles");
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(
      join(profileDir, "trusted.json"),
      JSON.stringify({ toolresult: { condenserMinTokens: 99, hardResultBytes: -1 } }),
    );
    const limits = readToolResultLimits({ cwd, agentDir, projectTrusted: false });
    expect(limits.condenserMinTokens).toBe(99);
    expect(limits.hardResultBytes).toBe(DEFAULT_TOOL_RESULT_LIMITS.hardResultBytes);
  });

  it("does not read project limits until project trust is explicit", () => {
    const root = tempRoot();
    const agentDir = join(root, "state");
    const cwd = join(root, "project");
    mkdirSync(join(cwd, ".sypi"), { recursive: true });
    writeFileSync(
      join(cwd, ".sypi", "profile.json"),
      JSON.stringify({ toolresult: { condenserMinTokens: 3 } }),
    );
    expect(readToolResultLimits({ cwd, agentDir, projectTrusted: false }).condenserMinTokens).toBe(
      DEFAULT_TOOL_RESULT_LIMITS.condenserMinTokens,
    );
    expect(readToolResultLimits({ cwd, agentDir, projectTrusted: true }).condenserMinTokens).toBe(
      3,
    );
  });
});

describe("tool-result bounds", () => {
  it("owns result bounding without a root duplicate", () => {
    expect(existsSync(join(ROOT, "core/bounder.ts"))).toBe(false);
    expect(existsSync(join(ROOT, "extensions/sypi-toolresult"))).toBe(false);
    expect(existsSync(join(ROOT, "packages/coding-agent/src/core/tool-results.ts"))).toBe(true);
  });

  it("normalizes terminal output and preserves its final rendered line", () => {
    const escape = String.fromCharCode(0x1b);
    expect(normalizeToolResultText(`${escape}[31mred${escape}[0m`, false)).toBe("red");
    expect(normalizeToolResultText("loading 10%\rloading 100%", false)).toBe("loading 100%");
    expect(normalizeToolResultText(" \n", false)).toBe("(no output)");
    expect(normalizeToolResultText("", true)).toBe("(no output - command failed)");
  });

  it("keeps UTF-8 valid and never exceeds byte budget", () => {
    const bounded = boundToolResultText("first 🙂".repeat(20), 39);
    expect(bounded.bounded).toBe(true);
    expect(Buffer.byteLength(bounded.text, "utf8")).toBeLessThanOrEqual(39);
    expect(bounded.text).not.toContain("\uFFFD");
    expect(estimateToolResultTokens("12345")).toBe(2);
  });

  it("replaces oversized structured details", () => {
    const bounded = boundToolResultDetails({ secret: "x".repeat(100) }, 16);
    expect(bounded.bounded).toBe(true);
    expect(bounded.details).toContain("structured details");
  });
});

describe("tool-result condensation", () => {
  it("summarizes oversized grep output to deterministic per-file counts", () => {
    const text = Array.from({ length: 300 }, (_unused, index) =>
      index % 3 === 0 ? `src/a.ts:${index}:match` : `src/b.ts:${index}:match`,
    ).join("\n");
    const result = condenseToolResult("grep", text, false, DEFAULT_TOOL_RESULT_LIMITS);
    expect(result).toMatchObject({ lossy: true });
    expect(result?.text).toBe(
      "300 matches across 2 files:\nsrc/b.ts — 200 matches\nsrc/a.ts — 100 matches",
    );
    expect(result?.notes).toEqual(["300 grep matches summarized to per-file counts"]);
  });

  it("leaves small and non-search output unchanged", () => {
    expect(
      condenseToolResult("grep", "src/a.ts:1:match", false, DEFAULT_TOOL_RESULT_LIMITS),
    ).toBeUndefined();
    expect(
      condenseToolResult("bash", "x".repeat(5000), false, DEFAULT_TOOL_RESULT_LIMITS),
    ).toBeUndefined();
  });

  it("does not summarize errors and accepts colon-containing paths", () => {
    const output = "C:\\repo\\a.ts:10:match\nC:\\repo\\a.ts:11:match\n".repeat(100);
    expect(condenseToolResult("grep", output, true, DEFAULT_TOOL_RESULT_LIMITS)).toBeUndefined();
    expect(condenseToolResult("grep", output, false, DEFAULT_TOOL_RESULT_LIMITS)?.text).toContain(
      "C:\\repo\\a.ts — 200 matches",
    );
  });

  it("caps distinct files while retaining the total", () => {
    const output = Array.from(
      { length: 150 },
      (_unused, index) => `src/file-${index.toString().padStart(3, "0")}.ts:1:match`,
    ).join("\n");
    const result = condenseToolResult("grep", output, false, {
      ...DEFAULT_TOOL_RESULT_LIMITS,
      searchMinTokens: 1,
    });
    expect(result?.text).toContain("150 matches across 150 files");
    expect(result?.text).toContain("50 more files omitted");
    expect(result?.text).not.toContain("file-149");
  });

  it("formats an actionable recovery note", () => {
    const note = toolResultTruncationNote("a\nb\nc", "a", ["2 lines elided"], "/tmp/result.txt");
    expect(note).toContain("kept 1 of 3 lines");
    expect(note).toContain("full output: /tmp/result.txt");
  });

  it("keeps head, tail, and failure signals for oversized non-read output", () => {
    const text = Array.from({ length: 800 }, (_unused, index) =>
      index === 400 ? "fatal: useful signal" : `line ${index} ${"x".repeat(16)}`,
    ).join("\n");
    const result = condenseOversizedToolResult("bash", text);
    expect(result).toMatchObject({ lossy: true });
    expect(result?.text).toContain("line 0");
    expect(result?.text).toContain("fatal: useful signal");
    expect(result?.text).toContain("line 799");
    expect(result?.notes).toEqual(["739 of 800 lines elided"]);
    expect(condenseOversizedToolResult("read", text)).toBeUndefined();
  });

  it("normalizes oversized web whitespace without a lossy recovery note", () => {
    const text = `${"useful content  \n\n\n".repeat(400)}done  `;
    const result = condenseWebToolResult("web", text, DEFAULT_TOOL_RESULT_LIMITS);
    expect(result).toEqual({
      text: `${"useful content\n\n".repeat(400)}done`,
      lossy: false,
      notes: [],
    });
    expect(
      condenseWebToolResult("web", "short\n\n\ntext", DEFAULT_TOOL_RESULT_LIMITS),
    ).toBeUndefined();
  });

  it("keeps schema and configured leading rows from an oversized MySQL result", () => {
    const text = JSON.stringify({
      fields: ["id"],
      rows: Array.from({ length: 30 }, (_unused, id) => ({ id, padding: "x".repeat(120) })),
    });
    const result = condenseMysqlToolResult("mysql", text, {
      ...DEFAULT_TOOL_RESULT_LIMITS,
      condenserMinTokens: 1,
      mysqlKeepRows: 2,
    });
    expect(result).toMatchObject({ lossy: true });
    expect(result?.text).toContain('"rowCount": 30');
    expect(result?.text).toContain('"_elided": "28 of 30 rows elided"');
    expect(result?.notes).toEqual(["mysql result trimmed to first 2 of 30 rows"]);
  });

  it("prunes MCP envelope noise and oversized JSON leaves", () => {
    const text = JSON.stringify({
      _meta: { trace: "x".repeat(500) },
      items: Array.from({ length: 40 }, (_unused, id) => ({ id, blob: "z".repeat(600) })),
    });
    const result = condenseMcpToolResult("mcp", text, {
      ...DEFAULT_TOOL_RESULT_LIMITS,
      condenserMinTokens: 1,
    });
    expect(result).toMatchObject({ lossy: true });
    expect(result?.text).not.toContain("trace");
    expect(result?.text).toContain("chars elided");
    expect(result?.text).toContain("more items elided");
    expect(result?.notes).toEqual(["MCP result trimmed to signal-bearing fields"]);
  });

  it("collapses long MCP text while declining small and non-MCP results", () => {
    const text = Array.from({ length: 120 }, (_unused, index) => `line ${index}`).join("\n");
    const limits = { ...DEFAULT_TOOL_RESULT_LIMITS, condenserMinTokens: 1 };
    const result = condenseMcpToolResult("mcp__filesystem__list", text, limits);
    expect(result?.text).toContain("line 0");
    expect(result?.text).toContain("line 119");
    expect(result?.notes).toEqual(["90 of 120 MCP output lines elided"]);
    expect(condenseMcpToolResult("mcp", "small", limits)).toBeUndefined();
    expect(condenseMcpToolResult("bash", text, limits)).toBeUndefined();
  });

  it("reduces an oversized OpenAPI result to its endpoint list", () => {
    const text = JSON.stringify({
      paths: {
        "/pets": { get: { summary: "List pets" }, parameters: [{ name: "ignored" }] },
        "/pets/{id}": { delete: { operationId: "deletePet" } },
      },
      padding: "x".repeat(1000),
    });
    const result = condenseSwaggerToolResult("swagger", text, {
      ...DEFAULT_TOOL_RESULT_LIMITS,
      condenserMinTokens: 1,
    });
    expect(result?.text).toBe(
      "OpenAPI endpoints (2):\nGET /pets — List pets\nDELETE /pets/{id} — deletePet",
    );
    expect(result?.notes).toEqual(["swagger spec condensed to 2 endpoints"]);
  });
});

describe("tool-result read cache", () => {
  it("resolves a read path once per cache lookup", () => {
    const cache = new ToolResultReadCache();
    let pathReads = 0;
    const input: Readonly<Record<string, unknown>> = {};
    Object.defineProperty(input, "path", {
      get: () => {
        pathReads += 1;
        return "a.ts";
      },
    });

    expect(cache.apply({ toolName: "read", isError: false, text: "body", input })).toBeUndefined();
    expect(pathReads).toBe(1);
    expect(cache.apply({ toolName: "read", isError: false, text: "body", input })).toContain(
      "unchanged since an earlier read",
    );
    expect(pathReads).toBe(2);
  });

  it("stubs only unchanged reads of the same path", () => {
    const cache = new ToolResultReadCache();
    const read = (path: string, text: string): string | undefined =>
      cache.apply({ toolName: "read", isError: false, text, input: { path } });

    expect(read("a.ts", "one\ntwo\n")).toBeUndefined();
    expect(read("b.ts", "one\ntwo\n")).toBeUndefined();
    expect(read("a.ts", "one\ntwo\n")).toBe(
      "(read: a.ts unchanged since an earlier read this session - reuse that content, or read a line range for a fresh copy)",
    );
    expect(read("a.ts", "one\ntwo\nthree\n")).toBeUndefined();
    expect(read("a.ts", "one\ntwo\nthree\n")).toContain("unchanged since an earlier read");
  });

  it("accepts file_path, ignores failures, and clears with its session", () => {
    const cache = new ToolResultReadCache();
    const aliased = {
      toolName: "read",
      isError: false,
      text: "body",
      input: { file_path: "a.ts" },
    };
    expect(cache.matches(aliased)).toBe(true);
    expect(cache.apply(aliased)).toBeUndefined();
    expect(cache.apply(aliased)).toContain("unchanged since an earlier read");

    const failed = { ...aliased, isError: true, input: { path: "failed.ts" } };
    expect(cache.matches(failed)).toBe(false);
    expect(cache.apply(failed)).toBeUndefined();
    expect(cache.apply({ ...failed, isError: false })).toBeUndefined();

    cache.clear();
    expect(cache.apply(aliased)).toBeUndefined();
  });
});

describe("tool-result private state", () => {
  it("writes content-addressed owner-only files below agent state", () => {
    const root = tempRoot();
    const store = new ToolResultStateStore(join(root, "state"));
    const path = store.write("secret payload");
    expect(path).toBeDefined();
    expect(path?.startsWith(store.directory)).toBe(true);
    expect(readFileSync(path ?? "", "utf8")).toBe("secret payload");
    expect(statSync(path ?? "").mode & 0o777).toBe(0o600);
    expect(statSync(store.directory).mode & 0o777).toBe(0o700);
  });

  it("prunes only expired regular spill files at injected time", () => {
    const root = tempRoot();
    const store = new ToolResultStateStore(join(root, "state"));
    mkdirSync(join(store.directory, "directory.txt"), { recursive: true });
    const stale = join(store.directory, "stale.txt");
    const fresh = join(store.directory, "fresh.txt");
    const unrelated = join(store.directory, "stale.log");
    writeFileSync(stale, "stale");
    writeFileSync(fresh, "fresh");
    writeFileSync(unrelated, "unrelated");
    const now = 2_000_000_000_000;
    const expired = new Date(now - TOOL_RESULT_SPILL_TTL_MS - 1);
    utimesSync(stale, expired, expired);
    utimesSync(fresh, new Date(now), new Date(now));
    utimesSync(unrelated, expired, expired);
    utimesSync(join(store.directory, "directory.txt"), expired, expired);

    store.prune(now);

    expect(existsSync(stale)).toBe(false);
    expect(readFileSync(fresh, "utf8")).toBe("fresh");
    expect(readFileSync(unrelated, "utf8")).toBe("unrelated");
    expect(lstatSync(join(store.directory, "directory.txt")).isDirectory()).toBe(true);
  });

  it("does not unlink expired spill symlinks or symlinked directories", () => {
    const root = tempRoot();
    const store = new ToolResultStateStore(join(root, "state"));
    mkdirSync(store.directory, { recursive: true });
    const outside = join(root, "outside");
    const outsideFile = join(outside, "stale.txt");
    mkdirSync(outside);
    writeFileSync(outsideFile, "outside");
    const linkedFile = join(store.directory, "linked.txt");
    symlinkSync(outsideFile, linkedFile);
    const now = 2_000_000_000_000;
    const expired = new Date(now - TOOL_RESULT_SPILL_TTL_MS - 1);
    utimesSync(outsideFile, expired, expired);

    store.prune(now);

    expect(lstatSync(linkedFile).isSymbolicLink()).toBe(true);
    expect(readFileSync(outsideFile, "utf8")).toBe("outside");

    const linkedDirectory = join(root, "linked-directory");
    const nestedStale = join(linkedDirectory, "stale.txt");
    mkdirSync(linkedDirectory);
    writeFileSync(nestedStale, "outside directory");
    utimesSync(nestedStale, expired, expired);
    rmSync(store.directory, { recursive: true, force: true });
    symlinkSync(linkedDirectory, store.directory);

    const replacement = new ToolResultStateStore(join(root, "state"));
    replacement.prune(now);

    expect(readFileSync(nestedStale, "utf8")).toBe("outside directory");
  });
});

describe("tool-result session ledger", () => {
  it("retains only per-session accounting copies", () => {
    const ledger = createToolResultSessionLedger();
    ledger.record({ toolName: "bash", originalTokens: 10, finalTokens: 2, lossy: true });
    const snapshot = ledger.snapshot();
    expect(snapshot).toEqual([
      { toolName: "bash", originalTokens: 10, finalTokens: 2, lossy: true },
    ]);
    ledger.clear();
    expect(ledger.snapshot()).toEqual([]);
  });
});
