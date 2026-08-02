/** Content-free receipt for an owner-run benchmark matrix. */
import { createHash } from "node:crypto";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import {
  BENCHMARK_TARGETS,
  createBenchmarkReport,
  fingerprintCorpus,
  type BenchmarkResult,
  type OwnerRunInputs,
} from "./isolated.ts";

const SHA256_PATTERN = "^[a-f0-9]{64}$";

const TOKEN_CLASSES_SCHEMA = Type.Object(
  {
    prefix: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    history: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    retries: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    cacheRead: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  },
  { additionalProperties: false },
);

const RUNNER_RECEIPT_SCHEMA = Type.Object(
  {
    schema: Type.Literal(1),
    runId: Type.String({ pattern: "^[a-z0-9][a-z0-9._-]*$" }),
    targets: Type.Tuple([Type.Literal("jardopi"), Type.Literal("pi"), Type.Literal("sypi")]),
    planSha256: Type.String({ pattern: SHA256_PATTERN }),
    resultsSha256: Type.String({ pattern: SHA256_PATTERN }),
    reportSha256: Type.String({ pattern: SHA256_PATTERN }),
    corpusFingerprints: Type.Array(
      Type.Object(
        {
          id: Type.String({ minLength: 1 }),
          sha256: Type.String({ pattern: SHA256_PATTERN }),
        },
        { additionalProperties: false },
      ),
      { minItems: 1 },
    ),
    observations: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
    succeeded: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
    tokens: TOKEN_CLASSES_SCHEMA,
  },
  { additionalProperties: false },
);

export type BenchmarkRunnerReceipt = Static<typeof RUNNER_RECEIPT_SCHEMA>;

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

function selectionKey(result: BenchmarkResult): string {
  const selection = result.selection;
  return [
    selection.target,
    selection.modelTier,
    selection.model,
    selection.corpus,
    selection.task,
    String(selection.sample),
  ].join("\0");
}

function addToken(total: number, value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || !Number.isSafeInteger(total + value)) {
    throw new Error("benchmark runner receipt: invalid token trace");
  }
  return total + value;
}

/** Parse a receipt without reading a corpus or executing a benchmark target. */
export function parseBenchmarkRunnerReceipt(value: unknown): BenchmarkRunnerReceipt {
  if (!Check(RUNNER_RECEIPT_SCHEMA, value)) {
    throw new Error("benchmark runner receipt: invalid receipt");
  }
  if (value.succeeded > value.observations) {
    throw new Error("benchmark runner receipt: successes exceed observations");
  }
  const ids = value.corpusFingerprints.map((entry) => entry.id);
  if (new Set(ids).size !== ids.length) {
    throw new Error("benchmark runner receipt: duplicate corpus id");
  }
  return value;
}

/**
 * Bind a completed local matrix to corpus bytes and raw evidence while retaining
 * only hashes, counts, target names, and separated token classes.
 */
export function captureBenchmarkRunnerReceipt(
  inputs: OwnerRunInputs,
  results: readonly BenchmarkResult[],
): BenchmarkRunnerReceipt {
  const report = createBenchmarkReport(inputs, results);
  const corpusFingerprints = inputs.corpora
    .map((corpus) => ({ id: corpus.id, sha256: fingerprintCorpus(corpus.path) }))
    .toSorted((left, right) => left.id.localeCompare(right.id));
  if (new Set(corpusFingerprints.map((entry) => entry.id)).size !== corpusFingerprints.length) {
    throw new Error("benchmark runner receipt: duplicate corpus id");
  }

  const tokens = { prefix: 0, history: 0, retries: 0, cacheRead: 0 };
  for (const result of results) {
    const trace = result.trace;
    if (trace === undefined) {
      throw new Error("benchmark runner receipt: result is missing token trace");
    }
    tokens.prefix = addToken(tokens.prefix, trace.prefix);
    tokens.history = addToken(tokens.history, trace.history);
    tokens.retries = addToken(tokens.retries, trace.retries);
    tokens.cacheRead = addToken(tokens.cacheRead, trace.cacheRead);
  }

  const plan = {
    runId: inputs.runId,
    corpora: inputs.corpora
      .map((corpus) => ({
        id: corpus.id,
        tasks: corpus.tasks.toSorted(),
        sha256: corpusFingerprints.find((entry) => entry.id === corpus.id)?.sha256,
      }))
      .toSorted((left, right) => left.id.localeCompare(right.id)),
    metric: inputs.metric,
    models: inputs.models.toSorted((left, right) =>
      left.tier === right.tier
        ? left.id.localeCompare(right.id)
        : left.tier.localeCompare(right.tier),
    ),
    repeats: inputs.repeats,
    maxCostUsd: inputs.maxCostUsd,
    caps: inputs.caps,
    commands: BENCHMARK_TARGETS.map((target) => ({
      target,
      sha256: digest(inputs.commands[target]),
    })),
  };
  const stableResults = [...results].toSorted((left, right) =>
    selectionKey(left).localeCompare(selectionKey(right)),
  );
  return parseBenchmarkRunnerReceipt({
    schema: 1,
    runId: inputs.runId,
    targets: [...BENCHMARK_TARGETS],
    planSha256: digest(plan),
    resultsSha256: digest(stableResults),
    reportSha256: digest(report),
    corpusFingerprints,
    observations: results.length,
    succeeded: results.filter((result) => result.exitCode === 0 && result.outcome === "complete")
      .length,
    tokens,
  });
}

/** Refuse a receipt that is detached from the supplied local matrix evidence. */
export function verifyBenchmarkRunnerReceipt(
  inputs: OwnerRunInputs,
  results: readonly BenchmarkResult[],
  receipt: unknown,
): BenchmarkRunnerReceipt {
  const parsed = parseBenchmarkRunnerReceipt(receipt);
  const expected = captureBenchmarkRunnerReceipt(inputs, results);
  if (JSON.stringify(parsed) !== JSON.stringify(expected)) {
    throw new Error("benchmark runner receipt: does not match local evidence");
  }
  return parsed;
}
