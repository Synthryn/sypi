/** Deterministic, content-free validation for an owner-local product/Pi comparison. */
import { createHash } from "node:crypto";
import {
  accountedTokens,
  type BenchmarkTokenClasses,
} from "../../../tooling/bench/benchmark-runs.ts";
import { PARITY_REVISION, missingParityTools } from "../parity.ts";

export const COMPARISON_MODEL = "openrouter/deepseek/deepseek-v4-flash";
export const PI_VERSION = "0.82.1";

type ComparisonTarget = "pi" | "sypi";

export interface ComparisonCaptureAttempt {
  readonly correct: boolean;
  readonly rawOutput: string;
  readonly tokens: BenchmarkTokenClasses;
}

export interface ComparisonCaptureTask {
  readonly id: string;
  readonly prompt: string;
  readonly attempts: readonly [
    ComparisonCaptureAttempt,
    ComparisonCaptureAttempt,
    ComparisonCaptureAttempt,
  ];
}

export interface ComparisonCaptureTarget {
  readonly target: ComparisonTarget;
  readonly version: string;
  readonly registeredTools: readonly string[];
  readonly tasks: readonly ComparisonCaptureTask[];
}

export interface ComparisonCapture {
  readonly runId: string;
  readonly targets: readonly [ComparisonCaptureTarget, ComparisonCaptureTarget];
}

export interface ComparisonReceiptAttempt {
  readonly correct: boolean;
  readonly rawOutputSha256: string;
  readonly tokens: BenchmarkTokenClasses;
}

export interface ComparisonReceiptTarget {
  readonly target: ComparisonTarget;
  readonly version: string;
  readonly registeredTools: readonly string[];
  readonly tasks: readonly {
    readonly id: string;
    readonly promptSha256: string;
    readonly attempts: readonly [
      ComparisonReceiptAttempt,
      ComparisonReceiptAttempt,
      ComparisonReceiptAttempt,
    ];
  }[];
}

export interface ComparisonReceipt {
  readonly schema: 1;
  readonly runId: string;
  readonly model: typeof COMPARISON_MODEL;
  readonly parityRevision: typeof PARITY_REVISION;
  readonly rawRunsSha256: string;
  readonly targets: readonly [ComparisonReceiptTarget, ComparisonReceiptTarget];
}

export interface ComparisonSummary {
  readonly productMedianTokens: number | undefined;
  readonly bareMedianTokens: number | undefined;
  readonly overheadRatio: number | undefined;
  readonly unavailableReason: string | undefined;
}

const SAFE_ID = /^[a-z0-9][a-z0-9._-]*$/u;
const SHA256 = /^[a-f0-9]{64}$/u;

