/**
 * Hermetic receipt builder for a policy rejection and its deliberate retry.
 * Provider transcripts are supplied as data; this runner never invokes a
 * provider, reads credentials, or executes a command.
 */
import { readFileSync } from "node:fs";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import {
  archiveBenchmarkRun,
  type BenchmarkRunInput,
  type BenchmarkTokenClasses,
} from "../../../tooling/bench/benchmark-runs.ts";

const USAGE_SCHEMA = Type.Object(
  {
    inputTokens: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    outputTokens: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    cacheReadTokens: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  },
  { additionalProperties: false },
);

const POLICY_REJECTION_TRACE_SCHEMA = Type.Object(
  {
    rejected: Type.Object(
      {
        verdict: Type.Literal("policy-rejection"),
        usage: USAGE_SCHEMA,
      },
      { additionalProperties: false },
    ),
    retry: Type.Object(
      {
        verdict: Type.Literal("advisory-retry"),
        usage: USAGE_SCHEMA,
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

const POLICY_REJECTION_INPUT_SCHEMA = Type.Object(
  {
    runId: Type.String({ maxLength: 128, pattern: "^policy-rejection-[a-z0-9][a-z0-9._-]*$" }),
    recordedAt: Type.String({
      maxLength: 24,
      pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z$",
    }),
    subject: Type.String({ minLength: 1, maxLength: 200 }),
    raw: POLICY_REJECTION_TRACE_SCHEMA,
  },
  { additionalProperties: false },
);

/** Exact provider usage captured for one completion. */
export type ProviderUsage = Static<typeof USAGE_SCHEMA>;

/** Raw two-turn evidence proving one policy rejection then advisory retry. */
export type PolicyRejectionTrace = Static<typeof POLICY_REJECTION_TRACE_SCHEMA>;

/** Input accepted by the offline policy-rejection receipt builder. */
export type PolicyRejectionBenchmarkInput = Static<typeof POLICY_REJECTION_INPUT_SCHEMA>;

function isCanonicalTimestamp(value: string): boolean {
  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) && new Date(milliseconds).toISOString() === value;
}

function validatePolicyRejectionInput(input: unknown): PolicyRejectionBenchmarkInput {
  if (
    !Check(POLICY_REJECTION_INPUT_SCHEMA, input) ||
    input.subject.trim().length === 0 ||
    !isCanonicalTimestamp(input.recordedAt)
  ) {
    throw new Error("invalid policy rejection benchmark input");
  }
  return input;
}

function safeTokenSum(left: number, right: number): number {
  const total = left + right;
  if (!Number.isSafeInteger(total)) throw new Error("invalid policy rejection benchmark input");
  return total;
}

/**
 * Account every provider-reported token exactly once. First input is stable
 * prefix context; retry input contains history plus rejection record; both
 * completions are retry-loop cost; cache reads remain independent.
 */
export function classifyPolicyRejectionTokens(trace: PolicyRejectionTrace): BenchmarkTokenClasses {
  return {
    prefix: trace.rejected.usage.inputTokens,
    history: trace.retry.usage.inputTokens,
    retries: safeTokenSum(trace.rejected.usage.outputTokens, trace.retry.usage.outputTokens),
    cacheRead: safeTokenSum(
      trace.rejected.usage.cacheReadTokens,
      trace.retry.usage.cacheReadTokens,
    ),
  };
}

/** Archive raw policy-gate evidence without network, commands, or credentials. */
export function archivePolicyRejectionBenchmark(input: unknown): string {
  const validated = validatePolicyRejectionInput(input);
  const run: BenchmarkRunInput = {
    runId: validated.runId,
    recordedAt: validated.recordedAt,
    subject: validated.subject,
    tokens: classifyPolicyRejectionTokens(validated.raw),
    raw: validated.raw,
  };
  return archiveBenchmarkRun(run);
}

/** Read one owner-supplied JSON trace and archive its provider usage unchanged. */
export function archivePolicyRejectionCaptureFile(path: string): string {
  let input: unknown;
  try {
    input = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error("invalid policy rejection benchmark capture", { cause: error });
  }
  return archivePolicyRejectionBenchmark(input);
}

function main(arguments_: readonly string[]): number {
  if (arguments_.length === 1 && arguments_[0] === "--check") {
    process.stdout.write("policy rejection benchmark: capture schema ready\n");
    return 0;
  }
  if (arguments_.length !== 1) {
    process.stderr.write(
      "usage: tsx test/bench/harness/policy-rejection.ts [--check|provider-trace.json]\n",
    );
    return 2;
  }
  const path = arguments_[0];
  if (path === undefined) return 2;
  try {
    process.stdout.write(
      `policy rejection benchmark archived ${archivePolicyRejectionCaptureFile(path)}\n`,
    );
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown capture error";
    process.stderr.write(`policy rejection benchmark blocked: ${message}\n`);
    return 1;
  }
}

if (process.argv[1]?.endsWith("policy-rejection.ts"))
  process.exitCode = main(process.argv.slice(2));
