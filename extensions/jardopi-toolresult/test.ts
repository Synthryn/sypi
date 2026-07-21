/**
 * jardopi-toolresult tests — the pure pieces (tokenizer preflight, ANSI scrub,
 * unfold round-trip, hygiene transforms, the condense pass) and the
 * `tool_result` hook + `unfold` tool wired through the harness.
 *
 * Control bytes are built from char codes so no literal control character sits
 * in this source (glyph gate + no-control-char lint), matching jardopi-inclean.
 */
import { describe, expect, it } from "vitest";
import { createHarness } from "../../test/harness.ts";
import { hasControl, stripControl } from "./ansi.ts";
import { mcpTrim, mysqlCondense, swaggerCondense, webCondense } from "./condensers.ts";
import { EMPTY_SENTINEL, emptySentinel, oversizedDump, searchCondense } from "./hygiene.ts";
import { readCache, resetReadLedger } from "./readcache.ts";
import { condense } from "./registry.ts";
import type { TransformState } from "./registry.ts";
import { fileSkeleton, outlineSource } from "./skeleton.ts";
import { estimateTokens, OVERSIZED_TOKENS, sizeText } from "./tokenizer.ts";
import { INDEX_MIN_CHARS, indexOriginal, resetIndex, searchIndexed } from "./fts.ts";
import {
  exportOriginal,
  hasUnfoldMarker,
  retrieveOriginal,
  sliceLines,
  stashOriginal,
  stubPointer,
} from "./unfold.ts";
import toolresult from "./index.ts";

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const CR = String.fromCharCode(0x0d);

function makeState(
  text: string,
  opts?: { toolName?: string; isError?: boolean; input?: Record<string, unknown> },
): TransformState {
  return {
    toolName: opts?.toolName ?? "bash",
    isError: opts?.isError ?? false,
    text,
    tokens: estimateTokens(text),
    input: opts?.input ?? {},
  };
}

/** A realistic multi-def TS file: 2 imports + `defs` functions of `body` lines each. */
function tsFile(defs: number, body: number): string {
  const lines: string[] = [
    'import { foo } from "./foo.ts";',
    'import type { Bar } from "./bar.ts";',
    "",
  ];
  for (let d = 0; d < defs; d += 1) {
    lines.push(`export function fn${d}(a: number, b: string): number {`);
    for (let i = 0; i < body; i += 1)
      lines.push(`  const v${i} = a + ${i}; // work { not a real brace }`);
    lines.push("  return a;");
    lines.push("}");
    lines.push("");
  }
  return lines.join("\n");
}

/** A grep-style dump of `n` `path:line:match` lines across a few files. */
function grepDump(n: number): string {
  const files = ["src/a.ts", "src/b.ts", "lib/c.ts"];
  const lines: string[] = [];
  for (let i = 0; i < n; i += 1) {
    lines.push(`${files[i % files.length]}:${i}:  const x = doThing(${i});`);
  }
  return lines.join("\n");
}

/** A plain multi-line dump of `n` lines. */
function bigDump(n: number): string {
  const lines: string[] = [];
  for (let i = 0; i < n; i += 1) {
    lines.push(`line ${i} ${"payload ".repeat(8)}`);
  }
  return lines.join("\n");
}

describe("tokenizer preflight", () => {
  it("estimates ~chars/4 and is zero for empty", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("a".repeat(400))).toBe(100);
  });

  it("flags an over-budget result and clears a small one", () => {
    expect(sizeText("small").overBudget).toBe(false);
    const big = sizeText("x".repeat((OVERSIZED_TOKENS + 100) * 4));
    expect(big.overBudget).toBe(true);
    expect(big.tokens).toBeGreaterThan(OVERSIZED_TOKENS);
  });
});

describe("ANSI / progress-noise scrub", () => {
  it("strips SGR colour sequences and OSC titles", () => {
    const colored = `${ESC}[31mred${ESC}[0m ${ESC}]0;title${BEL}tail`;
    expect(stripControl(colored)).toBe("red tail");
  });

  it("collapses a carriage-return progress redraw to its final state", () => {
    const progress = `10%${CR}50%${CR}100% done`;
    expect(stripControl(progress)).toBe("100% done");
  });

  it("folds CRLF and is idempotent on clean text", () => {
    expect(stripControl(`a${CR}\nb`)).toBe("a\nb");
    const once = stripControl(`${ESC}[32mx${ESC}[0m`);
    expect(stripControl(once)).toBe(once);
    expect(hasControl("plain")).toBe(false);
  });
});

