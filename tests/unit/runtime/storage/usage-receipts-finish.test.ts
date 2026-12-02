import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { openUsageReceiptStore } from "../../../../packages/runtime/src/storage/usage-receipts.ts";
import {
  reportedUsage,
  type UsageObservation,
} from "../../../../packages/runtime/src/usage/reported.ts";

const observation = (finishedAtMs: number | undefined): UsageObservation => ({
  scope: {
    identity: { runtimeId: "r", historyId: "h", sessionId: "s" },
    clientId: "c",
    submissionId: "u",
  },
  effectId: "native-request-1",
  resultSequence: "3",
  call: {
    ...reportedUsage("responses", 1, { usage: { input_tokens: 9 } }),
    ...(finishedAtMs === undefined ? {} : { finishedAtMs }),
  },
});

it("a stored receipt keeps its finish time, and a later clock reading is no conflict", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-usage-finish-"));
  try {
    const stateDirectory = join(root, "state");
    const workspaceDirectory = join(root, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    const store = openUsageReceiptStore({ stateDirectory, workspaceDirectory });
    store.record(observation(1_000));
    store.record(observation(2_000));
    const read = store.read(observation(undefined));
    expect(read).toMatchObject({
      status: "present",
      call: { inputTokens: 9, finishedAtMs: 1_000 },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("a receipt saved before finish times were recorded still reads, undated", () => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-usage-finish-"));
  try {
    const stateDirectory = join(root, "state");
    const workspaceDirectory = join(root, "workspace");
    mkdirSync(stateDirectory, { mode: 0o700 });
    mkdirSync(workspaceDirectory, { mode: 0o700 });
    const store = openUsageReceiptStore({ stateDirectory, workspaceDirectory });
    store.record(observation(undefined));
    const read = store.read(observation(undefined));
    expect(read.status).toBe("present");
    expect(read.status === "present" ? read.call.finishedAtMs : 0).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
