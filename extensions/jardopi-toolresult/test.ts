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
import { EMPTY_SENTINEL, emptySentinel, oversizedDump, searchCondense } from "./hygiene.ts";
import { condense } from "./registry.ts";
import type { TransformState } from "./registry.ts";
import { estimateTokens, OVERSIZED_TOKENS, sizeText } from "./tokenizer.ts";
import { retrieveOriginal, stashOriginal, stubPointer } from "./unfold.ts";
import toolresult from "./index.ts";

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const CR = String.fromCharCode(0x0d);

function makeState(text: string, opts?: { toolName?: string; isError?: boolean }): TransformState {
  return {
    toolName: opts?.toolName ?? "bash",
    isError: opts?.isError ?? false,
    text,
    tokens: estimateTokens(text),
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
});

async function runResult(
  h: ReturnType<typeof createHarness>,
  opts: { toolName: string; text: string; isError?: boolean },
): Promise<string> {
  const result = await h.emitToolResult({
    toolName: opts.toolName,
    toolCallId: "call-1",
    input: {},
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

  it("unfold reports a miss for an unknown id", async () => {
    const h = createHarness();
    await h.load(toolresult);
    const miss = await h.callTool("unfold", { op: "retrieve", id: "000000000000" });
    expect(miss.isError).toBe(true);
    expect(miss.content[0]?.text).toContain("no stashed original");
  });
});
