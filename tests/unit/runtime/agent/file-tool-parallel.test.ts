import { afterEach, expect, it, vi } from "vitest";
import {
  executeFileToolBatch,
  setParallelReads,
} from "../../../../packages/runtime/src/agent/file-tool-execute.ts";
import type { FileToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import type { AdmittedSubmission } from "../../../../packages/runtime/src/agent/file-turn-core.ts";

afterEach(() => setParallelReads(true));

const read = (callId: string, path = `${callId}.txt`): FileToolCall => ({
  kind: "read",
  callId,
  path,
});

function rig(imageInput?: "withhold" | "inline") {
  const gates = new Map<string, () => void>();
  const started: string[] = [];
  const readTool = vi.fn<(call: { callId: string }) => Promise<object>>(async ({ callId }) => {
    started.push(callId);
    await new Promise<void>((resolve) => gates.set(callId, resolve));
    return { status: "completed", operation: "read", text: callId, revision: "r" };
  });
  const write = vi.fn<() => Promise<object>>(async () => ({
    status: "completed",
    operation: "write",
  }));
  const admitted = {
    execution: { profileId: "p", runId: "run", generation: "g", configRevision: "c" },
    admission: {
      scope: { submissionId: "s" },
      receipt: { queue: { enqueue: { references: {} } } },
      profile: {
        profile: {
          sections: {
            pluginConfiguration: { values: {} },
            ...(imageInput ? { context: { values: { imageInput } } } : {}),
          },
        },
      },
    },
    tools: { read: readTool, write, writeTier: () => "write" },
  } as unknown as AdmittedSubmission;
  return { admitted, gates, started, readTool };
}

// The fake tools never wait on the clock or disk, so draining queued microtasks lets every call
// that can start do so.
async function settle(): Promise<void> {
  for (let turn = 0; turn < 100; turn += 1) await Promise.resolve();
}

it("starts a run of reads together and answers in call order", async () => {
  const { admitted, gates, started } = rig();
  const batch = executeFileToolBatch(admitted, [read("a"), read("b"), read("c")]);
  await settle();
  expect(started).toEqual(["a", "b", "c"]);
  // The last finishes first; results still come back in call order.
  for (const id of ["c", "b", "a"]) gates.get(id)?.();
  const run = await batch;
  expect(run.toolResults.map((entry) => entry.callId)).toEqual(["a", "b", "c"]);
});

it("runs reads one after another when parallel reads are off", async () => {
  setParallelReads(false);
  const { admitted, gates, started } = rig();
  const batch = executeFileToolBatch(admitted, [read("a"), read("b")]);
  await settle();
  expect(started).toEqual(["a"]);
  gates.get("a")?.();
  await settle();
  expect(started).toEqual(["a", "b"]);
  gates.get("b")?.();
  await batch;
});

it("never starts a read that follows a write before the write is done", async () => {
  const { admitted, gates, started, readTool } = rig();
  const write: FileToolCall = {
    kind: "write",
    callId: "w",
    path: "out.txt",
    mode: "create",
    expectedRevision: null,
    content: "x",
  };
  const batch = executeFileToolBatch(admitted, [read("a"), write, read("b"), read("c")]);
  await settle();
  expect(started).toEqual(["a"]);
  gates.get("a")?.();
  await settle();
  expect(started).toEqual(["a", "b", "c"]);
  gates.get("b")?.();
  gates.get("c")?.();
  const run = await batch;
  expect(run.toolResults.map((entry) => entry.callId)).toEqual(["a", "w", "b", "c"]);
  expect(readTool).toHaveBeenCalledTimes(3);
});

it("waits for reads still under way when an earlier read ends the batch with reconcile", async () => {
  const { admitted, gates, started, readTool } = rig();
  readTool.mockImplementationOnce(async () => ({ status: "reconcile", reason: "outcome-unknown" }));
  let done = false;
  const batch = executeFileToolBatch(admitted, [read("a"), read("b")]).then((run) => {
    done = true;
    return run;
  });
  await settle();
  expect(started).toEqual(["b"]);
  expect(done).toBe(false);
  gates.get("b")?.();
  expect((await batch).status).toBe("reconcile");
});

it("refuses an image read when the profile withholds images and allows it otherwise", async () => {
  const withheld = rig("withhold");
  const refused = await executeFileToolBatch(withheld.admitted, [read("i", "shot.png")]);
  expect(refused.toolResults[0]?.result).toMatchObject({ status: "rejected" });
  expect(withheld.readTool).not.toHaveBeenCalled();

  const inline = rig("inline");
  const batch = executeFileToolBatch(inline.admitted, [read("i", "shot.png")]);
  await settle();
  inline.gates.get("i")?.();
  expect((await batch).toolResults[0]?.result).toMatchObject({ status: "completed" });

  // Text files are unaffected by the setting.
  const text = rig("withhold");
  const textBatch = executeFileToolBatch(text.admitted, [read("t", "notes.txt")]);
  await settle();
  text.gates.get("t")?.();
  expect((await textBatch).toolResults[0]?.result).toMatchObject({ status: "completed" });
});
