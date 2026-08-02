/** Offline validation for the owner-run bare-host rebaseline receipt. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const BARE_HOST_MODEL = "openrouter/deepseek/deepseek-v4-flash";
export const BARE_HOST_VERSION = "0.82.1";

export interface BareHostAttempt {
  readonly correct: boolean;
  readonly rawOutputSha256: string;
  readonly tokens: number;
}

/** Local-only raw input used to derive a content-free owner receipt. */
export interface BareHostCaptureAttempt {
  readonly correct: boolean;
  readonly rawOutput: string;
  readonly tokens: number;
}

export interface BareHostCaptureTask {
  readonly attempts: readonly [
    BareHostCaptureAttempt,
    BareHostCaptureAttempt,
    BareHostCaptureAttempt,
  ];
  readonly id: string;
  readonly prompt: string;
}

export interface BareHostRebaselineCapture {
  readonly runId: string;
  readonly tasks: readonly BareHostCaptureTask[];
}

export interface BareHostTaskResult {
  readonly attempts: readonly [BareHostAttempt, BareHostAttempt, BareHostAttempt];
  readonly id: string;
  readonly promptSha256: string;
}

export interface BareHostRebaselineReceipt {
  readonly model: typeof BARE_HOST_MODEL;
  readonly rawRunsSha256: string;
  readonly runId: string;
  readonly schema: 1;
  readonly target: "pi";
  readonly tasks: readonly BareHostTaskResult[];
  readonly version: typeof BARE_HOST_VERSION;
}

export interface BareHostRebaselineSummary {
  readonly failedTaskIds: readonly string[];
  readonly passedTasks: number;
  readonly totalTasks: number;
  readonly totalTokens: number;
}

const SHA256 = /^[a-f0-9]{64}$/u;
const RUN_ID = /^[a-z0-9][a-z0-9._-]*$/u;
const TASK_ID = /^[a-z0-9][a-z0-9._-]*$/u;

function fail(message: string): never {
  throw new Error(`bare-host rebaseline receipt: ${message}`);
}

function record(value: unknown, name: string): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    fail(`${name} must be object`);
  return value as Readonly<Record<string, unknown>>;
}

function string(value: unknown, name: string): string {
  if (typeof value !== "string") fail(`${name} must be string`);
  return value;
}

function sha256(value: unknown, name: string): string {
  const parsed = string(value, name);
  if (!SHA256.test(parsed)) fail(`${name} must be lowercase SHA-256`);
  return parsed;
}