describe("unfold store round-trip", () => {
  it("stashes an original and retrieves it by stub id", () => {
    createHarness(); // sets a temp PI_CODING_AGENT_DIR for the L3 store
    const original = "the full original output\nwith several lines\n".repeat(50);
    const { stubId, path } = stashOriginal(original);
    expect(stubId).toMatch(/^[0-9a-f]{12}$/);
    expect(path).toContain("toolresult");
    expect(retrieveOriginal(stubId)).toBe(original);
  });

  it("returns undefined for an unknown or malformed id", () => {
    createHarness();
    expect(retrieveOriginal("000000000000")).toBeUndefined();
    expect(retrieveOriginal("../etc/passwd")).toBeUndefined();
    expect(retrieveOriginal("nothex")).toBeUndefined();
  });

  it("marker names the id and how to reverse", () => {
    const marker = stubPointer("abc123def456", "820 lines elided");
    expect(marker).toContain('id:"abc123def456"');
    expect(marker).toContain("820 lines elided");
    expect(marker).toContain("unfold");
  });
});

describe("hygiene transforms", () => {
  it("empty output becomes an explicit sentinel (Silent-success, tightly scoped)", () => {
    expect(emptySentinel.match(makeState("   \n  "))).toBe(true);
    expect(emptySentinel.run(makeState("   "))?.text).toBe(EMPTY_SENTINEL);
    // Never fires on real output, so git log / grep / cat are never blinded.
    expect(emptySentinel.match(makeState("commit abc\ncommit def"))).toBe(false);
    expect(emptySentinel.run(makeState("", { isError: true }))?.text).toContain("failed");
  });

  it("grep summarizes to per-file counts and is lossy", () => {
    const dump = grepDump(300);
    const state = makeState(dump, { toolName: "grep" });
    expect(searchCondense.match(state)).toBe(true);
    const result = searchCondense.run(state);
    expect(result?.lossy).toBe(true);
    expect(result?.text).toContain("matches across 3 files");
    // Format pin (T-292): jardopi-tools' grep card re-parses this leading
    // summary line for its counts (content contract — L1 bars an import).
    expect(result?.text).toMatch(/^\d+ matches across \d+ files?:/);
    expect(result?.text).toContain("src/a.ts");
    // condensed far below the original
    expect(result === undefined ? dump.length : result.text.length).toBeLessThan(dump.length);
  });

  it("grep leaves a small result alone and defers non-search shapes", () => {
    expect(searchCondense.match(makeState("a.ts:1:x", { toolName: "grep" }))).toBe(false);
    const prose = makeState(`${"a plain sentence with no colon prefix\n".repeat(200)}`, {
      toolName: "grep",
    });
    expect(searchCondense.run(prose)).toBeUndefined();
  });

  it("oversized dump keeps head, tail, and surfaced error lines with an elision count", () => {
    const lines = bigDump(200);
    const withError = `${lines}\nFATAL: the build exploded on token 7`;
    const state = makeState(withError);
    expect(oversizedDump.match(state)).toBe(true);
    const result = oversizedDump.run(state);
    expect(result?.lossy).toBe(true);
    expect(result?.text).toContain("line 0 ");
    expect(result?.text).toContain("lines elided");
    expect(result?.text).toContain("FATAL: the build exploded");
    expect(result === undefined ? 0 : result.text.length).toBeLessThan(withError.length);
  });
});

