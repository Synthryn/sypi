/**
 * sypi-toolresult tests: the pure pieces (tokenizer preflight, ANSI scrub,
 * spill store + truncation note, hygiene transforms, the condense pass) and the
 * `tool_result` hook wired through the harness. The extension registers no
 * tools, so there is no tool surface to exercise.
 *
 * Control bytes are built from char codes so no literal control character sits
 * in this source (glyph gate + no-control-char lint), matching sypi-inclean.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ToolResultReadCache } from "../../packages/coding-agent/src/core/tool-results.ts";
import { writeProfile } from "../../core/profile.ts";
import { createHarness } from "../../test/harness.ts";
import { hasControl, stripControl } from "./ansi.ts";
import {
  DEFAULT_TOOLRESULT_CONFIG,
  readToolresultConfig,
  type ToolresultConfig,
} from "./config.ts";
import { mcpTrim, mysqlCondense, swaggerCondense, webCondense } from "./condensers.ts";
import { EMPTY_SENTINEL, emptySentinel, oversizedDump, searchCondense } from "./hygiene.ts";
import { condense } from "./registry.ts";
import type { TransformState } from "./registry.ts";
import {
  existingSpillPath,
  hasTruncationNote,
  pruneSpills,
  resetSpillThrottle,
  SPILL_MIN_CHARS,
  SPILL_TTL_MS,
  spillOriginal,
  truncationNote,
} from "./spill.ts";
import { estimateTokens, OVERSIZED_TOKENS, sizeText } from "./tokenizer.ts";
import toolresult from "./index.ts";

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const CR = String.fromCharCode(0x0d);

function makeState(
  text: string,
  opts?: {
    toolName?: string;
    isError?: boolean;
    input?: Record<string, unknown>;
    limits?: ToolresultConfig;
  },
): TransformState {
  return {
    toolName: opts?.toolName ?? "bash",
    isError: opts?.isError ?? false,
    text,
    tokens: estimateTokens(text),
    input: opts?.input ?? {},
    limits: opts?.limits ?? DEFAULT_TOOLRESULT_CONFIG,
  };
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

/** A genuinely oversized dump (>= SPILL_MIN_CHARS), so a spill file is written. */
function hugeDump(): string {
  const lines: string[] = [];
  for (let i = 0; i < 400; i += 1) {
    lines.push(`filler line ${i} ${"blah ".repeat(10)}`);
  }
  const text = lines.join("\n");
  if (text.length < SPILL_MIN_CHARS) throw new Error("fixture is not oversized enough");
  return text;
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
    for (let i = 0; i < body; i += 1) lines.push(`  const v${i} = a + ${i};`);
    lines.push("  return a;");
    lines.push("}");
    lines.push("");
  }
  return lines.join("\n");
}

