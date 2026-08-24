import { describe, expect, it } from "vitest";

import {
  composeCellFrame,
  classifyHyperlinkUri,
  frameFromUnicode,
  MAX_HYPERLINK_ENTRIES,
  isSafeHyperlinkUri,
  MAX_HYPERLINK_URI_LENGTH,
  renderUnicode,
  resolveContinuationHead,
  resolveFrameCell,
  type CellFrameInput,
  type CellFrameSpanInput,
  type UnicodeRenderResult,
} from "../src/index.ts";
import type { CellFrame } from "@sytui/spec";

const PROFILE_HASH = "a".repeat(64);
const THEME_HASH = "b".repeat(64);
const baseSpan: CellFrameSpanInput = {
  id: "wide",
  row: 0,
  startColumn: 1,
  width: 2,
  text: "界",
  styleId: "primary",
  linkId: "docs",
  semanticOwner: "surface",
  hitOwner: "button",
  sourceStart: 0,
  sourceEnd: 1,
};

const baseInput: CellFrameInput = {
  frameId: "7",
  sceneRevision: "9",
  columns: 4,
  rows: 2,
  unicodeProfileHash: PROFILE_HASH,
  themeProfileHash: THEME_HASH,
  cursor: { column: 1, row: 0, visible: true, shape: "bar" },
  styles: [{ id: "primary", foreground: "cyan", background: "default", attributes: ["bold"] }],
  links: [{ id: "docs", uri: "https://example.test/docs" }],
  spans: [baseSpan],
};

function requireFrame(result: ReturnType<typeof composeCellFrame>): CellFrame {
  if (!result.ok) throw new Error(`unexpected frame failure: ${result.error.code}`);
  return result.value;
}

function requireRender(result: ReturnType<typeof renderUnicode>): UnicodeRenderResult {
  if (!result.ok) throw new Error(`unexpected Unicode failure: ${result.error.code}`);
  return result.value;
}