describe("condense pass", () => {
  it("threads transforms and reports lossy + notes", () => {
    const outcome = condense({ toolName: "bash", isError: false, text: bigDump(200) });
    expect(outcome.changed).toBe(true);
    expect(outcome.lossy).toBe(true);
    expect(outcome.notes.length).toBeGreaterThan(0);
  });

  it("is a no-op on a small clean result", () => {
    const outcome = condense({ toolName: "bash", isError: false, text: "all good" });
    expect(outcome.changed).toBe(false);
    expect(outcome.lossy).toBe(false);
  });

  it("scrubs ANSI without marking lossy", () => {
    const outcome = condense({
      toolName: "bash",
      isError: false,
      text: `${ESC}[31mred${ESC}[0m output`,
    });
    expect(outcome.text).toBe("red output");
    expect(outcome.lossy).toBe(false);
  });

  it("refuses to re-condense a result already carrying an unfold marker", () => {
    // Same oversized payload, once bare and once already marked. Bare → condensed;
    // marked → left verbatim so a later pass can't stash a duplicate or clobber the
    // existing id.
    const bare = bigDump(200);
    expect(condense({ toolName: "bash", isError: false, text: bare }).changed).toBe(true);
    const marked = `${bare}\n${stubPointer("abc123def456", "820 lines elided")}`;
    expect(hasUnfoldMarker(marked)).toBe(true);
    const outcome = condense({ toolName: "bash", isError: false, text: marked });
    expect(outcome.changed).toBe(false);
    expect(outcome.lossy).toBe(false);
    expect(outcome.text).toBe(marked);
  });
});

async function runResult(
  h: ReturnType<typeof createHarness>,
  opts: { toolName: string; text: string; isError?: boolean; input?: Record<string, unknown> },
): Promise<string> {
  const result = await h.emitToolResult({
    toolName: opts.toolName,
    toolCallId: "call-1",
    input: opts.input ?? {},
    content: [{ type: "text", text: opts.text }],
    isError: opts.isError ?? false,
  });
  return result.content[0]?.text ?? "";
}

describe("tool_result hook + unfold tool", () => {
  it("empty output → sentinel, no unfold marker", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const text = await runResult(h, { toolName: "bash", text: "   " });
    expect(text).toBe(EMPTY_SENTINEL);
    expect(text).not.toContain("[jardopi:");
  });

  it("passes a small clean result through untouched", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const text = await runResult(h, { toolName: "bash", text: "hello world" });
    expect(text).toBe("hello world");
  });

  it("scrubs ANSI in a bash result without stashing", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const text = await runResult(h, { toolName: "bash", text: `${ESC}[32mbuilt${ESC}[0m ok` });
    expect(text).toBe("built ok");
    expect(text).not.toContain("[jardopi:");
  });

  it("condenses an oversized result and unfold restores the exact original", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const original = bigDump(200);
    const text = await runResult(h, { toolName: "bash", text: original });
    expect(text).toContain("lines elided");
    expect(text).toContain("[jardopi:");
    const id = /id:"([0-9a-f]{12})"/.exec(text)?.[1];
    expect(id).toBeDefined();
    const restored = await h.callTool("unfold", { op: "retrieve", id });
    expect(restored.content[0]?.text).toBe(original);
    expect(restored.isError).not.toBe(true);
  });

  it("summarizes a grep dump and unfold restores it", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const original = grepDump(300);
    const text = await runResult(h, { toolName: "grep", text: original });
    expect(text).toContain("matches across");
    const id = /id:"([0-9a-f]{12})"/.exec(text)?.[1];
    const restored = await h.callTool("unfold", { op: "retrieve", id });
    expect(restored.content[0]?.text).toBe(original);
  });

  it("unfold results are exempt from the condense pass (T-293)", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const original = bigDump(200); // well over OVERSIZED_TOKENS
    // Condense an oversized result, then restore it via the unfold tool…
    const condensed = await runResult(h, { toolName: "bash", text: original });
    const id = /id:"([0-9a-f]{12})"/.exec(condensed)?.[1];
    expect(id).toBeDefined();
    const restored = await h.callTool("unfold", { op: "retrieve", id });
    expect(restored.content[0]?.text).toBe(original);
    // …and the unfold result flowing back through the hook stays the full
    // original — never a fresh stub.
    const rendered = await runResult(h, { toolName: "unfold", text: original });
    expect(rendered).toBe(original);
    expect(rendered).not.toContain("lines elided");
  });

  it("any uncovered tool over the oversize threshold still collapses (generic fallback, T-305)", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const text = await runResult(h, { toolName: "some_uncovered_tool", text: bigDump(200) });
    expect(text).toContain("lines elided");
    expect(text).toContain("[jardopi:");
  });

  it("unfold reports a miss for an unknown id", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const miss = await h.callTool("unfold", { op: "retrieve", id: "000000000000" });
    expect(miss.isError).toBe(true);
    expect(miss.content[0]?.text).toContain("no stashed original");
  });
});

