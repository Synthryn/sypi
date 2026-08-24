import { describe, expect, it } from "vitest";
import {
  DocumentEditorController,
  DocumentSource,
  MAX_DOCUMENT_READ_CHUNK,
  type DocumentRange,
} from "../src/index.ts";

describe("DocumentSource", () => {
  it("reads bounded range windows from a large lazy source", () => {
    const length = 10 * 1024 * 1024;
    const reads: DocumentRange[] = [];
    const source = new DocumentSource({
      length,
      read: (range) => {
        reads.push(range);
        return "x".repeat(range.end - range.start);
      },
    });
    const controller = new DocumentEditorController(source);

    const result = controller.readRange({ start: 5_000_000, end: 5_004_096 });

    expect(result).toMatchObject({ ok: true, value: { text: "x".repeat(4_096) } });
    expect(reads.length).toBe(1);
    expect(Math.max(...reads.map((range) => range.end - range.start))).toBeLessThanOrEqual(
      MAX_DOCUMENT_READ_CHUNK,
    );
  });

  it("uses a bounded virtual line reader without materializing the source", () => {
    const calls: Array<{ readonly start: number; readonly end: number }> = [];
    const source = new DocumentSource({
      length: 10 * 1024 * 1024,
      lineCount: 5_000_000,
      read: () => {
        throw new Error("range reader should not be used for line windows");
      },
      readLines: (range) => {
        calls.push(range);
        return Array.from(
          { length: range.end - range.start },
          (_, index) => `line-${range.start + index}`,
        );
      },
    });

    const result = source.readLineWindow(4_000_000, 3);

    expect(result).toMatchObject({
      ok: true,
      value: {
        start: 4_000_000,
        end: 4_000_003,
        lines: [
          { index: 4_000_000, text: "line-4000000" },
          { index: 4_000_001, text: "line-4000001" },
          { index: 4_000_002, text: "line-4000002" },
        ],
      },
    });
    expect(calls).toEqual([{ start: 4_000_000, end: 4_000_003 }]);
  });
});

describe("DocumentEditorController", () => {
  it("applies a batch atomically and publishes one revision", () => {
    const controller = new DocumentEditorController(
      new DocumentSource({ text: "abcdef", generation: 7n }),
    );
    const revisions: bigint[] = [];
    controller.subscribe((snapshot) => revisions.push(snapshot.revision));

    const result = controller.applyEdits(
      [
        { range: { start: 0, end: 1 }, text: "A" },
        { range: { start: 5, end: 6 }, text: "F" },
      ],
      { generation: 7n, revision: 0n },
    );

    expect(result).toMatchObject({ ok: true, value: { revision: 1n, length: 6 } });
    expect(controller.readText({ start: 0, end: 6 })).toMatchObject({
      ok: true,
      value: "AbcdeF",
    });
    expect(revisions).toEqual([1n]);
  });

  it("rejects stale revisions and overlapping batches without changing state", () => {
    const controller = new DocumentEditorController("abc");
    expect(controller.insert(1, "x")).toMatchObject({ ok: true, value: { revision: 1n } });

    const stale = controller.replace({ start: 0, end: 1 }, "A", 0n);
    const overlapping = controller.applyEdits([
      { range: { start: 0, end: 2 }, text: "A" },
      { range: { start: 1, end: 3 }, text: "B" },
    ]);

    expect(stale).toMatchObject({ ok: false, error: { code: "stale-revision" } });
    expect(overlapping).toMatchObject({ ok: false, error: { code: "invalid-input" } });
    expect(controller.snapshot.revision).toBe(1n);
    expect(controller.readText({ start: 0, end: 4 })).toMatchObject({ ok: true, value: "axbc" });
  });

  it("rejects stale generations and is idempotently disposable", () => {
    const controller = new DocumentEditorController(
      new DocumentSource({ text: "abc", generation: 3n }),
    );

    expect(controller.readRange({ start: 0, end: 1 }, { expectedGeneration: 2n })).toMatchObject({
      ok: false,
      error: { code: "stale-generation" },
    });
    expect(controller.dispose()).toMatchObject({ ok: true, value: null });
    expect(controller.dispose()).toMatchObject({ ok: true, value: null });
    expect(controller.insert(0, "x")).toMatchObject({ ok: false, error: { code: "disposed" } });
  });

  it("keeps line windows virtual for an ordinary text source", () => {
    const controller = new DocumentEditorController("a\nb\nc");

    const result = controller.readLineWindow(1, 2);

    expect(result).toMatchObject({
      ok: true,
      value: {
        lines: [
          { index: 1, text: "b", range: { start: 2, end: 3 } },
          { index: 2, text: "c", range: { start: 4, end: 5 } },
        ],
      },
    });
  });
});
