import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accountedTokens, readBenchmarkRun } from "../../../tooling/bench/benchmark-runs.ts";
import {
  archivePolicyRejectionBenchmark,
  classifyPolicyRejectionTokens,
  type PolicyRejectionBenchmarkInput,
} from "./policy-rejection.ts";

const INPUT: PolicyRejectionBenchmarkInput = {
  runId: "policy-rejection-001",
  recordedAt: "2026-08-01T12:00:00.000Z",
  subject: "scope.blast-radius advisory retry",
  raw: {
    rejected: {
      verdict: "policy-rejection",
      usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 30 },
    },
    retry: {
      verdict: "advisory-retry",
      usage: { inputTokens: 140, outputTokens: 25, cacheReadTokens: 40 },
    },
  },
};

let previousState: string | undefined;
let state: string;

beforeEach(() => {
  previousState = process.env["SYPI_CODING_AGENT_DIR"];
  state = mkdtempSync(join(tmpdir(), "sypi-policy-rejection-benchmark-"));
  process.env["SYPI_CODING_AGENT_DIR"] = state;
});

afterEach(() => {
  rmSync(state, { recursive: true, force: true });
  if (previousState === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
  else process.env["SYPI_CODING_AGENT_DIR"] = previousState;
});

describe("policy rejection benchmark runner", () => {
  it("accounts raw provider usage once across token classes", () => {
    const tokens = classifyPolicyRejectionTokens(INPUT.raw);

    expect(tokens).toEqual({ prefix: 100, history: 140, retries: 45, cacheRead: 70 });
    expect(accountedTokens(tokens)).toBe(355);
  });

  it("archives raw trace through benchmark tooling without executing a provider", () => {
    const path = archivePolicyRejectionBenchmark(INPUT);

    expect(path).toBe(join(state, "benchmarks", "run-policy-rejection-001.json"));
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      version: 1,
      ...INPUT,
      tokens: { prefix: 100, history: 140, retries: 45, cacheRead: 70 },
    });
    expect(readBenchmarkRun(INPUT.runId)?.raw).toEqual(INPUT.raw);
  });

  it("rejects traces that do not prove a rejection followed by advisory retry", () => {
    const invalid = {
      ...INPUT,
      runId: "policy-rejection-invalid",
      raw: {
        ...INPUT.raw,
        retry: { ...INPUT.raw.retry, verdict: "policy-rejection" },
      },
    };

    expect(() => archivePolicyRejectionBenchmark(invalid)).toThrow(
      "invalid policy rejection benchmark input",
    );
  });
});