describe("file-skeleton transform", () => {
  it("outlines imports and signatures with file-coordinate line ranges", () => {
    const src = tsFile(3, 2);
    const outline = outlineSource(src, 1);
    expect(outline.imports).toHaveLength(2);
    expect(outline.defs).toHaveLength(3);
    const first = outline.defs[0];
    expect(first?.signature).toContain("export function fn0");
    expect(first?.line).toBe(4); // 2 imports + 1 blank precede it
    expect(first?.endLine ?? 0).toBeGreaterThan(first?.line ?? 0);
    // baseLine (a read offset) shifts every range into real file coordinates.
    expect(outlineSource(src, 100).defs[0]?.line).toBe(103);
  });

  it("spans a brace-less multi-line declaration to its terminating `;`", () => {
    const src = [
      "type Foo =", // file line 1
      "  | Alpha", // 2
      "  | Beta;", // 3 — statement ends here
      "", // 4
      "const f = () => 1;", // 5 — single-line brace-less
    ].join("\n");
    const outline = outlineSource(src, 1);
    const foo = outline.defs.find((d) => d.signature.startsWith("type Foo"));
    expect(foo?.line).toBe(1);
    expect(foo?.endLine).toBe(3); // was L1-L1 before the fix; now spans the union
    const fn = outline.defs.find((d) => d.signature.startsWith("const f"));
    expect(fn?.line).toBe(5);
    expect(fn?.endLine).toBe(5); // single-line brace-less stays put, doesn't run away
  });

  it("collapses a large TS read to a smaller lossy skeleton, deferring small/non-TS", () => {
    const src = tsFile(30, 18); // > 600 lines
    const state = makeState(src, { toolName: "read", input: { path: "big.ts" } });
    expect(fileSkeleton.match(state)).toBe(true);
    const result = fileSkeleton.run(state);
    expect(result?.lossy).toBe(true);
    expect(result?.text).toContain("skeleton");
    expect(result?.text).toContain("export function fn0");
    expect(result?.text.length ?? src.length).toBeLessThan(src.length);
    // a comment brace `{ not a real brace }` must not extend a span past the `}`.
    expect(result?.text).toContain("export function fn29");
    // gates: non-TS path and a small TS file both decline.
    expect(
      fileSkeleton.match(makeState(src, { toolName: "read", input: { path: "data.txt" } })),
    ).toBe(false);
    expect(
      fileSkeleton.match(
        makeState(tsFile(2, 2), { toolName: "read", input: { path: "small.ts" } }),
      ),
    ).toBe(false);
  });
});

describe("read-cache transform", () => {
  it("stubs an unchanged re-read and re-expands a changed file", () => {
    resetReadLedger();
    const content = "alpha\nbeta\ngamma\n";
    const read = (text: string): TransformState =>
      makeState(text, { toolName: "read", input: { path: "f.ts" } });
    expect(readCache.run(read(content))).toBeUndefined(); // first sighting → pass through
    const stub = readCache.run(read(content)); // identical re-read → stub
    expect(stub?.lossy).toBe(true);
    expect(stub?.text).toContain("unchanged since an earlier read");
    const changed = `${content}delta\n`;
    expect(readCache.run(read(changed))).toBeUndefined(); // changed → re-expand
    expect(readCache.run(read(changed))?.text).toContain("unchanged"); // now itself cached
  });

  it("does not fire without a path, on an error read, or on a non-read tool", () => {
    resetReadLedger();
    expect(readCache.match(makeState("x", { toolName: "read" }))).toBe(false);
    expect(
      readCache.match(makeState("x", { toolName: "read", isError: true, input: { path: "f" } })),
    ).toBe(false);
    expect(readCache.match(makeState("x", { toolName: "bash", input: { path: "f" } }))).toBe(false);
  });
});

