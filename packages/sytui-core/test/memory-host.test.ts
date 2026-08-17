import canonicalValues from "../../../spec/sytui/canonical-values.json" with { type: "json" };
import type { ContractError } from "@sytui/spec";
import { describe, expect, it } from "vitest";

import {
  createFaultingWriter,
  createMemoryHost,
  createMemoryTerminal,
  type MemoryHostError,
  type MemoryHostResult,
  type WriterFault,
} from "../src/index.ts";

const sceneCase = canonicalValues.cases.find((entry) => entry.schemaId === "SceneSnapshot");
if (sceneCase === undefined) throw new Error("canonical SceneSnapshot fixture is missing");
const baseScene = sceneCase.value;
const canonicalSceneJson = sceneCase.canonicalJson;

function requireSuccess<Value>(result: MemoryHostResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected failure: ${result.error.code}`);
  return result.value;
}

function requireError(result: MemoryHostResult<unknown>): ContractError | MemoryHostError {
  if (result.ok) throw new Error("expected a typed failure");
  return result.error;
}

function shortWriteFaults(): readonly WriterFault[] {
  const byteLength = new TextEncoder().encode(canonicalSceneJson).byteLength;
  return Object.freeze(
    Array.from({ length: Math.max(0, byteLength - 1) }, (_, offset) =>
      Object.freeze({ kind: "short-write" as const, offset, acceptedBytes: 1 }),
    ),
  );
}

describe("SyTUI memory host", () => {
  it("keeps lifecycle, admission, rendering, and close idempotent", () => {
    const host = createMemoryHost(1n);

    expect(requireError(host.replaceScene(baseScene)).code).toBe("SYTUI_HOST_NOT_OPEN");
    requireSuccess(host.open());
    const commit = requireSuccess(host.replaceScene(baseScene));
    const rendered = requireSuccess(host.render());

    expect(commit.committed.revision).toBe(1n);
    expect(rendered.status).toBe("completed");
    expect(rendered.transaction).toMatchObject({
      transactionId: "1",
      targetRevision: "1",
      outcome: "completed",
    });
    expect(rendered.transaction?.totalBytes).toBeGreaterThan(0);
    expect(rendered.transaction?.acceptedByteOffset).toBe(rendered.transaction?.totalBytes);
    expect(host.state.baselineRevision).toBe("1");
    expect(host.state.terminal.text).toBe(canonicalSceneJson);
    expect(host.state.phase).toBe("active");

    const nextCommit = requireSuccess(
      host.replaceScene({ ...baseScene, baseRevision: "1", revision: "2" }),
    );
    expect(requireSuccess(host.render()).status).toBe("completed");
    expect(host.state.terminal.text).toBe(nextCommit.committed.canonicalJson);
    expect(host.state.terminal.text).not.toContain(canonicalSceneJson);

    const closed = requireSuccess(host.close());
    const repeated = requireSuccess(host.close());
    expect(closed.alreadyClosed).toBe(false);
    expect(repeated.alreadyClosed).toBe(true);
    expect(host.state.phase).toBe("closed");
    expect(host.state.terminal.bytes).toHaveLength(0);
    expect(requireError(host.open()).code).toBe("SYTUI_HOST_CLOSED");
  });

  it("resumes a finite transaction at every short-write offset", () => {
    const host = createMemoryHost(1n, { faults: shortWriteFaults() });
    requireSuccess(host.open());
    requireSuccess(host.replaceScene(baseScene));
    const rendered = requireSuccess(host.render());

    expect(rendered.status).toBe("completed");
    expect(host.state.baselineRevision).toBe("1");
    expect(host.state.terminal.text).toBe(canonicalSceneJson);
    expect(host.state.writer.trace.length).toBeGreaterThan(1);
    expect(host.state.writer.trace.every((entry) => entry.acceptedBytes > 0)).toBe(true);
    expect(host.state.writer.state).toBe("writerAccepted");
  });

  it("stops on backpressure and resumes only after drain", () => {
    const host = createMemoryHost(1n, {
      faults: [Object.freeze({ kind: "backpressure", offset: 0 })],
    });
    requireSuccess(host.open());
    requireSuccess(host.replaceScene(baseScene));

    const pending = requireSuccess(host.render());
    expect(pending.status).toBe("pending");
    expect(host.state.writer.waitingForDrain).toBe(true);
    expect(host.state.baselineRevision).toBeNull();

    const completed = requireSuccess(host.drain());
    expect(completed.status).toBe("completed");
    expect(host.state.baselineRevision).toBe("1");
    expect(host.state.terminal.text).toBe(canonicalSceneJson);
  });

  it("enters desynchronized state after partial failure and recovers with a full frame", () => {
    const host = createMemoryHost(1n, {
      faults: [
        Object.freeze({ kind: "short-write", offset: 0, acceptedBytes: 1 }),
        Object.freeze({ kind: "failure", offset: 1 }),
      ],
    });
    requireSuccess(host.open());
    requireSuccess(host.replaceScene(baseScene));

    const failure = requireError(host.render());
    expect(failure.code).toBe("SYTUI_WRITER_DESYNCHRONIZED");
    expect(host.state.phase).toBe("desynchronized");
    expect(host.state.recoveryState).toBe("full-frame-required");
    expect(host.state.terminal.bytes).toHaveLength(1);
    expect(host.state.baselineRevision).toBeNull();

    const recovery = requireSuccess(host.recover());
    expect(recovery.status).toBe("completed");
    expect(host.state.phase).toBe("active");
    expect(host.state.recoveryState).toBe("restored");
    expect(host.state.baselineRevision).toBe("1");
    expect(host.state.terminal.text).toBe(canonicalSceneJson);
  });

  it("keeps cancellation retryable when no byte was accepted", () => {
    const host = createMemoryHost(1n, {
      faults: [Object.freeze({ kind: "cancelled", offset: 0 })],
    });
    requireSuccess(host.open());
    requireSuccess(host.replaceScene(baseScene));

    const cancelled = requireError(host.render());
    expect(cancelled.code).toBe("SYTUI_WRITER_CANCELLED");
    expect(host.state.phase).toBe("active");
    expect(host.state.baselineRevision).toBeNull();

    const nextScene = { ...baseScene, baseRevision: "1", revision: "2" };
    requireSuccess(host.replaceScene(nextScene));
    expect(requireSuccess(host.render()).status).toBe("completed");
    expect(host.state.baselineRevision).toBe("2");
  });

  it("keeps a writer failure before output distinct from desynchronization", () => {
    const host = createMemoryHost(1n, {
      faults: [Object.freeze({ kind: "failure", offset: 0 })],
    });
    requireSuccess(host.open());
    requireSuccess(host.replaceScene(baseScene));

    const failure = requireError(host.render());
    expect(failure.code).toBe("SYTUI_WRITER_FAILED");
    expect(host.state.phase).toBe("active");
    expect(host.state.recoveryState).toBe("none");
  });

  it("invalidates the baseline on resize and clears old surface bytes", () => {
    const host = createMemoryHost(1n);
    requireSuccess(host.open());
    requireSuccess(host.replaceScene(baseScene));
    requireSuccess(host.render());

    const resized = requireSuccess(host.resize({ columns: 20, rows: 5 }));
    expect(resized.baselineInvalidated).toBe(true);
    expect(resized.resizeEpoch).toBe("1");
    expect(host.state.viewport).toEqual({ columns: 20, rows: 5 });
    expect(host.state.baselineRevision).toBeNull();
    expect(host.state.terminal.bytes).toHaveLength(0);

    expect(requireSuccess(host.render()).status).toBe("completed");
    expect(host.state.baselineRevision).toBe("1");
    expect(host.state.terminal.text).toBe(canonicalSceneJson);
  });

  it("rejects resize after output begins and requires recovery", () => {
    const host = createMemoryHost(1n, {
      faults: [
        Object.freeze({ kind: "short-write", offset: 0, acceptedBytes: 1 }),
        Object.freeze({ kind: "backpressure", offset: 1 }),
      ],
    });
    requireSuccess(host.open());
    requireSuccess(host.replaceScene(baseScene));
    expect(requireSuccess(host.render()).status).toBe("pending");

    expect(requireError(host.resize({ columns: 40, rows: 10 })).code).toBe(
      "SYTUI_HOST_RESIZE_DURING_WRITE",
    );
    expect(host.state.phase).toBe("desynchronized");
    expect(host.state.viewport).toEqual({ columns: 40, rows: 10 });

    expect(requireSuccess(host.recover()).status).toBe("completed");
    expect(host.state.terminal.text).toBe(sceneCase.canonicalJson);
  });

  it("exposes typed writer boundary errors without mutating accepted bytes", () => {
    const terminal = createMemoryTerminal();
    const writer = createFaultingWriter({ terminal });
    const bytes = new TextEncoder().encode("abc");

    expect(requireError(writer.write(bytes, 4)).code).toBe("SYTUI_WRITER_OFFSET_INVALID");
    requireSuccess(writer.write(bytes, 0));
    expect(requireError(writer.write(new TextEncoder().encode("xyz"), 1)).code).toBe(
      "SYTUI_WRITER_TRANSACTION_MISMATCH",
    );
    expect(terminal.snapshot().text).toBe("abc");
  });
});