describe("SyTUI immutable CellFrame composition", () => {
  it("composes complete row-major cells and resolves continuations in constant time", () => {
    const frame = requireFrame(composeCellFrame(baseInput));

    expect(frame.spec).toEqual({ contractId: "CellFrame", revision: "0.2" });
    expect(frame.frameId).toBe("7");
    expect(frame.sceneRevision).toBe("9");
    expect(frame.cells).toEqual([
      { kind: "empty", styleId: "0", linkId: null },
      { kind: "head", spanId: "0" },
      { kind: "continuation", spanId: "0", headOffset: 1 },
      { kind: "empty", styleId: "0", linkId: null },
      { kind: "empty", styleId: "0", linkId: null },
      { kind: "empty", styleId: "0", linkId: null },
      { kind: "empty", styleId: "0", linkId: null },
      { kind: "empty", styleId: "0", linkId: null },
    ]);
    expect(frame.spans).toEqual([
      {
        id: "0",
        row: 0,
        startColumn: 1,
        width: 2,
        text: "界",
        styleId: "1",
        linkId: "0",
        semanticOwner: "1",
        hitOwner: "2",
        sourceStart: 0,
        sourceEnd: 1,
      },
    ]);
    expect(resolveContinuationHead(frame, 0, 2)).toEqual({
      location: { row: 0, column: 2 },
      cell: { kind: "continuation", spanId: "0", headOffset: 1 },
      head: {
        location: { row: 0, column: 1 },
        cell: { kind: "head", spanId: "0" },
      },
    });
    expect(resolveFrameCell(frame, 1, 3)).toEqual({
      location: { row: 1, column: 3 },
      cell: { kind: "empty", styleId: "0", linkId: null },
    });
    expect(frame.styles[1]?.attributes).toEqual(["bold"]);
    expect(frame.frameHash).toMatch(/^[a-f0-9]{64}$/u);
  });

  it("keeps every frame branch immutable and hashes equivalent compositions equally", () => {
    const first = requireFrame(composeCellFrame(baseInput));
    const second = requireFrame(composeCellFrame(structuredClone(baseInput)));

    expect(first.frameHash).toBe(second.frameHash);
    expect(first).toEqual(second);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.spec)).toBe(true);
    expect(Object.isFrozen(first.styles)).toBe(true);
    expect(Object.isFrozen(first.styles[1])).toBe(true);
    expect(Object.isFrozen(first.links)).toBe(true);
    expect(Object.isFrozen(first.spans)).toBe(true);
    expect(Object.isFrozen(first.cells)).toBe(true);
    expect(Object.isFrozen(first.cursor)).toBe(true);
  });

  it("snapshots caller fields before normalization to prevent a torn frame", () => {
    let columnReads = 0;
    const changingColumns = { value: 4 };
    const changingInput = { ...baseInput };
    Object.defineProperty(changingInput, "columns", {
      configurable: true,
      enumerable: true,
      get: () => {
        columnReads += 1;
        const value = changingColumns.value;
        changingColumns.value = 1;
        return value;
      },
    });

    const frame = requireFrame(composeCellFrame(changingInput));

    expect(columnReads).toBe(1);
    expect(frame.columns).toBe(4);
    expect(frame.cells).toHaveLength(8);
  });

  it("derives a full frame from Unicode spans without losing owners or source offsets", () => {
    const rendered = requireRender(
      renderUnicode({
        text: "A界",
        columns: 3,
        rows: 1,
        semanticOwner: "surface",
        hitOwner: "button",
      }),
    );
    const frame = requireFrame(
      frameFromUnicode({
        frameId: 1n,
        sceneRevision: 2n,
        columns: 3,
        rows: 1,
        unicodeProfileHash: rendered.profile.hash,
        themeProfileHash: THEME_HASH,
        spans: rendered.spans,
      }),
    );

    expect(frame.cells).toEqual([
      { kind: "head", spanId: "0" },
      { kind: "head", spanId: "1" },
      { kind: "continuation", spanId: "1", headOffset: 1 },
    ]);
    expect(frame.spans.map((span) => [span.text, span.semanticOwner, span.hitOwner])).toEqual([
      ["A", "1", "2"],
      ["界", "1", "2"],
    ]);
    expect(frame.spans.map((span) => [span.sourceStart, span.sourceEnd])).toEqual([
      [0, 1],
      [1, 2],
    ]);
  });

  it("keeps an empty viewport valid and rejects partial, overlapping, or out-of-bounds spans", () => {
    const empty = requireFrame(
      composeCellFrame({
        ...baseInput,
        columns: 0,
        rows: 0,
        cursor: null,
        spans: [],
      }),
    );
    expect(empty.cells).toEqual([]);
    expect(resolveFrameCell(empty, 0, 0)).toBeNull();

    const overlap = composeCellFrame({
      ...baseInput,
      spans: [baseSpan, { ...baseSpan, id: "overlap", startColumn: 2, width: 2 }],
    });
    expect(overlap).toMatchObject({ ok: false, error: { code: "SYTUI_BOUNDARY_INVALID_UNICODE" } });

    const outOfBounds = composeCellFrame({
      ...baseInput,
      spans: [{ ...baseSpan, startColumn: 3, width: 2 }],
    });
    expect(outOfBounds).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_INVALID_UNICODE" },
    });
  });

  it("rejects unsafe dimensions, hashes, and oversized cell allocations", () => {
    expect(composeCellFrame({ ...baseInput, columns: -1 })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_UNSAFE_NUMBER" },
    });
    expect(composeCellFrame({ ...baseInput, themeProfileHash: "bad" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_INVALID_UNICODE" },
    });
    expect(
      composeCellFrame({ ...baseInput, columns: 2_000, rows: 2_000, spans: [] }),
    ).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
    });
  });

  it("refuses hex colors until a newer CellFrame contract is available", () => {
    expect(
      composeCellFrame({
        ...baseInput,
        styles: [
          {
            ...baseInput.styles?.[0],
            foreground: "#123456",
            background: "default",
            attributes: ["bold"],
          },
        ],
      }),
    ).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
        expected: ["a semantic or named terminal color reference"],
        received: ["#123456"],
      },
    });
  });

  it.each([
    "file:///tmp/sytui.txt",
    "javascript:alert(1)",
    "data:text/plain,unsafe",
    "https://example.test/\u001b]8;;evil\u0007",
    "relative/path",
  ])("classifies unsafe hyperlink metadata as inert: %s", (uri) => {
    expect(isSafeHyperlinkUri(uri)).toBe(false);
    expect(classifyHyperlinkUri(uri)).toMatchObject({ ok: false });
  });

  it.each([
    "file:///tmp/sytui.txt",
    "javascript:alert(1)",
    "data:text/plain,unsafe",
    "https://example.test/\u001b]8;;evil\u0007",
    "relative/path",
  ])("retains unsafe hyperlink metadata for host emission policy: %s", (uri) => {
    const frame = requireFrame(composeCellFrame({ ...baseInput, links: [{ id: "docs", uri }] }));
    expect(frame.links).toEqual([{ id: "0", uri }]);
  });

  it("classifies an unpaired surrogate in hyperlink metadata as inert", () => {
    const uri = `https://example.test/${String.fromCharCode(0xd800)}`;
    expect(isSafeHyperlinkUri(uri)).toBe(false);
    expect(classifyHyperlinkUri(uri)).toEqual({ ok: false, reason: "unpaired-surrogate" });
  });

  it.each(["http://example.test/docs", "https://example.test/docs", "mailto:docs@example.test"])(
    "preserves the safe hyperlink scheme: %s",
    (uri) => {
      expect(classifyHyperlinkUri(uri)).toEqual({ ok: true });
      expect(isSafeHyperlinkUri(uri)).toBe(true);
    },
  );

  it.each([
    "http:example.test/docs",
    "https://user:password@example.test/docs",
    "mailto://docs@example.test",
    "https://example.test/\u202ecredential.txt",
  ])("rejects structurally unsafe hyperlink metadata: %s", (uri) => {
    expect(classifyHyperlinkUri(uri)).toMatchObject({ ok: false });
    expect(isSafeHyperlinkUri(uri)).toBe(false);
  });

  it("bounds hyperlink metadata before composing the CellFrame", () => {
    const uri = `https://${"a".repeat(MAX_HYPERLINK_URI_LENGTH)}`;
    expect(composeCellFrame({ ...baseInput, links: [{ id: "docs", uri }] })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
    });
  });

  it("rejects hyperlink tables whose aggregate UTF-8 metadata exceeds the frame budget", () => {
    const uri = `https://${"a".repeat(MAX_HYPERLINK_URI_LENGTH - 8)}`;
    const links = Array.from({ length: 65 }, (_, index) => ({ id: `link-${index}`, uri }));

    expect(composeCellFrame({ ...baseInput, links, spans: [] })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
    });
  });

  it("rejects an oversized link record count before reading the table", () => {
    const links = Array.from<NonNullable<CellFrameInput["links"]>[number]>({
      length: MAX_HYPERLINK_ENTRIES + 1,
    });

    expect(composeCellFrame({ ...baseInput, links, spans: [] })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
    });
  });

  it("rejects aggregate span text before hashing a large frame", () => {
    const text = "x".repeat(1_000_000);
    const spans = Array.from({ length: 5 }, (_, index) => ({
      ...baseSpan,
      id: `span-${index}`,
      startColumn: 0,
      width: 1,
      text,
      linkId: null,
    }));

    expect(composeCellFrame({ ...baseInput, links: [], spans })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
    });
  });

  it("uses bounded indexed table reads instead of caller-controlled iterators", () => {
    const links = [{ id: "docs", uri: "https://example.test/docs" }];
    const spans = [baseSpan];
    Object.defineProperty(links, "entries", {
      configurable: true,
      value: () => {
        throw new Error("unexpected link iterator");
      },
    });
    Object.defineProperty(spans, "entries", {
      configurable: true,
      value: () => {
        throw new Error("unexpected span iterator");
      },
    });

    expect(composeCellFrame({ ...baseInput, links, spans })).toMatchObject({ ok: true });
  });
});