describe("per-tool condensers", () => {
  it("mcpTrim drops envelope-noise keys and caps oversized leaves", () => {
    const payload = JSON.stringify({
      _meta: { trace: "x".repeat(500) },
      items: Array.from({ length: 40 }, (_unused, i) => ({ id: i, blob: "z".repeat(600) })),
    });
    const state = makeState(payload, { toolName: "mcp__fs__list" });
    expect(mcpTrim.match(state)).toBe(true);
    const result = mcpTrim.run(state);
    expect(result?.lossy).toBe(true);
    expect(result?.text).not.toContain("trace"); // _meta dropped
    expect(result?.text).toContain("chars elided"); // oversized string leaf capped
    expect(result?.text).toContain("more items elided"); // long array capped
    expect(result?.text.length ?? payload.length).toBeLessThan(payload.length);
  });

  it("mcpTrim collapses a non-JSON MCP listing to head + tail (T-305)", () => {
    const listing = Array.from({ length: 120 }, (_unused, i) => `[DIR] project-folder-${i}`).join(
      "\n",
    );
    const state = makeState(listing, { toolName: "mcp__filesystem__list_directory" });
    expect(mcpTrim.match(state)).toBe(true);
    const result = mcpTrim.run(state);
    expect(result?.lossy).toBe(true);
    expect(result?.text).toContain("[DIR] project-folder-0"); // head kept
    expect(result?.text).toContain("[DIR] project-folder-119"); // tail kept
    expect(result?.text).toContain("lines elided");
    expect(result?.text.length ?? listing.length).toBeLessThan(listing.length);
  });

  it("mcpTrim leaves a small non-JSON MCP listing alone", () => {
    const small = Array.from({ length: 20 }, (_unused, i) => `[DIR] d${i}`).join("\n");
    expect(mcpTrim.match(makeState(small, { toolName: "mcp__filesystem__list_directory" }))).toBe(
      false,
    );
  });

  it("mysqlCondense keeps fields + first rows and elides the tail", () => {
    const rows = Array.from({ length: 200 }, (_unused, i) => ({ id: i, name: `u${i}` }));
    const payload = JSON.stringify({ fields: ["id", "name"], rowCount: 200, rows }, null, 2);
    const state = makeState(payload, { toolName: "mysql" });
    expect(mysqlCondense.match(state)).toBe(true);
    const result = mysqlCondense.run(state);
    expect(result?.text).toContain("rows elided");
    expect(result?.text).toContain('"id": 0'); // first row kept
    expect(result?.text).not.toContain('"u199"'); // tail row elided
  });

  it("swaggerCondense reduces an OpenAPI spec to an endpoint list", () => {
    const paths: Record<string, unknown> = {};
    for (let i = 0; i < 20; i += 1) {
      paths[`/resource${i}`] = {
        get: {
          summary: `Get resource ${i}`,
          responses: { "200": { description: "y".repeat(60) } },
        },
      };
    }
    const payload = JSON.stringify({ openapi: "3.0.0", info: { title: "API" }, paths }, null, 2);
    const state = makeState(payload, { toolName: "swagger" });
    expect(swaggerCondense.match(state)).toBe(true);
    const result = swaggerCondense.run(state);
    expect(result?.text).toContain("OpenAPI endpoints (20)");
    expect(result?.text).toContain("GET /resource0 — Get resource 0");
    expect(result?.text.length ?? payload.length).toBeLessThan(payload.length);
  });

  it("MCP-surfaced DB results fall to mcpTrim, not the exact-name condensers (boundary)", () => {
    const rows = Array.from({ length: 200 }, (_unused, i) => ({ id: i, name: `u${i}` }));
    const payload = JSON.stringify({ fields: ["id", "name"], rowCount: 200, rows });
    const state = makeState(payload, { toolName: "mcp__db__query" });
    // The exact-name mysql rule deliberately does not fire on an MCP tool name…
    expect(mysqlCondense.match(state)).toBe(false);
    // …mcpTrim claims it generically instead, so it is still condensed.
    expect(mcpTrim.match(state)).toBe(true);
    expect(mcpTrim.run(state)?.lossy).toBe(true);
  });

  it("webCondense collapses blank-line runs and trailing whitespace, losslessly", () => {
    const messy = "Title   \n\n\n\nBody\n\n\n\nEnd  ";
    const result = webCondense.run(makeState(messy, { toolName: "web" }));
    expect(result?.lossy).toBe(false);
    expect(result?.text).toBe("Title\n\nBody\n\nEnd");
  });
});

