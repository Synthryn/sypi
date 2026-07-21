/**
 * core/bounder tests (T-327) — the middle-out primitive (char + byte + line
 * budgets, custom markers) and the tool-result shape (text bounding, image
 * passthrough, structured-field dropping, truncation notice).
 */
import { describe, expect, it } from "vitest";
import { boundToolResult, middleOut } from "../../core/bounder.ts";

describe("middleOut", () => {
  it("returns text untouched when it already fits", () => {
    const r = middleOut("hello", 100);
    expect(r.text).toBe("hello");
    expect(r.bounded).toBe(false);
    expect(r.removedSize).toBe(0);
    expect(r.removedLines).toBe(0);
  });

  it("middle-out truncates by chars with the default marker", () => {
    const text = "a".repeat(1000);
    const r = middleOut(text, 100);
    expect(r.bounded).toBe(true);
    expect(r.removedSize).toBe(900);
    expect(r.text).toContain("… 900 chars elided …");
    // Head + tail slices are preserved around the marker.
    expect(r.text.startsWith("a".repeat(50))).toBe(true);
    expect(r.text.endsWith("a".repeat(50))).toBe(true);
  });

  it("honours a custom size marker (compaction's [N chars truncated] contract)", () => {
    const text = "x".repeat(10_000);
    const r = middleOut(text, 1000, { sizeMarker: (removed) => `…[${removed} chars truncated]…` });
    // Byte-identical to jardopi-compaction's former inline truncation.
    const head = Math.ceil(1000 / 2);
    const tail = 1000 - head;
    const expected = `${text.slice(0, head)}\n…[9000 chars truncated]…\n${text.slice(text.length - tail)}`;
    expect(r.text).toBe(expected);
  });

  it("truncates by bytes without splitting a multibyte codepoint", () => {
    // Each "é" is 2 UTF-8 bytes; a byte cut mid-sequence would corrupt it.
    const text = "é".repeat(500);
    const r = middleOut(text, 100, { unit: "bytes" });
    expect(r.bounded).toBe(true);
    // The result round-trips cleanly (no U+FFFD from a split codepoint).
    expect(r.text).not.toContain("�");
    expect(Buffer.byteLength(r.text, "utf8")).toBeLessThan(Buffer.byteLength(text, "utf8"));
  });

  it("elides middle lines under a line budget before the size pass", () => {
    const text = Array.from({ length: 100 }, (_, i) => `line ${i}`).join("\n");
    const r = middleOut(text, 1_000_000, { maxLines: 10 });
    expect(r.bounded).toBe(true);
    expect(r.removedLines).toBe(90);
    expect(r.text).toContain("… 90 lines elided …");
    expect(r.text).toContain("line 0");
    expect(r.text).toContain("line 99");
    expect(r.text).not.toContain("line 50");
  });
});

describe("boundToolResult", () => {
  const opts = { maxBytes: 100, maxDetailsBytes: 50 };

  it("bounds an oversized text block and reports it", () => {
    const r = boundToolResult({ content: [{ type: "text", text: "z".repeat(1000) }] }, opts);
    expect(r.textBounded).toBe(true);
    const block = r.content[0] as { type: string; text: string };
    expect(Buffer.byteLength(block.text, "utf8")).toBeLessThan(1000);
    expect(r.notice).toContain("output");
  });

  it("passes non-text (image) blocks through untouched", () => {
    const image = { type: "image", source: "data:...", extra: 42 };
    const r = boundToolResult({ content: [image] }, opts);
    expect(r.content[0]).toBe(image); // same reference, unmodified
    expect(r.textBounded).toBe(false);
    expect(r.notice).toBeUndefined();
  });

  it("drops an over-budget structured details field", () => {
    const details = { rows: Array.from({ length: 100 }, (_, i) => ({ i })) };
    const r = boundToolResult({ content: [{ type: "text", text: "ok" }], details }, opts);
    expect(r.detailsDropped).toBe(true);
    expect(typeof r.details).toBe("string");
    expect(r.details).toContain("details dropped");
    expect(r.notice).toContain("structured details");
  });

  it("keeps small details and a fitting text block", () => {
    const r = boundToolResult({ content: [{ type: "text", text: "ok" }], details: { n: 1 } }, opts);
    expect(r.detailsDropped).toBe(false);
    expect(r.textBounded).toBe(false);
    expect(r.details).toEqual({ n: 1 });
    expect(r.notice).toBeUndefined();
  });
});
