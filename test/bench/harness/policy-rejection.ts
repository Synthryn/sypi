/**
 * Hermetic receipt builder for a policy rejection and its deliberate retry.
 * Provider transcripts are supplied as data; this runner never invokes a
 * provider, reads credentials, or executes a command.
 */
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import {
  archiveBenchmarkRun,
  type BenchmarkRunInput,
  type BenchmarkTokenClasses,
} from "../../../tooling/bench/benchmark-runs.ts";

const USAGE_SCHEMA = Type.Object({
  inputTokens: Type.Integer({ minimum: 0 }),
  outputTokens: Type.Integer({ minimum: 0 }),
  cacheReadTokens: Type.Integer({ minimum: 0 }),
});

const POLICY_REJECTION_TRACE_SCHEMA = Type.Object({
  rejected: Type.Object({
    verdict: Type.Literal("policy-rejection"),
    usage: USAGE_SCHEMA,
  }),
  retry: Type.Object({
    verdict: Type.Literal("advisory-retry"),
    usage: USAGE_SCHEMA,
  }),
});

const POLICY_REJECTION_INPUT_SCHEMA = Type.Object({
  runId: Type.String({ pattern: "^[a-z0-9][a-z0-9._-]*$" }),
  recordedAt: Type.String({ minLength: 1 }),
  subject: Type.String({ minLength: 1 }),
  raw: POLICY_REJECTION_TRACE_SCHEMA,
});

/** Exact provider usage captured for one completion. */
export type ProviderUsage = Static<typeof USAGE_SCHEMA>;

/** Raw two-turn evidence proving one policy rejection then advisory retry. */
export type PolicyRejectionTrace = Static<typeof POLICY_REJECTION_TRACE_SCHEMA>;

/** Input accepted by the offline policy-rejection receipt builder. */
export type PolicyRejectionBenchmarkInput = Static<typeof POLICY_REJECTION_INPUT_SCHEMA>;

/**
 * Account every provider-reported token exactly once. First input is stable
 * prefix context; retry input contains history plus rejection record; both
 * completions are retry-loop cost; cache reads remain independent.
 */
export function classifyPolicyRejectionTokens(trace: PolicyRejectionTrace): BenchmarkTokenClasses {
  return {
    prefix: trace.rejected.usage.inputTokens,
    history: trace.retry.usage.inputTokens,
    retries: trace.rejected.usage.outputTokens + trace.retry.usage.outputTokens,
    cacheRead: trace.rejected.usage.cacheReadTokens + trace.retry.usage.cacheReadTokens,
  };
}

/** Archive raw policy-gate evidence without network, commands, or credentials. */
export function archivePolicyRejectionBenchmark(input: unknown): string {
  if (!Check(POLICY_REJECTION_INPUT_SCHEMA, input)) {
    throw new Error("invalid policy rejection benchmark input");
  }
  const run: BenchmarkRunInput = {
    runId: input.runId,
    recordedAt: input.recordedAt,
    subject: input.subject,
    tokens: classifyPolicyRejectionTokens(input.raw),
    raw: input.raw,
  };
  return archiveBenchmarkRun(run);
}