function digest(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/**
 * Derive a shareable receipt from owner-local raw runs. The source capture is
 * never written here: the receipt retains only deterministic digests.
 */
export function captureBareHostRebaseline(
  capture: BareHostRebaselineCapture,
): BareHostRebaselineReceipt {
  const rawRuns = JSON.stringify({
    target: "pi",
    version: BARE_HOST_VERSION,
    model: BARE_HOST_MODEL,
    runId: capture.runId,
    tasks: capture.tasks.map((task) => ({
      id: task.id,
      prompt: task.prompt,
      attempts: task.attempts.map((entry) => ({
        correct: entry.correct,
        rawOutput: entry.rawOutput,
        tokens: entry.tokens,
      })),
    })),
  });
  return parseBareHostRebaselineReceipt({
    schema: 1,
    target: "pi",
    version: BARE_HOST_VERSION,
    model: BARE_HOST_MODEL,
    runId: capture.runId,
    rawRunsSha256: digest(rawRuns),
    tasks: capture.tasks.map((task) => ({
      id: task.id,
      promptSha256: digest(task.prompt),
      attempts: task.attempts.map((entry) => ({
        correct: entry.correct,
        tokens: entry.tokens,
        rawOutputSha256: digest(entry.rawOutput),
      })),
    })),
  });
}

function attempt(value: unknown, name: string): BareHostAttempt {
  const parsed = record(value, name);
  const correct = parsed["correct"];
  const tokens = parsed["tokens"];
  if (typeof correct !== "boolean") fail(`${name}.correct must be boolean`);
  if (typeof tokens !== "number" || !Number.isSafeInteger(tokens) || tokens < 0)
    fail(`${name}.tokens must be non-negative integer`);
  return {
    correct,
    tokens,
    rawOutputSha256: sha256(parsed["rawOutputSha256"], `${name}.rawOutputSha256`),
  };
}

/** Parse one owner-produced receipt without reading raw outputs or making network requests. */
export function parseBareHostRebaselineReceipt(value: unknown): BareHostRebaselineReceipt {
  const parsed = record(value, "receipt");
  const keys = Object.keys(parsed);
  const expected = ["model", "rawRunsSha256", "runId", "schema", "target", "tasks", "version"];
  if (keys.length !== expected.length || expected.some((key) => !keys.includes(key))) {
    fail("must contain only required fields");
  }
  if (parsed["schema"] !== 1) fail("schema must be 1");
  if (parsed["target"] !== "pi") fail("target must be pi");
  if (parsed["version"] !== BARE_HOST_VERSION) fail(`version must be ${BARE_HOST_VERSION}`);
  if (parsed["model"] !== BARE_HOST_MODEL) fail(`model must be ${BARE_HOST_MODEL}`);
  const runId = string(parsed["runId"], "runId");
  if (!RUN_ID.test(runId)) fail("runId has invalid characters");
  if (!Array.isArray(parsed["tasks"]) || parsed["tasks"].length === 0)
    fail("tasks must be non-empty array");
  const taskIds = new Set<string>();
  const tasks = parsed["tasks"].map((taskValue, index): BareHostTaskResult => {
    const task = record(taskValue, `tasks[${index}]`);
    const id = string(task["id"], `tasks[${index}].id`);
    if (!TASK_ID.test(id) || taskIds.has(id))
      fail(`tasks[${index}].id must be unique safe identifier`);
    taskIds.add(id);
    if (!Array.isArray(task["attempts"]) || task["attempts"].length !== 3) {
      fail(`tasks[${index}].attempts must contain exactly 3 runs`);
    }
    const rawAttempts = task["attempts"];
    const first = attempt(rawAttempts[0], `tasks[${index}].attempts[0]`);
    const second = attempt(rawAttempts[1], `tasks[${index}].attempts[1]`);
    const third = attempt(rawAttempts[2], `tasks[${index}].attempts[2]`);
    return {
      id,
      promptSha256: sha256(task["promptSha256"], `tasks[${index}].promptSha256`),
      attempts: [first, second, third],
    };
  });
  return {
    schema: 1,
    target: "pi",
    version: BARE_HOST_VERSION,
    model: BARE_HOST_MODEL,
    runId,
    rawRunsSha256: sha256(parsed["rawRunsSha256"], "rawRunsSha256"),
    tasks,
  };
}

/** Derive token total and explicit accuracy-floor failures from validated raw outcomes. */
export function summarizeBareHostRebaseline(
  receipt: BareHostRebaselineReceipt,
): BareHostRebaselineSummary {
  const failedTaskIds = receipt.tasks
    .filter((task) => !task.attempts.every((entry) => entry.correct))
    .map((task) => task.id);
  return {
    totalTasks: receipt.tasks.length,
    passedTasks: receipt.tasks.length - failedTaskIds.length,
    failedTaskIds,
    totalTokens: receipt.tasks
      .flatMap((task) => task.attempts)
      .reduce((sum, entry) => sum + entry.tokens, 0),
  };
}

/** Verify a receipt against owner-local raw runs without sending them anywhere. */
export function verifyBareHostRebaselineCapture(
  capture: BareHostRebaselineCapture,
  receipt: unknown,
): BareHostRebaselineReceipt {
  const expected = captureBareHostRebaseline(capture);
  const parsed = parseBareHostRebaselineReceipt(receipt);
  if (JSON.stringify(parsed) !== JSON.stringify(expected)) {
    fail("does not match the supplied local raw runs");
  }
  return parsed;
}

function main(arguments_: readonly string[]): number {
  if (arguments_.length === 1 && arguments_[0] === "--check") {
    process.stdout.write("bare-host rebaseline: receipt schema ready\n");
    return 0;
  }
  if (arguments_.length !== 1) {
    process.stderr.write(
      "usage: tsx test/bench/harness/bare-host-rebaseline.ts [--check|receipt.json]\n",
    );
    return 2;
  }
  const receiptPath = arguments_[0];
  if (receiptPath === undefined) return 2;
  const receipt = parseBareHostRebaselineReceipt(JSON.parse(readFileSync(receiptPath, "utf8")));
  process.stdout.write(`${JSON.stringify(summarizeBareHostRebaseline(receipt))}\n`);
  return 0;
}

if (process.argv[1]?.endsWith("bare-host-rebaseline.ts"))
  process.exitCode = main(process.argv.slice(2));
