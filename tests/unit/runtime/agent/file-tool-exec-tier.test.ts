import { expect, it, vi } from "vitest";
import { executeFileToolBatch } from "../../../../packages/runtime/src/agent/file-tool-execute.ts";
import type {
  CommandToolExecutor,
  FileToolCall,
} from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import type { AdmittedSubmission } from "../../../../packages/runtime/src/agent/file-turn-core.ts";

const stdin: FileToolCall = {
  kind: "write",
  callId: "w1",
  path: "@jobs/j1/stdin",
  mode: "create",
  expectedRevision: null,
  content: "hi\n",
};

function rig(tier: "write" | "exec") {
  const write = vi.fn<() => Promise<object>>(async () => ({
    status: "completed",
    operation: "write",
    mode: "create",
    revision: "r",
  }));
  const admitted = {
    execution: { profileId: "p", runId: "run", generation: "g", configRevision: "c" },
    admission: {
      scope: { submissionId: "s" },
      receipt: { queue: { enqueue: { references: {} } } },
      profile: { profile: { sections: { pluginConfiguration: { values: {} } } } },
    },
    tools: { write, writeTier: () => tier },
  } as unknown as AdmittedSubmission;
  return { write, admitted };
}

const executor = (answer: boolean) => {
  const decide = vi.fn<() => Promise<boolean>>(async () => answer);
  return {
    decide,
    executor: { decide, execute: vi.fn<() => void>() } as unknown as CommandToolExecutor,
  };
};

it("asks for command approval before an exec-tier address write and writes only once approved", async () => {
  const approved = rig("exec");
  const yes = executor(true);
  const run = await executeFileToolBatch(
    approved.admitted,
    [stdin],
    undefined,
    yes.executor,
    "req",
  );
  expect(yes.decide).toHaveBeenCalledOnce();
  expect(approved.write).toHaveBeenCalledOnce();
  expect(run.toolResults[0]?.result).toMatchObject({ status: "completed" });

  const refused = rig("exec");
  const no = executor(false);
  const denied = await executeFileToolBatch(
    refused.admitted,
    [stdin],
    undefined,
    no.executor,
    "req",
  );
  expect(refused.write).not.toHaveBeenCalled();
  expect(denied.toolResults[0]?.result).toMatchObject({ status: "denied" });

  // No way to ask (no command executor): refused, not silently allowed.
  const unasked = rig("exec");
  await executeFileToolBatch(unasked.admitted, [stdin]);
  expect(unasked.write).not.toHaveBeenCalled();
});

it("shows the exact text in the approval, so consent cannot cover other text", async () => {
  const approved = rig("exec");
  const yes = executor(true);
  await executeFileToolBatch(approved.admitted, [stdin], undefined, yes.executor, "req");
  expect(yes.decide).toHaveBeenCalledWith(
    expect.objectContaining({
      call: expect.objectContaining({ argv: ["write", "@jobs/j1/stdin", "hi\n"] }),
    }),
  );
});

it("tells the model why a refused exec-tier write was refused", async () => {
  const refused = rig("exec");
  const no = executor(false);
  const denied = await executeFileToolBatch(
    refused.admitted,
    [stdin],
    undefined,
    no.executor,
    "req",
  );
  expect(denied.toolResults[0]?.result).toMatchObject({
    status: "denied",
    detail: expect.stringContaining("approval or a command grant"),
  });
});

it("does not ask for a write-tier address", async () => {
  const plain = rig("write");
  const none = executor(false);
  await executeFileToolBatch(plain.admitted, [stdin], undefined, none.executor, "req");
  expect(none.decide).not.toHaveBeenCalled();
  expect(plain.write).toHaveBeenCalledOnce();
});