describe("file-skeleton + per-tool condensers through the hook + unfold", () => {
  it("a large TS read collapses to a skeleton and unfold restores the file", async () => {
    resetReadLedger();
    const h = createHarness();
    await h.load(toolresult);
    const original = tsFile(30, 18);
    const text = await runResult(h, {
      toolName: "read",
      text: original,
      input: { path: "big.ts" },
    });
    expect(text).toContain("skeleton");
    expect(text).toContain("export function fn0");
    expect(text).toContain("[jardopi:");
    expect(text.length).toBeLessThan(original.length);
    const id = /id:"([0-9a-f]{12})"/.exec(text)?.[1];
    expect(id).toBeDefined();
    const restored = await h.callTool("unfold", { op: "retrieve", id });
    expect(restored.content[0]?.text).toBe(original);
  });

  it("an unchanged re-read becomes a stub; a changed file re-expands", async () => {
    resetReadLedger();
    const h = createHarness();
    await h.load(toolresult);
    const content = "note one\nnote two\nnote three\n";
    const first = await runResult(h, {
      toolName: "read",
      text: content,
      input: { path: "notes.txt" },
    });
    expect(first).toBe(content); // first read passes through untouched
    const second = await runResult(h, {
      toolName: "read",
      text: content,
      input: { path: "notes.txt" },
    });
    expect(second).toContain("unchanged since an earlier read");
    expect(second).toContain("[jardopi:");
    const id = /id:"([0-9a-f]{12})"/.exec(second)?.[1];
    const restored = await h.callTool("unfold", { op: "retrieve", id });
    expect(restored.content[0]?.text).toBe(content);
    const changed = `${content}note four\n`;
    const third = await runResult(h, {
      toolName: "read",
      text: changed,
      input: { path: "notes.txt" },
    });
    expect(third).toBe(changed); // changed file re-expands in full
  });

  it("trims a verbose MCP result and unfold recovers the original", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const payload = JSON.stringify({
      _meta: { trace: "x".repeat(500) },
      items: Array.from({ length: 40 }, (_unused, i) => ({ id: i, blob: "z".repeat(600) })),
    });
    const text = await runResult(h, { toolName: "mcp__fs__search", text: payload, input: {} });
    expect(text).toContain("[jardopi:");
    expect(text).not.toContain("trace");
    expect(text.length).toBeLessThan(payload.length);
    const id = /id:"([0-9a-f]{12})"/.exec(text)?.[1];
    const restored = await h.callTool("unfold", { op: "retrieve", id });
    expect(restored.content[0]?.text).toBe(payload);
  });

  it("collapses a plain-text MCP listing through the hook and unfold restores it (T-305)", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const original = Array.from({ length: 120 }, (_unused, i) => `[DIR] project-folder-${i}`).join(
      "\n",
    );
    const text = await runResult(h, {
      toolName: "mcp__filesystem__list_directory",
      text: original,
    });
    expect(text).toContain("lines elided");
    expect(text).toContain("[jardopi:");
    expect(text.length).toBeLessThan(original.length);
    const id = /id:"([0-9a-f]{12})"/.exec(text)?.[1];
    const restored = await h.callTool("unfold", { op: "retrieve", id });
    expect(restored.content[0]?.text).toBe(original);
  });

  it("condenses a mysql dump and unfold recovers the original", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const rows = Array.from({ length: 200 }, (_unused, i) => ({ id: i, name: `user_${i}` }));
    const payload = JSON.stringify({ fields: ["id", "name"], rowCount: 200, rows }, null, 2);
    const text = await runResult(h, { toolName: "mysql", text: payload, input: {} });
    expect(text).toContain("rows elided");
    expect(text.length).toBeLessThan(payload.length);
    const id = /id:"([0-9a-f]{12})"/.exec(text)?.[1];
    const restored = await h.callTool("unfold", { op: "retrieve", id });
    expect(restored.content[0]?.text).toBe(payload);
  });
});

