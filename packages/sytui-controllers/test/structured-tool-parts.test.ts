import { describe, expect, it } from "vitest";

import {
  MAX_STRUCTURED_TOOL_PART_EXPANDED,
  StructuredToolPartController,
  structuredToolPartActionForId,
  structuredToolPartActionId,
  structuredToolPartActions,
  structuredToolPartsFromAgentStream,
  type StructuredToolPart,
} from "../src/index.ts";

function output(id: string, status: StructuredToolPart["status"] = "running"): StructuredToolPart {
  return {
    id,
    messageId: "message-1",
    callId: "call-1",
    kind: "output",
    status,
    output: id,
  };
}

function defined<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("expected a defined value");
  return value;
}

function outputValue(part: StructuredToolPart | undefined): string | undefined {
  return part?.kind === "output" ? part.output : undefined;
}

function withOutput(part: StructuredToolPart, value: string): StructuredToolPart {
  if (part.kind !== "output") throw new Error("expected an output part");
  return { ...part, output: value };
}

describe("StructuredToolPartController", () => {
  it("projects existing agent stream rows with stable message, call, and part IDs", () => {
    const first = structuredToolPartsFromAgentStream([
      { id: "turn-1", kind: "tool", status: "running", content: "partial" },
      { id: "turn-2", kind: "assistant", status: "completed", content: "done" },
    ]);
    const second = structuredToolPartsFromAgentStream([
      { id: "turn-1", kind: "tool", status: "completed", content: "result" },
      { id: "turn-2", kind: "assistant", status: "completed", content: "done" },
    ]);
    expect(first).toMatchObject([
      { id: "turn-1", messageId: "turn-1", callId: "turn-1", kind: "output", output: "partial" },
      { id: "turn-2", messageId: "turn-2", callId: "turn-2", kind: "output" },
    ]);
    expect(second[0]?.id).toBe(first[0]?.id);
  });

  it("keeps discriminated payloads bounded and lifecycle actions declarative", () => {
    const controller = new StructuredToolPartController({ maxBytes: 1_024 });
    expect(
      controller.append({
        id: "input-1",
        messageId: "message-1",
        callId: "call-1",
        kind: "input",
        status: "queued",
        input: "ls",
        parentCallId: "root",
        background: true,
      }),
    ).toMatchObject({ ok: true });
    expect(controller.append(output("output-1"))).toMatchObject({ ok: true });
    const inputPart = controller.partById("input-1");
    expect(inputPart).toBeDefined();
    expect(structuredToolPartActions(defined(inputPart))).toMatchObject([
      { kind: "cancel", commandId: "tool-part.cancel", partId: "input-1", enabled: true },
    ]);
    expect(
      controller.dispatch({ kind: "command", commandId: "tool-part.cancel", text: "input-1" }),
    ).toMatchObject({
      ok: true,
      value: { activated: true },
    });
    expect(controller.snapshot.parts[0]).toMatchObject({ id: "input-1", status: "cancelled" });
    expect(controller.retry("input-1")).toMatchObject({ ok: true });
    expect(controller.snapshot.parts[0]).toMatchObject({ id: "input-1", status: "queued" });
  });

  it("bounds expansion and preserves prior immutable checkpoints", () => {
    const controller = new StructuredToolPartController({ maxParts: 8, maxExpanded: 2 });
    for (let index = 0; index < 4; index += 1) {
      expect(
        controller.append({ ...output(`part-${String(index)}`, "completed"), expanded: true }),
      ).toMatchObject({ ok: true });
    }
    expect(controller.snapshot.expandedCount).toBe(2);
    expect(controller.snapshot.parts[0]?.expanded).toBe(false);
    const checkpoint = controller.snapshot;
    expect(controller.setExpanded("part-0", true)).toMatchObject({ ok: true });
    expect(controller.snapshot.expandedCount).toBe(2);
    expect(checkpoint.parts[3]?.expanded).toBe(true);
    expect(controller.snapshot.parts).toHaveLength(4);
    expect(MAX_STRUCTURED_TOOL_PART_EXPANDED).toBeGreaterThanOrEqual(2);
  });

  it("retains a bounded tail and updates indexed parts without rebuilding callers' views", () => {
    const controller = new StructuredToolPartController({ maxParts: 128 });
    for (let index = 0; index < 256; index += 1) {
      expect(controller.append(output(`part-${String(index)}`, "completed"))).toMatchObject({
        ok: true,
      });
    }
    expect(controller.snapshot.parts).toHaveLength(128);
    expect(controller.snapshot.parts[0]?.id).toBe("part-128");
    const checkpoint = controller.snapshot.parts;
    expect(controller.update("part-200", { output: "updated" })).toMatchObject({ ok: true });
    expect(outputValue(checkpoint[72])).toBe("part-200");
    expect(outputValue(controller.snapshot.parts[72])).toBe("updated");
    expect(controller.materialize(2, 0, true).map((part) => part.id)).toEqual([
      "part-254",
      "part-255",
    ]);
  });

  it("rejects backwards lifecycle transitions and oversized payloads", () => {
    const controller = new StructuredToolPartController({ maxBytes: 32 });
    expect(controller.append(output("part", "completed"))).toMatchObject({ ok: true });
    expect(controller.update("part", { status: "running" })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(
      controller.append(withOutput(output("wide", "running"), "x".repeat(1_000_001))),
    ).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
  });

  it("keeps supplied failure details alongside every payload kind", () => {
    const inputPart: StructuredToolPart = { ...output("input-part"), kind: "input", input: "ls" };
    const outputPart = output("output-part");
    const errorPart: StructuredToolPart = {
      ...output("error-part"),
      kind: "error",
      error: "old error",
    };
    const progressPart: StructuredToolPart = {
      ...output("progress-part"),
      kind: "progress",
      progress: 0.25,
      detail: "working",
    };
    const hintPart: StructuredToolPart = {
      ...output("hint-part"),
      kind: "tool-hint",
      hint: "waiting",
    };
    const parts: readonly StructuredToolPart[] = [
      inputPart,
      outputPart,
      errorPart,
      progressPart,
      hintPart,
    ];
    const controller = new StructuredToolPartController({ parts });

    const expected = [
      { part: inputPart, value: { kind: "input", input: "ls" } },
      { part: outputPart, value: { kind: "output", output: "output-part" } },
      { part: errorPart, value: { kind: "error", error: "new failure" } },
      { part: progressPart, value: { kind: "progress", detail: "working" } },
      { part: hintPart, value: { kind: "tool-hint", hint: "waiting" } },
    ];
    for (const candidate of expected) {
      expect(controller.fail(candidate.part.id, "new failure")).toMatchObject({ ok: true });
      const failed = controller.partById(candidate.part.id);
      expect(failed?.error).toBe("new failure");
      expect(failed).toMatchObject(candidate.value);
    }
  });

  it("resolves current lifecycle and expansion action IDs without trusting caller text", () => {
    const controller = new StructuredToolPartController({ parts: [output("part", "running")] });
    const cancelId = structuredToolPartActionId("part", "cancel");
    const expandId = structuredToolPartActionId("part", "expand");

    expect(structuredToolPartActionForId(controller.snapshot, cancelId)).toMatchObject({
      partId: "part",
      commandId: "tool-part.cancel",
    });
    expect(structuredToolPartActionForId(controller.snapshot, expandId)).toMatchObject({
      partId: "part",
      commandId: "tool-part.expand",
    });
    expect(structuredToolPartActionForId(controller.snapshot, "forged")).toBeUndefined();
  });

  it("mints per-attempt identities, clears failures, and rejects delayed actions", () => {
    const controller = new StructuredToolPartController({ parts: [output("attempt")] });
    const initial = defined(controller.partById("attempt"));
    const delayedCancel = defined(
      structuredToolPartActions(initial).find((candidate) => candidate.kind === "cancel"),
    );
    expect(initial.attemptToken).toBe("initial");

    expect(controller.fail("attempt", "first attempt failed")).toMatchObject({ ok: true });
    const failed = defined(controller.partById("attempt"));
    const delayedRetry = defined(
      structuredToolPartActions(failed).find((candidate) => candidate.kind === "retry"),
    );
    expect(failed.error).toBe("first attempt failed");

    expect(controller.retry("attempt")).toMatchObject({ ok: true });
    const retried = defined(controller.partById("attempt"));
    expect(retried.status).toBe("queued");
    expect(retried.attemptToken).not.toBe(initial.attemptToken);
    expect(retried.error).toBeUndefined();
    expect(structuredToolPartActionForId(controller.snapshot, delayedCancel.id)).toBeUndefined();
    expect(structuredToolPartActionForId(controller.snapshot, delayedRetry.id)).toBeUndefined();
    expect(
      controller.dispatch({
        kind: "command",
        commandId: "tool-part.cancel",
        text: "attempt",
        instanceToken: delayedCancel.attemptToken,
      }),
    ).toMatchObject({ ok: false, error: { code: "controller-invalid-input" } });

    expect(controller.update("attempt", { status: "running" })).toMatchObject({ ok: true });
    expect(controller.complete("attempt", { output: "completed" })).toMatchObject({ ok: true });
    expect(controller.partById("attempt")).toMatchObject({
      status: "completed",
      output: "completed",
    });
    expect(controller.partById("attempt")?.error).toBeUndefined();
    expect(structuredToolPartActions(defined(controller.partById("attempt")))).toEqual([]);
    expect(structuredToolPartActionForId(controller.snapshot, delayedCancel.id)).toBeUndefined();
  });

  it("preserves a hydrated attempt token until the first retry mints a replacement", () => {
    const controller = new StructuredToolPartController({
      parts: [{ ...output("hydrated"), attemptToken: "persisted-attempt" }],
    });
    expect(controller.partById("hydrated")?.attemptToken).toBe("persisted-attempt");
    expect(controller.fail("hydrated", "failed after restart")).toMatchObject({ ok: true });
    expect(controller.retry("hydrated")).toMatchObject({ ok: true });
    expect(controller.partById("hydrated")?.attemptToken).not.toBe("persisted-attempt");
  });

  it("rejects malformed, null, accessor-throwing, and oversized initial parts before traversal", () => {
    expect(() => new StructuredToolPartController({ parts: null })).toThrow(
      "structured tool parts are malformed",
    );
    const malformedParts: StructuredToolPart[] = [];
    Object.defineProperty(malformedParts, 0, { value: null, enumerable: true });
    malformedParts.length = 1;
    expect(() => new StructuredToolPartController({ parts: malformedParts })).toThrow(
      "structured tool parts must be bounded records",
    );

    let accessed = false;
    const throwingPart: StructuredToolPart = {
      get id(): string {
        accessed = true;
        throw new Error("access denied");
      },
      messageId: "message-1",
      callId: "call-1",
      kind: "output",
      status: "running",
      output: "working",
    };
    expect(() => new StructuredToolPartController({ parts: [throwingPart] })).toThrow(
      "structured tool parts must be bounded records",
    );
    expect(accessed).toBe(true);

    let traversed = false;
    const oversized: StructuredToolPart[] = [];
    oversized.length = 2;
    Object.defineProperty(oversized, 0, {
      get(): StructuredToolPart {
        traversed = true;
        throw new Error("must not traverse");
      },
    });
    expect(() => new StructuredToolPartController({ maxParts: 1, parts: oversized })).toThrow(
      "at most 1 structured tool parts are supported",
    );
    expect(traversed).toBe(false);
  });
});
