import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LocalTelemetryStore,
  localTelemetryDatabasePath,
} from "../src/core/local-telemetry-store.ts";
import { readLocalUsageHistory } from "../src/core/local-usage-history.ts";

let agentDir: string;
let store: LocalTelemetryStore | undefined;

beforeEach(() => {
  agentDir = mkdtempSync(join(tmpdir(), "sypi-local-usage-"));
});

afterEach(() => {
  store?.close();
  store = undefined;
  rmSync(agentDir, { recursive: true, force: true });
});

async function addRun(options: {
  runId: string;
  startedAt: number;
  endedAt: number;
  provider: string;
  model: string;
  turnCount: number;
  toolCallCount: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}): Promise<void> {
  store ??= new LocalTelemetryStore({ agentDir });
  await store.insertRun({
    runId: options.runId,
    sessionId: `session-${options.runId}`,
    cwd: `/private/project-${options.runId}`,
    startedAt: options.startedAt,
    provider: options.provider,
    model: options.model,
  });
  await store.finishRun(options);
}

describe("local usage history query", () => {
  it("does not create state when the database is absent", async () => {
    const history = await readLocalUsageHistory({ agentDir });

    expect(history).toEqual({ status: "missing" });
    expect(existsSync(join(agentDir, "telemetry"))).toBe(false);
  });

  it("reads aggregate totals and bounded recent metrics without private run fields", async () => {
    await addRun({
      runId: "older",
      startedAt: 1_000,
      endedAt: 4_000,
      provider: "provider-a",
      model: "model-a",
      turnCount: 2,
      toolCallCount: 3,
      costUsd: 0.1,
      inputTokens: 10,
      outputTokens: 5,
      cacheReadTokens: 2,
      cacheWriteTokens: 1,
    });
    await addRun({
      runId: "newer",
      startedAt: 5_000,
      endedAt: 9_000,
      provider: "provider-b",
      model: "model-b",
      turnCount: 4,
      toolCallCount: 5,
      costUsd: 0.2,
      inputTokens: 20,
      outputTokens: 10,
      cacheReadTokens: 4,
      cacheWriteTokens: 2,
    });
    store?.close();
    store = undefined;

    const history = await readLocalUsageHistory({ agentDir, limit: 1 });

    expect(history.status).toBe("ready");
    if (history.status !== "ready") throw new Error("expected ready local usage history");
    expect(history.totals).toEqual({
      runCount: 2,
      completedRunCount: 2,
      durationMs: 7_000,
      turnCount: 6,
      toolCallCount: 8,
      costUsd: expect.closeTo(0.3),
      inputTokens: 30,
      outputTokens: 15,
      cacheReadTokens: 6,
      cacheWriteTokens: 3,
    });
    expect(history.runs).toEqual([
      {
        startedAt: 5_000,
        endedAt: 9_000,
        provider: "provider-b",
        model: "model-b",
        turnCount: 4,
        toolCallCount: 5,
        costUsd: 0.2,
        inputTokens: 20,
        outputTokens: 10,
        cacheReadTokens: 4,
        cacheWriteTokens: 2,
      },
    ]);
    expect(history.runs[0]).not.toHaveProperty("runId");
    expect(history.runs[0]).not.toHaveProperty("sessionId");
    expect(history.runs[0]).not.toHaveProperty("cwd");
  });

  it("distinguishes an empty database from missing history", async () => {
    store = new LocalTelemetryStore({ agentDir });
    await store.prune();
    store.close();
    store = undefined;

    const history = await readLocalUsageHistory({ agentDir });

    expect(history).toMatchObject({
      status: "ready",
      totals: { runCount: 0, completedRunCount: 0 },
      runs: [],
    });
  });

  it("reports a malformed database without changing it", async () => {
    const path = localTelemetryDatabasePath(agentDir);
    mkdirSync(dirname(path), { recursive: true });
    const bytes = Buffer.from("not a sqlite database");
    writeFileSync(path, bytes);

    const history = await readLocalUsageHistory({ agentDir });

    expect(history.status).toBe("unavailable");
    expect(readFileSync(path)).toEqual(bytes);
  });
});