describe("tokenizer preflight", () => {
  it("is zero only for empty and grows with the text", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBeGreaterThan(0);
    expect(estimateTokens(tsFile(20, 4))).toBeGreaterThan(estimateTokens(tsFile(4, 4)));
  });

  it("flags an over-budget result and clears a small one", () => {
    expect(sizeText("small").overBudget).toBe(false);
    const big = sizeText(tsFile(200, 6));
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

describe("spill store", () => {
  it("writes the original verbatim to sypi state, outside any repo", () => {
    const h = createHarness();
    resetSpillThrottle();
    const original = hugeDump();
    const path = spillOriginal(original);
    expect(path).toBeDefined();
    expect(path?.startsWith(h.home)).toBe(true); // never the user's project
    expect(path).toContain("toolresult");
    expect(readFileSync(path ?? "", "utf8")).toBe(original);
  });

  it("is content-addressed, so the same original spills to the same path", () => {
    createHarness();
    resetSpillThrottle();
    const original = hugeDump();
    expect(spillOriginal(original)).toBe(spillOriginal(original));
    expect(spillOriginal(`${original}\nextra`)).not.toBe(spillOriginal(original));
  });

  it("prunes only expired regular spill files at the injected time", () => {
    const h = createHarness();
    const dir = join(h.home, "toolresult");
    mkdirSync(join(dir, "directory.txt"), { recursive: true });
    const stale = join(dir, "stale.txt");
    const fresh = join(dir, "fresh.txt");
    const unrelated = join(dir, "stale.log");
    writeFileSync(stale, "stale");
    writeFileSync(fresh, "fresh");
    writeFileSync(unrelated, "unrelated");
    const now = 2_000_000_000_000;
    const expired = new Date(now - SPILL_TTL_MS - 1);
    utimesSync(stale, expired, expired);
    utimesSync(fresh, new Date(now), new Date(now));
    utimesSync(unrelated, expired, expired);
    utimesSync(join(dir, "directory.txt"), expired, expired);

    resetSpillThrottle();
    pruneSpills(now);

    expect(existsSync(stale)).toBe(false);
    expect(readFileSync(fresh, "utf8")).toBe("fresh");
    expect(readFileSync(unrelated, "utf8")).toBe("unrelated");
    expect(lstatSync(join(dir, "directory.txt")).isDirectory()).toBe(true);
  });

  it("does not unlink an expired spill symlink", () => {
    const h = createHarness();
    const dir = join(h.home, "toolresult");
    mkdirSync(dir, { recursive: true });
    const target = join(h.home, "outside.txt");
    const link = join(dir, "linked.txt");
    writeFileSync(target, "outside");
    symlinkSync(target, link);
    const now = 2_000_000_000_000;
    const expired = new Date(now - SPILL_TTL_MS - 1);
    utimesSync(target, expired, expired);

    resetSpillThrottle();
    pruneSpills(now);

    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("outside");
  });

  it("refuses a symlinked spill directory", () => {
    const h = createHarness();
    const outside = join(h.home, "outside");
    const stale = join(outside, "stale.txt");
    mkdirSync(outside);
    writeFileSync(stale, "outside");
    const now = 2_000_000_000_000;
    const expired = new Date(now - SPILL_TTL_MS - 1);
    utimesSync(stale, expired, expired);
    symlinkSync(outside, join(h.home, "toolresult"));

    resetSpillThrottle();
    pruneSpills(now);

    expect(readFileSync(stale, "utf8")).toBe("outside");
    rmSync(join(h.home, "toolresult"));
  });
});

describe("truncation note", () => {
  it("names what happened, what survived, and the spill path to dig in", () => {
    createHarness();
    resetSpillThrottle();
    const original = hugeDump();
    const condensed = original.split("\n").slice(0, 40).join("\n");
    const note = truncationNote(original, condensed, ["360 of 400 lines elided"]);
    expect(note).toContain("360 of 400 lines elided");
    expect(note).toContain("kept 40 of 400 lines");
    expect(note).toMatch(/kept 40 of 400 lines, [\d.]+ [kM]?B of [\d.]+ [kM]?B/);
    expect(note).toContain("full output: ");
    expect(note).toContain("grep it or read a line range from that file");
    // The path it names is a real, readable file holding the whole original.
    const path = /full output: (\S+) -/.exec(note)?.[1];
    expect(path).toBeDefined();
    expect(readFileSync(path ?? "", "utf8")).toBe(original);
    // UX contract: lowercase, no trailing period.
    expect(note.endsWith(".]")).toBe(false);
  });

  it("names exact missing lines when preserved head and tail prove one gap", () => {
    createHarness();
    resetSpillThrottle();
    const original = hugeDump();
    const lines = original.split("\n");
    const condensed = [
      ...lines.slice(0, 40),
      `… ${lines.length - 60} lines elided …`,
      ...lines.slice(-20),
    ].join("\n");
    const note = truncationNote(original, condensed, [
      `${lines.length - 60} of ${lines.length} lines elided`,
    ]);
    const path = /re-read needed range: (\S+?):41-\d+/.exec(note)?.[1];
    expect(path).toBeDefined();
    expect(readFileSync(path ?? "", "utf8")).toBe(original);
  });

  it("does not invent one recovery range when surfaced lines split the gap", () => {
    createHarness();
    resetSpillThrottle();
    const original = hugeDump();
    const lines = original.split("\n");
    const condensed = [
      ...lines.slice(0, 40),
      "… error/warning lines from the elided region …",
      lines[120] ?? "",
      `… ${lines.length - 61} lines elided …`,
      ...lines.slice(-20),
    ].join("\n");
    const note = truncationNote(original, condensed, ["339 of 400 lines elided"]);
    expect(note).toContain("full output: ");
    expect(note).not.toContain("re-read needed range:");
  });

  it("points back at the command instead of spilling a merely-oversized result", () => {
    createHarness();
    resetSpillThrottle();
    const original = bigDump(200);
    expect(original.length).toBeLessThan(SPILL_MIN_CHARS);
    const note = truncationNote(original, "head", []);
    expect(note).toContain("output truncated");
    expect(note).toContain("re-run with a narrower range");
    expect(note).not.toContain("full output: ");
  });

  it("reuses the host's spill file rather than writing a second copy", () => {
    createHarness();
    resetSpillThrottle();
    const original = `${hugeDump()}\n\n[Showing lines 1-40 of 400. Full output: /tmp/pi-bash-abc123.log]`;
    const note = truncationNote(original, "head", ["360 of 400 lines elided"]);
    expect(note).toContain("full output: /tmp/pi-bash-abc123.log");
    expect(existingSpillPath(original)).toBe("/tmp/pi-bash-abc123.log");
    expect(existingSpillPath(hugeDump())).toBeUndefined();
  });

  it("recognizes its own note so the pass stays idempotent", () => {
    createHarness();
    resetSpillThrottle();
    expect(hasTruncationNote(truncationNote(bigDump(200), "head", ["x elided"]))).toBe(true);
    expect(hasTruncationNote("just some normal output\nwith lines")).toBe(false);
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
    // Format pin: sypi-tools' grep card re-parses this leading
    // summary line for its counts (content contract).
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

  it("exempts `read`, which Pi already caps and windows by range", () => {
    const src = tsFile(30, 18); // far over the oversize threshold
    expect(
      oversizedDump.match(makeState(src, { toolName: "read", input: { path: "big.ts" } })),
    ).toBe(false);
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

  it("leaves a large read alone: reads rely on Pi's native ranged read", () => {
    const src = tsFile(30, 18);
    const outcome = condense({
      toolName: "read",
      isError: false,
      text: src,
      input: { path: "big.ts" },
    });
    expect(outcome.changed).toBe(false);
    expect(outcome.text).toBe(src);
  });

  it("refuses to re-condense a result already carrying a truncation note", () => {
    createHarness();
    resetSpillThrottle();
    // Same oversized payload, once bare and once already noted. Bare → condensed;
    // noted → left verbatim so a later pass can't truncate a truncation or
    // restate the stats against the wrong original.
    const bare = bigDump(200);
    expect(condense({ toolName: "bash", isError: false, text: bare }).changed).toBe(true);
    const noted = `${bare}\n${truncationNote(bare, "head", ["820 lines elided"])}`;
    expect(hasTruncationNote(noted)).toBe(true);
    const outcome = condense({ toolName: "bash", isError: false, text: noted });
    expect(outcome.changed).toBe(false);
    expect(outcome.lossy).toBe(false);
    expect(outcome.text).toBe(noted);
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

describe("tool_result hook", () => {
  it("registers no tools: recovery is a file path, not a tool schema", async () => {
    const h = createHarness();
    await h.load(toolresult);
    expect(h.tools.size).toBe(0);
  });

  it("empty output → sentinel, no truncation note", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const text = await runResult(h, { toolName: "bash", text: "   " });
    expect(text).toBe(EMPTY_SENTINEL);
    expect(text).not.toContain("[sypi:");
  });

  it("passes a small clean result through untouched", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const text = await runResult(h, { toolName: "bash", text: "hello world" });
    expect(text).toBe("hello world");
  });

  it("honors toolresult thresholds from the profile", async () => {
    const h = createHarness();
    writeProfile({
      name: "personal",
      toolresult: { condenserMinTokens: 5, mysqlKeepRows: 2 },
    });
    await h.load(toolresult);
    const rows = Array.from({ length: 6 }, (_, i) => ({ id: i, name: `row-${i}-xxxxxxxxxx` }));
    const text = await runResult(h, {
      toolName: "mysql",
      text: JSON.stringify({ fields: ["id", "name"], rowCount: rows.length, rows }, null, 2),
    });
    // Default thresholds (400 tokens, 20 rows) would leave this tiny result
    // verbatim; the profile's lowered thresholds trim it to two rows.
    expect(text).toContain("4 of 6 rows elided");
    expect(text).toContain("row-1");
    expect(text).not.toContain("row-2-");
  });

  it("honors project limits only when trusted", () => {
    const h = createHarness();
    const dir = join(h.cwd, ".sypi");
    mkdirSync(dir);
    writeFileSync(join(dir, "profile.json"), JSON.stringify({ toolresult: { mysqlKeepRows: 2 } }));
    expect(readToolresultConfig(h.cwd, false).mysqlKeepRows).toBe(20);
    expect(readToolresultConfig(h.cwd, true).mysqlKeepRows).toBe(2);
  });

  it("scrubs ANSI in a bash result without noting a truncation", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const text = await runResult(h, { toolName: "bash", text: `${ESC}[32mbuilt${ESC}[0m ok` });
    expect(text).toBe("built ok");
    expect(text).not.toContain("[sypi:");
  });

  it("truncates an oversized result and says what survived and how to re-run", async () => {
    const h = createHarness();
    resetSpillThrottle();
    await h.load(toolresult);
    const original = bigDump(200); // oversized, under the spill threshold
    const text = await runResult(h, { toolName: "bash", text: original });
    expect(text).toContain("lines elided");
    expect(hasTruncationNote(text)).toBe(true);
    expect(text).toContain("re-run with a narrower range");
    expect(text.length).toBeLessThan(original.length);
  });

  it("spills a genuinely oversized result and names the file in the note", async () => {
    const h = createHarness();
    resetSpillThrottle();
    await h.load(toolresult);
    const original = hugeDump();
    const text = await runResult(h, { toolName: "bash", text: original });
    expect(hasTruncationNote(text)).toBe(true);
    const path = /re-read needed range: (\S+?):\d+-\d+/.exec(text)?.[1];
    expect(path).toBeDefined();
    expect(path?.startsWith(h.home)).toBe(true); // outside the user's repo
    expect(readFileSync(path ?? "", "utf8")).toBe(original);
    expect(text).toContain("re-read needed range:");
  });

  it("summarizes a grep dump with an actionable note", async () => {
    const h = createHarness();
    resetSpillThrottle();
    await h.load(toolresult);
    const original = grepDump(300);
    const text = await runResult(h, { toolName: "grep", text: original });
    expect(text).toContain("matches across");
    expect(text).toContain("grep matches summarized to per-file counts");
    expect(hasTruncationNote(text)).toBe(true);
  });

  it("any uncovered tool over the oversize threshold still collapses (generic fallback)", async () => {
    const h = createHarness();
    resetSpillThrottle();
    await h.load(toolresult);
    const text = await runResult(h, { toolName: "some_uncovered_tool", text: bigDump(200) });
    expect(text).toContain("lines elided");
    expect(hasTruncationNote(text)).toBe(true);
  });

  it("passes a large read through untouched, no skeleton and no truncation", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const original = tsFile(30, 18);
    const text = await runResult(h, {
      toolName: "read",
      text: original,
      input: { path: "big.ts" },
    });
    expect(text).toBe(original);
    expect(text).not.toContain("[sypi:");
  });
});

describe("read-cache compatibility", () => {
  it("stubs an unchanged re-read and re-expands a changed file", () => {
    const readCache = new ToolResultReadCache();
    const content = "alpha\nbeta\ngamma\n";
    const path = "f.ts";
    const read = (text: string) => ({
      toolName: "read",
      isError: false,
      text,
      input: { path },
    });
    expect(readCache.apply(read(content))).toBeUndefined();
    const stub = readCache.apply(read(content));
    expect(stub).toContain("unchanged since an earlier read");
    expect(stub).toContain("read a line range for a fresh copy");
    const changed = `${content}delta\n`;
    expect(readCache.apply(read(changed))).toBeUndefined();
    expect(readCache.apply(read(changed))).toContain("unchanged");
  });

  it("does not fire without a path, on an error read, or on a non-read tool", () => {
    const readCache = new ToolResultReadCache();
    expect(readCache.matches(makeState("x", { toolName: "read" }))).toBe(false);
    expect(
      readCache.matches(makeState("x", { toolName: "read", isError: true, input: { path: "f" } })),
    ).toBe(false);
    expect(readCache.matches(makeState("x", { toolName: "bash", input: { path: "f" } }))).toBe(
      false,
    );
  });

  it("leaves unchanged-read caching to the package final seam", async () => {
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
    expect(second).toBe(content);
    expect(second).not.toContain("[sypi:");
    const changed = `${content}note four\n`;
    const third = await runResult(h, {
      toolName: "read",
      text: changed,
      input: { path: "notes.txt" },
    });
    expect(third).toBe(changed);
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

  it("mcpTrim collapses a non-JSON MCP listing to head + tail", () => {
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

describe("per-tool condensers through the hook", () => {
  it("trims a verbose MCP result and notes the truncation", async () => {
    const h = createHarness();
    resetSpillThrottle();
    await h.load(toolresult);
    const payload = JSON.stringify({
      _meta: { trace: "x".repeat(500) },
      items: Array.from({ length: 40 }, (_unused, i) => ({ id: i, blob: "z".repeat(600) })),
    });
    const text = await runResult(h, { toolName: "mcp__fs__search", text: payload, input: {} });
    expect(hasTruncationNote(text)).toBe(true);
    expect(text).not.toContain("trace");
    expect(text.length).toBeLessThan(payload.length);
    // The original is over the spill threshold, so the note names a real file.
    const path = /full output: (\S+) -/.exec(text)?.[1];
    expect(readFileSync(path ?? "", "utf8")).toBe(payload);
  });

  it("collapses a plain-text MCP listing through the hook", async () => {
    const h = createHarness();
    resetSpillThrottle();
    await h.load(toolresult);
    const original = Array.from({ length: 120 }, (_unused, i) => `[DIR] project-folder-${i}`).join(
      "\n",
    );
    const text = await runResult(h, {
      toolName: "mcp__filesystem__list_directory",
      text: original,
    });
    expect(text).toContain("lines elided");
    expect(hasTruncationNote(text)).toBe(true);
    expect(text.length).toBeLessThan(original.length);
  });

  it("condenses a mysql dump and spills the full result set", async () => {
    const h = createHarness();
    resetSpillThrottle();
    await h.load(toolresult);
    const rows = Array.from({ length: 400 }, (_unused, i) => ({ id: i, name: `user_${i}` }));
    const payload = JSON.stringify({ fields: ["id", "name"], rowCount: 400, rows }, null, 2);
    expect(payload.length).toBeGreaterThanOrEqual(SPILL_MIN_CHARS);
    const text = await runResult(h, { toolName: "mysql", text: payload, input: {} });
    expect(text).toContain("rows elided");
    expect(text.length).toBeLessThan(payload.length);
    const path = /full output: (\S+) -/.exec(text)?.[1];
    expect(path).toBeDefined();
    expect(readFileSync(path ?? "", "utf8")).toBe(payload);
  });
});
