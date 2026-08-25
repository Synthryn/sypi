import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  accountedTokens,
  archiveBenchmarkRun,
  benchmarkLedgerRaw,
  benchmarkRunPath,
  classifyEditCallFailure,
  editCallFailureReceipt,
  readBenchmarkRun,
  type BenchmarkRunInput,
} from "../../../tooling/bench/benchmark-runs.ts";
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

describe("benchmark run tooling", () => {
  it("records bounded, classified evidence for a rejected edit call", () => {
    const receipt = editCallFailureReceipt({
      tool: "edit",
      args: { edits: "not-an-array", body: "x".repeat(2000) },
      error: "schema validation: edits must be an array",
      context: Array.from({ length: 15 }, (_, index) => `reasoning ${index + 1}`).join("\n"),
    });

    expect(receipt).toMatchObject({
      tool: "edit",
      classification: "argument-rejected",
      error: "schema validation: edits must be an array",
    });
    expect(receipt.args).toMatch(/… \d+ more$/u);
    expect(receipt.context).toContain("3 earlier line(s)");
    expect(receipt.context).toContain("reasoning 15");
    expect(receipt.context).not.toContain("reasoning 1\n");
  });

  it("distinguishes harness, policy, transport, and execution failures", () => {
    expect(classifyEditCallFailure("unknown tool edit")).toBe("tool-unavailable");
    expect(classifyEditCallFailure("operation blocked by policy")).toBe("policy-rejected");
    expect(classifyEditCallFailure("network timeout")).toBe("transport-failed");
    expect(classifyEditCallFailure("replace target was ambiguous")).toBe("execution-failed");
  });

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
    expect(readdirSync(join(home, "benchmarks"))).toEqual(["run-mock-001.json"]);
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

  it("fails closed on unaccounted fields and unsafe token totals", () => {
    expect(() =>
      archiveBenchmarkRun({
        ...RUN,
        runId: "overflow",
        tokens: { ...RUN.tokens, prefix: Number.MAX_SAFE_INTEGER + 1 },
      }),
    ).toThrow("invalid benchmark run");
    const path = benchmarkRunPath("extra-field");
    writeFileSync(path, JSON.stringify({ version: 1, ...RUN, unaccounted: true }));
    expect(() => readBenchmarkRun("extra-field")).toThrow('invalid benchmark run "extra-field"');
  });
});
