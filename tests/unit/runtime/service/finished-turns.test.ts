import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { RuntimeContext } from "../../../../packages/runtime/src/service/application/context.ts";
import { installSharedState } from "../../../../packages/runtime/src/service/application/shared-state.ts";
import type { JournalQueueReceipt } from "../../../../packages/runtime/src/storage/journal.ts";

const receipt = (sequence: number, state: string) =>
  ({
    scope: {
      identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
      clientId: "c",
      submissionId: `turn-${sequence}`,
    },
    admissionSequence: String(sequence),
    version: String(sequence),
    state,
    enqueue: {},
  }) as unknown as JournalQueueReceipt;

it("holds only unfinished turns and the 64 newest finished ones", async () => {
  const saved = Array.from({ length: 200 }, (_, index) => receipt(index + 1, "completed"));
  saved.push(receipt(201, "queued"));
  const stateDirectory = mkdtempSync(join(tmpdir(), "sypi-finished-"));
  const ctx = {
    stateDirectory,
    options: {},
    journal: {
      pageQueue: async () => ({ receipts: saved }),
      readSessionState: async () => undefined,
    },
  } as unknown as RuntimeContext;
  installSharedState(ctx);
  await ctx.restoreQueue();

  expect([...ctx.queue.values()].map((entry) => entry.receipt.scope.submissionId)).toEqual([
    "turn-201",
  ]);
  expect(ctx.recentTerminal.size).toBe(64);

  let released = false;
  for (const entry of ctx.queue.values()) entry.forget = () => void (released = true);
  ctx.indexQueue(receipt(201, "failed"));
  expect(released).toBe(true);
  expect(ctx.queue.size).toBe(0);
  rmSync(stateDirectory, { recursive: true, force: true });
});