/** A huge multi-line dump (≥ INDEX_MIN_CHARS) with one unique needle line. */
function hugeWithNeedle(): string {
  const lines: string[] = [];
  for (let i = 0; i < 400; i += 1) {
    lines.push(
      i === 250 ? `NEEDLE unique marker at line ${i}` : `filler line ${i} ${"blah ".repeat(10)}`,
    );
  }
  return lines.join("\n");
}

describe("retrieval overflow index (T-323)", () => {
  it("indexes and searches lines, returning line numbers", () => {
    createHarness();
    resetIndex(); // reopen the DB against this test's temp home
    const original = hugeWithNeedle();
    expect(original.length).toBeGreaterThanOrEqual(INDEX_MIN_CHARS);
    const lineCount = indexOriginal("abcabcabcabc", original);
    expect(lineCount).toBe(400);
    const hits = searchIndexed("abcabcabcabc", "NEEDLE", 10);
    expect(hits).toBeDefined();
    expect(hits?.[0]?.lineno).toBe(251); // 1-based
    expect(hits?.[0]?.line).toContain("NEEDLE");
  });

  it("re-indexing the same stub is idempotent (content-addressed)", () => {
    createHarness();
    resetIndex();
    const original = hugeWithNeedle();
    expect(indexOriginal("ffffffffffff", original)).toBe(400);
    expect(indexOriginal("ffffffffffff", original)).toBe(400); // no duplicate rows
    const hits = searchIndexed("ffffffffffff", "NEEDLE", 10);
    expect(hits?.length).toBe(1);
  });

  it("sliceLines clamps a range and exportOriginal writes a file", () => {
    createHarness();
    const original = hugeWithNeedle();
    const { stubId } = stashOriginal(original);
    const slice = sliceLines(stubId, 251, 251);
    expect(slice?.text).toContain("NEEDLE");
    expect(slice?.total).toBe(400);
    // Out-of-range is clamped, never thrown.
    expect(sliceLines(stubId, 9000, 9999)?.from).toBe(400);
    const path = exportOriginal(stubId);
    expect(path).toBeDefined();
    expect(path?.endsWith(`${stubId}.txt`)).toBe(true);
  });
});

describe("retrieval-based overflow through the hook (T-323)", () => {
  it("indexes a genuinely huge result and search/get/export ops answer", async () => {
    const h = createHarness();
    resetIndex();
    await h.load(toolresult);
    const original = hugeWithNeedle();
    const text = await runResult(h, { toolName: "bash", text: original });
    expect(text).toContain("indexed");
    const id = /id:"([0-9a-f]{12})"/.exec(text)?.[1];
    expect(id).toBeDefined();

    const searched = await h.callTool("unfold", { op: "search", id, query: "NEEDLE" });
    expect(searched.isError).not.toBe(true);
    expect(searched.content[0]?.text).toContain("NEEDLE unique marker");
    expect(searched.content[0]?.text).toContain("> 251:"); // matched line flagged

    const got = await h.callTool("unfold", { op: "get", id, from: 251, to: 251 });
    expect(got.content[0]?.text).toContain("NEEDLE");

    const exported = await h.callTool("unfold", { op: "export", id });
    expect(exported.content[0]?.text).toContain("written to");

    // retrieve still restores the exact original.
    const restored = await h.callTool("unfold", { op: "retrieve", id });
    expect(restored.content[0]?.text).toBe(original);
  });

  it("opt-in by size: an oversized-but-small result gets a plain (non-indexed) pointer", async () => {
    const h = createHarness();
    resetIndex();
    await h.load(toolresult);
    const original = bigDump(200); // oversized yet under INDEX_MIN_CHARS
    expect(original.length).toBeLessThan(INDEX_MIN_CHARS);
    const text = await runResult(h, { toolName: "bash", text: original });
    expect(text).toContain("[jardopi:");
    expect(text).not.toContain("indexed");
  });

  it("search reports a clean miss when a query has no matches", async () => {
    const h = createHarness();
    resetIndex();
    await h.load(toolresult);
    const text = await runResult(h, { toolName: "bash", text: hugeWithNeedle() });
    const id = /id:"([0-9a-f]{12})"/.exec(text)?.[1];
    const searched = await h.callTool("unfold", { op: "search", id, query: "zzzznomatch" });
    expect(searched.isError).not.toBe(true);
    expect(searched.content[0]?.text).toContain("no matches");
  });
});
