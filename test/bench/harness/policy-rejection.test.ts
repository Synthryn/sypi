import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accountedTokens, readBenchmarkRun } from "../../../tooling/bench/benchmark-runs.ts";
import {
  archivePolicyRejectionBenchmark,
  archivePolicyRejectionCaptureFile,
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

  it("archives an owner-supplied capture file with raw provider usage unchanged", () => {
    const capturePath = join(state, "provider-trace.json");
    writeFileSync(capturePath, `${JSON.stringify(INPUT)}\n`);

    const path = archivePolicyRejectionCaptureFile(capturePath);

    expect(path).toBe(join(state, "benchmarks", "run-policy-rejection-001.json"));
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      version: 1,
      ...INPUT,
      tokens: { prefix: 100, history: 140, retries: 45, cacheRead: 70 },
    });
    expect(readBenchmarkRun(INPUT.runId)?.raw).toEqual(INPUT.raw);
  });

  it.each([
    [
      "wrong retry verdict",
      {
        ...INPUT,
        runId: "policy-rejection-wrong-verdict",
        raw: {
          ...INPUT.raw,
          retry: { ...INPUT.raw.retry, verdict: "policy-rejection" },
        },
      },
    ],
    ["noncanonical time", { ...INPUT, runId: "policy-rejection-bad-time", recordedAt: "now" }],
    ["blank subject", { ...INPUT, runId: "policy-rejection-blank-subject", subject: " " }],
    [
      "unsafe usage",
      {
        ...INPUT,
        runId: "policy-rejection-unsafe-usage",
        raw: {
          ...INPUT.raw,
          rejected: {
            ...INPUT.raw.rejected,
            usage: { ...INPUT.raw.rejected.usage, inputTokens: Number.MAX_SAFE_INTEGER + 1 },
          },
        },
      },
    ],
    [
      "unsafe combined usage",
      {
        ...INPUT,
        runId: "policy-rejection-unsafe-total",
        raw: {
          rejected: {
            ...INPUT.raw.rejected,
            usage: { ...INPUT.raw.rejected.usage, outputTokens: Number.MAX_SAFE_INTEGER },
          },
          retry: {
            ...INPUT.raw.retry,
            usage: { ...INPUT.raw.retry.usage, outputTokens: 1 },
          },
        },
      },
    ],
    ["extra fields", { ...INPUT, runId: "policy-rejection-extra-field", credential: "secret" }],
  ])("rejects %s in an owner-supplied trace", (_name, invalid) => {
    expect(() => archivePolicyRejectionBenchmark(invalid)).toThrow(
      "invalid policy rejection benchmark input",
    );
  });

  it("rejects malformed capture files before creating an archive", () => {
    const capturePath = join(state, "malformed-provider-trace.json");
    writeFileSync(capturePath, "not json\n");

    expect(() => archivePolicyRejectionCaptureFile(capturePath)).toThrow(
      "invalid policy rejection benchmark capture",
    );
  });
});
