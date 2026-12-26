import { expect, it } from "vitest";
import { executeFileToolBatch } from "../../../../packages/runtime/src/agent/file-tool-execute.ts";
import type { FileToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import type { AdmittedSubmission } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import type { Journal } from "../../../../packages/runtime/src/storage/journal.ts";

const execution = { profileId: "p", runId: "run", generation: "g", configRevision: "c" };

function rig() {
  const gates = new Map<string, () => void>();
  const started: string[] = [];
  const delegate = (callId: string): FileToolCall =>
    ({
      kind: "mcp-tool",
      callId,
      alias: "delegate",
      arguments: {},
      binding: {
        alias: "delegate",
        execution,
        plugin: {
          key: { packageId: "subagents", contributionId: "delegate-tool" },
          package: { version: {} },
        },
        authorizeInvocation: () => true,
        retain: async () => undefined,
        retainFailure: async () => undefined,
        invoke: async (
          _input: unknown,
          signal?: AbortSignal,
          id = "",
          onDispatched?: () => void,
        ) => {
          onDispatched?.();
          started.push(id);
          await new Promise<void>((resolve) => {
            gates.set(id, resolve);
            signal?.addEventListener("abort", () => resolve(), { once: true });
          });
          return signal?.aborted
            ? { status: "cancelled" }
            : { status: "completed", output: { id } };
        },
      },
    }) as unknown as FileToolCall;
  const admitted = {
    execution,
    admission: {
      scope: { submissionId: "s" },
      receipt: { queue: { enqueue: { references: {} } } },
      profile: { profile: { sections: { pluginConfiguration: { values: {} } } } },
    },
  } as unknown as AdmittedSubmission;
  const journal = {
    recordIntent: async () => ({ created: true }),
    recordResult: async () => ({ created: true }),
    readSubmission: async () => undefined,
  } as unknown as Journal;
  const run = (ids: readonly string[], signal?: AbortSignal) =>
    executeFileToolBatch(admitted, ids.map(delegate), signal, undefined, undefined, journal);
  return { gates, started, run };
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 200; turn += 1) await Promise.resolve();
}

it("runs the subagent calls of one reply together and answers them in call order", async () => {
  const { gates, started, run } = rig();
  const batch = run(["a", "b", "c"]);
  await settle();
  expect(started).toEqual(["a", "b", "c"]);
  for (const id of ["c", "b", "a"]) gates.get(id)?.();
  const done = await batch;
  expect(done.status).toBe("completed");
  expect(done.toolResults.map((entry) => entry.callId)).toEqual(["a", "b", "c"]);
});

it("stops every subagent call, started or waiting, when the turn is stopped", async () => {
  const { started, run } = rig();
  const stop = new AbortController();
  const batch = run(["a", "b", "c", "d", "e", "f"], stop.signal);
  await settle();
  // Only five run at once; the sixth waits for one of them.
  expect(started).toEqual(["a", "b", "c", "d", "e"]);
  stop.abort();
  const done = await batch;
  expect(started).toHaveLength(5);
  expect(done.toolResults.map((entry) => entry.result)).toEqual(
    Array.from({ length: 6 }, () => expect.objectContaining({ reason: "stopped" })),
  );
});
