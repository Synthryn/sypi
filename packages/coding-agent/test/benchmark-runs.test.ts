import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  accountedTokens,
  archiveBenchmarkRun,
  benchmarkLedgerRaw,
  benchmarkRunPath,
  readBenchmarkRun,
  type BenchmarkRunInput,
} from "../../../core/benchmark-runs.ts";
import type { SessionLedgerEntry } from "../src/core/session-manager.ts";

const RUN: BenchmarkRunInput = {
  runId: "mock-001",
  recordedAt: "2026-07-31T12:00:00.000Z",
  subject: "mock provider",
  tokens: { prefix: 10, history: 20, retries: 3, cacheRead: 40 },
  raw: { requests: [{ attempt: 1 }, { attempt: 2 }] },
};

let previousHome: string | undefined;
let home: string;

beforeEach(() => {
  previousHome = process.env["SYPI_CODING_AGENT_DIR"];
  home = mkdtempSync(join(tmpdir(), "sypi-benchmark-runs-"));
  process.env["SYPI_CODING_AGENT_DIR"] = home;
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  if (previousHome === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
  else process.env["SYPI_CODING_AGENT_DIR"] = previousHome;
});

describe("core/benchmark-runs", () => {
  it("projects only the durable session ledger into raw benchmark evidence", () => {
    const entries: readonly SessionLedgerEntry[] = [
      {
        type: "token_usage",
        id: "usage-1",
        parentId: null,
        timestamp: "2026-08-02T12:00:00.000Z",
        provider: "mock",
        modelId: "mock-1",
        input: 10,
        output: 2,
        cacheRead: 4,
        cacheWrite: 0,
      },
      {
        type: "retry",
        id: "retry-1",
        parentId: "usage-1",
        timestamp: "2026-08-02T12:00:01.000Z",
        provider: "mock",
        modelId: "mock-1",
        attempt: 2,
        outcome: "succeeded",
      },
    ];

    const raw = benchmarkLedgerRaw(entries);

    expect(raw).toEqual({ source: "session-ledger-v4", entries });
    expect(Object.isFrozen(raw)).toBe(true);
    expect(Object.isFrozen(raw.entries)).toBe(true);
    expect(JSON.stringify(raw)).not.toContain("prompt");
  });

  it("archives raw runs under temporary product state with separate token classes", () => {
    const path = archiveBenchmarkRun(RUN);

    expect(path).toBe(join(home, "benchmarks", "run-mock-001.json"));
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ version: 1, ...RUN });
    expect(readBenchmarkRun(RUN.runId)).toEqual({ version: 1, ...RUN });
    expect(accountedTokens(RUN.tokens)).toBe(73);
  });

  it("never overwrites an archived run", () => {
    archiveBenchmarkRun(RUN);
    expect(() => archiveBenchmarkRun(RUN)).toThrow('benchmark run already exists "mock-001"');
  });

  it("rejects unsafe ids and malformed stored evidence", () => {
    expect(() => benchmarkRunPath("../escape")).toThrow('invalid benchmark run id "../escape"');
    expect(readBenchmarkRun("missing")).toBeUndefined();
    const path = benchmarkRunPath("corrupt");
    writeFileSync(path, "{ nope");
    expect(() => readBenchmarkRun("corrupt")).toThrow('invalid benchmark run "corrupt"');
  });
});