function fail(message: string): never {
  throw new Error(`comparison receipt: ${message}`);
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function requireId(value: string, name: string): void {
  if (!SAFE_ID.test(value)) fail(`${name} has invalid characters`);
}

function stableTools(tools: readonly string[]): string[] {
  if (!tools.every((tool) => tool.trim() !== ""))
    fail("registered tools must be non-empty strings");
  const sorted = [...new Set(tools)].toSorted();
  if (sorted.length !== tools.length) fail("registered tools must not repeat");
  return sorted;
}

function attempt(capture: ComparisonCaptureAttempt): ComparisonReceiptAttempt {
  return {
    correct: capture.correct,
    rawOutputSha256: digest(capture.rawOutput),
    tokens: { ...capture.tokens },
  };
}

function target(capture: ComparisonCaptureTarget): ComparisonReceiptTarget {
  if (capture.version.trim() === "") fail(`${capture.target} version must be non-empty`);
  if (capture.target === "pi" && capture.version !== PI_VERSION)
    fail(`pi version must be ${PI_VERSION}`);
  if (capture.tasks.length !== 5) fail(`${capture.target} must contain exactly five tasks`);
  const ids = new Set<string>();
  return {
    target: capture.target,
    version: capture.version,
    registeredTools: stableTools(capture.registeredTools),
    tasks: capture.tasks.map((task) => {
      requireId(task.id, "task id");
      if (ids.has(task.id)) fail(`${capture.target} task ids must be unique`);
      ids.add(task.id);
      return {
        id: task.id,
        promptSha256: digest(task.prompt),
        attempts: [attempt(task.attempts[0]), attempt(task.attempts[1]), attempt(task.attempts[2])],
      };
    }),
  };
}

/** Create a shareable receipt without retaining owner-local prompts or outputs. */
export function captureComparisonReceipt(capture: ComparisonCapture): ComparisonReceipt {
  requireId(capture.runId, "run id");
  const targets = [target(capture.targets[0]), target(capture.targets[1])] as const;
  if (new Set(targets.map((entry) => entry.target)).size !== 2)
    fail("targets must contain pi and sypi once");
  const [first, second] = targets;
  const firstIds = first.tasks.map((task) => task.id).toSorted();
  const secondIds = second.tasks.map((task) => task.id).toSorted();
  if (JSON.stringify(firstIds) !== JSON.stringify(secondIds))
    fail("targets must use the same task ids");
  for (const id of firstIds) {
    const firstTask = first.tasks.find((task) => task.id === id);
    const secondTask = second.tasks.find((task) => task.id === id);
    if (firstTask?.promptSha256 !== secondTask?.promptSha256)
      fail(`task ${id} prompt differs by target`);
  }
  return {
    schema: 1,
    runId: capture.runId,
    model: COMPARISON_MODEL,
    parityRevision: PARITY_REVISION,
    rawRunsSha256: digest(JSON.stringify(capture)),
    targets,
  };
}

function receiptTarget(
  receipt: ComparisonReceipt,
  name: ComparisonTarget,
): ComparisonReceiptTarget {
  const found = receipt.targets.find((target_) => target_.target === name);
  if (found === undefined) fail(`missing ${name} target`);
  return found;
}

function median(values: readonly number[]): number {
  const sorted = [...values].toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  if (upper === undefined) fail("median requires values");
  if (sorted.length % 2 === 1) return upper;
  const lower = sorted[middle - 1];
  if (lower === undefined) fail("median requires values");
  return (lower + upper) / 2;
}

function targetMedian(target_: ComparisonReceiptTarget): number | undefined {
  if (!target_.tasks.every((task) => task.attempts.every((attempt_) => attempt_.correct)))
    return undefined;
  return median(
    target_.tasks.map((task) =>
      task.attempts.reduce((total, attempt_) => total + accountedTokens(attempt_.tokens), 0),
    ),
  );
}

/** Derive a ratio only from a complete correct frozen-parity comparison receipt. */
export function summarizeComparisonReceipt(receipt: ComparisonReceipt): ComparisonSummary {
  if (receipt.schema !== 1) fail("schema must be 1");
  if (receipt.model !== COMPARISON_MODEL) fail(`model must be ${String(COMPARISON_MODEL)}`);
  if (receipt.parityRevision !== PARITY_REVISION)
    fail(`parity revision must be ${String(PARITY_REVISION)}`);
  if (!SHA256.test(receipt.rawRunsSha256)) fail("raw runs digest must be lowercase SHA-256");
  const product = receiptTarget(receipt, "sypi");
  const bare = receiptTarget(receipt, "pi");
  if (bare.version !== PI_VERSION) fail(`pi version must be ${PI_VERSION}`);
  const missing = missingParityTools(product.registeredTools);
  if (missing.length > 0) {
    return {
      productMedianTokens: undefined,
      bareMedianTokens: undefined,
      overheadRatio: undefined,
      unavailableReason: `missing parity tools: ${missing.join(", ")}`,
    };
  }
  const productMedianTokens = targetMedian(product);
  const bareMedianTokens = targetMedian(bare);
  if (
    productMedianTokens === undefined ||
    bareMedianTokens === undefined ||
    bareMedianTokens === 0
  ) {
    return {
      productMedianTokens,
      bareMedianTokens,
      overheadRatio: undefined,
      unavailableReason: "all five tasks require three correct attempts per target",
    };
  }
  return {
    productMedianTokens,
    bareMedianTokens,
    overheadRatio: productMedianTokens / bareMedianTokens,
    unavailableReason: undefined,
  };
}
