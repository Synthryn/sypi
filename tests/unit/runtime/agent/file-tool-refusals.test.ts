import { expect, it } from "vitest";
import { takeRefusals } from "../../../../packages/runtime/src/sessions/unattended-refusals.ts";
import { executeFileToolBatch } from "../../../../packages/runtime/src/agent/file-tool-execute.ts";
import type { FileToolCall } from "../../../../packages/runtime/src/agent/file-tool-prepare.ts";
import type { AdmittedSubmission } from "../../../../packages/runtime/src/agent/file-turn-core.ts";
import { isNoEffectRefusal } from "../../../../packages/runtime/src/storage/journal/conversation-records.ts";

// A call refused before its effect is journaled has no receipt; the store must still keep it.
it.each([
  { status: "rejected", reason: "no SEARCH/REPLACE blocks found" },
  { status: "rejected", reason: "this path is on the deny list", forbidden: true },
  { status: "stale", revision: `sha256:${"a".repeat(64)}` },
  { status: "denied", reason: "policy" },
])("the store takes a $status result that has no receipt", (result) => {
  expect(isNoEffectRefusal(JSON.stringify(result))).toBe(true);
});

it.each([
  { status: "completed", operation: "edit", revision: `sha256:${"a".repeat(64)}` },
  { status: "rejected", reason: "x", revision: "y" },
  { status: "rejected", reason: "x", forbidden: "yes" },
  { status: "stale", revision: "not-a-revision" },
  { status: "reconcile", reason: "result-unavailable" },
])("the store still wants a receipt for $status $revision", (result) => {
  expect(isNoEffectRefusal(JSON.stringify(result))).toBe(false);
});

function unattended(submissionId: string, setting: unknown): AdmittedSubmission {
  return {
    grantAuthority: {},
    execution: { profileId: "p", runId: "run", generation: "g", configRevision: "c" },
    admission: {
      scope: { submissionId },
      receipt: { queue: { enqueue: { references: { admissionCeiling: "unattended" } } } },
      profile: {
        profile: {
          sections: { pluginConfiguration: { values: { hostUnattended: setting } } },
        },
      },
    },
  } as unknown as AdmittedSubmission;
}

const write: FileToolCall = {
  kind: "write",
  callId: "w1",
  path: "src/x.ts",
  mode: "replace",
  expectedRevision: null,
  content: "x",
};

it("a read-only unattended run records the action it was refused", async () => {
  const run = await executeFileToolBatch(unattended("read-only-run", undefined), [write]);
  expect(run.toolResults[0]?.result).toMatchObject({ status: "denied" });
  expect(takeRefusals("read-only-run")).toEqual(["refused: write src/x.ts (read-only run)"]);
  expect(takeRefusals("read-only-run")).toEqual([]);
});

it("a plain read-only request records nothing", async () => {
  const attended = unattended("attended", undefined);
  (attended.admission.receipt.queue as { enqueue: { references: object } }).enqueue.references = {
    admissionCeiling: "read-only",
  };
  await executeFileToolBatch(attended, [write]);
  expect(takeRefusals("attended")).toEqual([]);
});
