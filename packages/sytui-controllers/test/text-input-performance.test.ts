import { describe, expect, it, vi } from "vitest";
import type { UnicodeSegmentRequest, UnicodeSegmentation } from "@sytui/core";
import type { ContractResult } from "@sytui/spec";
import { TextInputController } from "../src/index.ts";

type CoreSegmenter = (request: UnicodeSegmentRequest) => ContractResult<UnicodeSegmentation>;

type CoreModule = Record<string, unknown> & { readonly segmentUnicode: CoreSegmenter };

const segmentation = vi.hoisted(() => ({
  calls: 0,
  maximumInputLength: 0,
}));

vi.mock("@sytui/core", async () => {
  const actual = await vi.importActual<CoreModule>("@sytui/core");
  return {
    ...actual,
    segmentUnicode: (request: Parameters<typeof actual.segmentUnicode>[0]) => {
      segmentation.calls += 1;
      if (typeof request.text === "string") {
        segmentation.maximumInputLength = Math.max(
          segmentation.maximumInputLength,
          request.text.length,
        );
      }
      return actual.segmentUnicode(request);
    },
  };
});

function dispatch(
  controller: TextInputController,
  input: "Home" | "Delete" | "Backspace" | "ArrowLeft",
): void {
  const result = controller.dispatch({ kind: "keyboard", key: input });
  if (!result.ok) throw new Error(`unexpected controller failure: ${result.error.code}`);
}

function insert(controller: TextInputController, text: string): void {
  const result = controller.dispatch({ kind: "command", commandId: "input.insert", text });
  if (!result.ok) throw new Error(`unexpected controller failure: ${result.error.code}`);
}

describe("TextInputController long-value editing budget", () => {
  it("skips Unicode segmentation for an independent ASCII value", () => {
    segmentation.calls = 0;
    const value = "x".repeat(65_000);
    const controller = new TextInputController({ value, maxLength: 65_536 });

    expect(controller.snapshot.cursor).toBe(value.length);
    expect(segmentation.calls).toBe(0);
  });

  it("reuses cached boundaries for long-value cursor navigation", () => {
    const value = "😀".repeat(16_384);
    const controller = new TextInputController({ value });
    segmentation.calls = 0;

    for (let index = 0; index < 1_024; index += 1) dispatch(controller, "ArrowLeft");

    expect(controller.snapshot.cursor).toBe(value.length - 2_048);
    expect(segmentation.calls).toBe(0);
  });

  it("keeps long ASCII edits off the Unicode segmentation path", () => {
    const value = "x".repeat(65_000);
    const controller = new TextInputController({ value, maxLength: 65_536 });
    segmentation.calls = 0;
    segmentation.maximumInputLength = 0;

    dispatch(controller, "Home");
    for (let index = 0; index < 128; index += 1) insert(controller, "y");
    dispatch(controller, "Home");
    for (let index = 0; index < 128; index += 1) dispatch(controller, "Delete");

    expect(controller.snapshot.value).toBe(value);
    expect(controller.snapshot.cursor).toBe(0);
    expect(segmentation.calls).toBe(0);
  }, 15_000);

  it("keeps stable grapheme edits to one local segmentation per operation", () => {
    const controller = new TextInputController({
      value: "😀".repeat(16_384),
      maxLength: 65_536,
    });
    segmentation.calls = 0;
    segmentation.maximumInputLength = 0;

    dispatch(controller, "Home");
    const edits = 128;
    for (let index = 0; index < edits; index += 1) insert(controller, "x");
    dispatch(controller, "Home");
    for (let index = 0; index < edits; index += 1) dispatch(controller, "Delete");

    expect(controller.snapshot.value).toBe("😀".repeat(16_384));
    expect(controller.snapshot.cursor).toBe(0);
    expect(segmentation.calls).toBe(edits + 1);
    expect(segmentation.maximumInputLength).toBeLessThanOrEqual(8);
  }, 15_000);

  it("keeps grapheme-aware backspace edits local after a long prefix", () => {
    const controller = new TextInputController({
      value: `${"😀".repeat(8_192)}${"👨‍👩‍👧‍👦".repeat(512)}`,
      maxLength: 65_536,
    });
    segmentation.calls = 0;
    segmentation.maximumInputLength = 0;

    dispatch(controller, "Home");
    for (let index = 0; index < 64; index += 1) insert(controller, "e\u0301");
    for (let index = 0; index < 64; index += 1) dispatch(controller, "Backspace");

    expect(controller.snapshot.value).toBe(`${"😀".repeat(8_192)}${"👨‍👩‍👧‍👦".repeat(512)}`);
    expect(controller.snapshot.cursor).toBe(0);
    expect(segmentation.calls).toBe(128);
    expect(segmentation.maximumInputLength).toBeLessThanOrEqual(16);
  }, 15_000);
});
