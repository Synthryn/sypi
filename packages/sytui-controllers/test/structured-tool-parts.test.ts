import { describe, expect, it } from "vitest";

import {
  MAX_STRUCTURED_TOOL_PART_EXPANDED,
  StructuredToolPartController,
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
});
