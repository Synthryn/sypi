/**
 * Owner-gated benchmark runner. Validation is offline; `--run` is explicit
 * because it invokes provider-backed commands and may spend credits.
 */
import {
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { archiveBenchmarkRun, type BenchmarkTokenClasses } from "../../../core/benchmark-runs.ts";

export const BENCHMARK_TARGETS = ["jardopi", "pi", "sypi"] as const;

export type BenchmarkTarget = (typeof BENCHMARK_TARGETS)[number];

export interface OwnerRunInputs {
  readonly runId: string;
  readonly corpus: string;
  readonly metric: string;
  readonly model: string;
  readonly repeats: number;
  readonly maxCostUsd: number;
  readonly resultsDir: string;
  readonly commands: Readonly<Record<BenchmarkTarget, readonly [string, ...string[]]>>;
}

export interface BenchmarkResult {
  readonly target: BenchmarkTarget;
  readonly exitCode: number;
  readonly elapsedMs: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly trace?: BenchmarkTokenClasses;
}

export interface CommandRunner {
  (target: BenchmarkTarget, command: readonly [string, ...string[]]): BenchmarkResult;
}

export interface CaseCaps {
  readonly maxCalls: number;
  readonly maxElapsedMs: number;
}

export type CaseOutcome = "complete" | "exhausted-calls" | "exhausted-time";

/** Classify a completed case without letting a cap failure masquerade as success. */
export function caseOutcome(calls: number, elapsedMs: number, caps: CaseCaps): CaseOutcome {
  if (!Number.isInteger(calls) || calls < 0 || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
    throw new Error("invalid benchmark case metrics");
  }
  if (
    !Number.isInteger(caps.maxCalls) ||
    caps.maxCalls < 1 ||
    !Number.isFinite(caps.maxElapsedMs) ||
    caps.maxElapsedMs < 1
  ) {
    throw new Error("invalid benchmark case caps");
  }
  if (calls > caps.maxCalls) return "exhausted-calls";
  if (elapsedMs > caps.maxElapsedMs) return "exhausted-time";
  return "complete";
}

function corpusFiles(root: string, current = root): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const path = join(current, entry.name);
    if (entry.isDirectory()) files.push(...corpusFiles(root, path));
    else if (entry.isFile()) files.push(relative(root, path));
  }
  return files.toSorted();
}

/** Byte-stable fingerprint of one corpus tree; no content is retained. */
export function fingerprintCorpus(root: string): string {
  const hash = createHash("sha256");
  for (const file of corpusFiles(root)) {
    hash.update(file);
    hash.update("\0");
    hash.update(readFileSync(join(root, file)));
    hash.update("\0");
  }
  return hash.digest("hex");
}

/** Materialize one disposable corpus copy and retain the source fingerprint for verification. */
export function isolateCorpus(source: string): {
  readonly workdir: string;
  readonly sourceFingerprint: string;
  dispose(): void;
} {
  const sourceFingerprint = fingerprintCorpus(source);
  const workdir = mkdtempSync(join(tmpdir(), "sypi-edit-bench-case-"));
  cpSync(source, workdir, { recursive: true, force: false });
  return {
    workdir,
    sourceFingerprint,
    dispose: (): void => rmSync(workdir, { recursive: true, force: true }),
  };
}

/** Refuse a run whose source corpus changed, naming the integrity boundary. */
export function assertCorpusUnchanged(source: string, before: string): void {
  if (fingerprintCorpus(source) !== before) throw new Error("benchmark corpus changed during run");
}

interface ArchivedBenchmarkTrace {
  readonly recordedAt: string;
  readonly tokens: BenchmarkTokenClasses;
}

const REQUIRED_INPUTS = [
  "SYPI_BENCH_RUN_ID",
  "SYPI_BENCH_CORPUS",
  "SYPI_BENCH_METRIC",
  "SYPI_BENCH_MODEL",
  "SYPI_BENCH_REPEATS",
  "SYPI_BENCH_MAX_COST_USD",
  "SYPI_BENCH_RESULTS_DIR",
  "SYPI_BENCH_JARDOPI_COMMAND",
  "SYPI_BENCH_PI_COMMAND",
  "SYPI_BENCH_SYPI_COMMAND",
] as const;

function positiveNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

function command(value: string | undefined): readonly [string, ...string[]] | undefined {
  if (value === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      !Array.isArray(parsed) ||
      parsed.length === 0 ||
      !parsed.every((part) => typeof part === "string" && part.length > 0)
    ) {
      return undefined;
    }
    const [first, ...rest] = parsed;
    if (first === undefined) return undefined;
    return [first, ...rest];
  } catch {
    return undefined;
  }
}

function runId(value: string | undefined): string | undefined {
  return value !== undefined && /^[a-z0-9][a-z0-9._-]*$/u.test(value) ? value : undefined;
}

/** Parse the bounded token trace a benchmark target writes to stdout. */
export function parseBenchmarkTokenTrace(stdout: string): BenchmarkTokenClasses | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    const record = parsed as Record<string, unknown>;
    const prefix = record["prefix"];
    const history = record["history"];
    const retries = record["retries"];
    const cacheRead = record["cacheRead"];
    if (
      !isNonNegativeInteger(prefix) ||
      !isNonNegativeInteger(history) ||
      !isNonNegativeInteger(retries) ||
      !isNonNegativeInteger(cacheRead)
    ) {
      return undefined;
    }
    return { prefix, history, retries, cacheRead };
  } catch {
    return undefined;
  }
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Missing values are reported before any external command can begin. */
export function missingOwnerRunInputs(environment: NodeJS.ProcessEnv): string[] {
  return REQUIRED_INPUTS.filter((key) => {
    const value = environment[key];
    return value === undefined || value.length === 0;
  });
}

/** Convert an owner-supplied environment into a bounded, executable plan. */
export function readOwnerRunInputs(environment: NodeJS.ProcessEnv): OwnerRunInputs | undefined {
  if (missingOwnerRunInputs(environment).length > 0) return undefined;
  const repeats = positiveNumber(environment["SYPI_BENCH_REPEATS"]);
  const maxCostUsd = positiveNumber(environment["SYPI_BENCH_MAX_COST_USD"]);
  const id = runId(environment["SYPI_BENCH_RUN_ID"]);
  const jardopi = command(environment["SYPI_BENCH_JARDOPI_COMMAND"]);
  const pi = command(environment["SYPI_BENCH_PI_COMMAND"]);
  const sypi = command(environment["SYPI_BENCH_SYPI_COMMAND"]);
  const corpus = environment["SYPI_BENCH_CORPUS"];
  const metric = environment["SYPI_BENCH_METRIC"];
  const model = environment["SYPI_BENCH_MODEL"];
  const resultsDir = environment["SYPI_BENCH_RESULTS_DIR"];
  if (
    id === undefined ||
    repeats === undefined ||
    maxCostUsd === undefined ||
    jardopi === undefined ||
    pi === undefined ||
    sypi === undefined ||
    corpus === undefined ||
    metric === undefined ||
    model === undefined ||
    resultsDir === undefined
  ) {
    return undefined;
  }
  return {
    runId: id,
    corpus,
    metric,
    model,
    repeats,
    maxCostUsd,
    resultsDir,
    commands: { jardopi, pi, sypi },
  };
}

/** Execute target commands in deterministic roster order; only caller opts into this. */
export function runBenchmark(inputs: OwnerRunInputs, runner: CommandRunner): BenchmarkResult[] {
  const results: BenchmarkResult[] = [];
  for (let repeat = 0; repeat < inputs.repeats; repeat += 1) {
    for (const target of BENCHMARK_TARGETS) results.push(runner(target, inputs.commands[target]));
  }
  return results;
}

/** Archive raw target output only after every result supplies all token classes. */
export function archiveBenchmarkTrace(
  inputs: OwnerRunInputs,
  results: readonly BenchmarkResult[],
  recordedAt: string,
): string {
  if (results.length !== inputs.repeats * BENCHMARK_TARGETS.length) {
    throw new Error("benchmark trace does not contain every target result");
  }
  const tokens: BenchmarkTokenClasses = { prefix: 0, history: 0, retries: 0, cacheRead: 0 };
  for (const result of results) {
    if (result.trace === undefined) throw new Error("benchmark result is missing token classes");
    tokens.prefix += result.trace.prefix;
    tokens.history += result.trace.history;
    tokens.retries += result.trace.retries;
    tokens.cacheRead += result.trace.cacheRead;
  }
  const trace: ArchivedBenchmarkTrace = { recordedAt, tokens };
  return archiveBenchmarkRun({
    runId: inputs.runId,
    recordedAt: trace.recordedAt,
    subject: `${inputs.metric} ${inputs.model}`,
    tokens: trace.tokens,
    raw: { inputs, results },
  });
}

/** Persist exact command output after an owner-triggered run for later review. */
export function writeBenchmarkResults(
  inputs: OwnerRunInputs,
  results: readonly BenchmarkResult[],
): string {
  const path = join(inputs.resultsDir, `run-${inputs.runId}.json`);
  if (existsSync(path)) throw new Error(`benchmark result already exists "${inputs.runId}"`);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify({ inputs, results }, null, 2)}\n`, { mode: 0o600 });
  return path;
}

function localRunner(
  target: BenchmarkTarget,
  commandToRun: readonly [string, ...string[]],
): BenchmarkResult {
  const [file, ...args] = commandToRun;
  const startedAt = performance.now();
  const output = spawnSync(file, args, { encoding: "utf8", shell: false });
  const stdout = output.stdout ?? "";
  const trace = parseBenchmarkTokenTrace(stdout);
  return {
    target,
    exitCode: output.status ?? 1,
    elapsedMs: Math.round(performance.now() - startedAt),
    stdout,
    stderr: output.stderr ?? output.error?.message ?? "",
    ...(trace === undefined ? {} : { trace }),
  };
}

function main(arguments_: readonly string[], environment: NodeJS.ProcessEnv): number {
  if (arguments_.length === 0 || arguments_[0] === "--check") {
    process.stdout.write("benchmark harness: offline fixtures ready\n");
    return 0;
  }
  if (arguments_[0] !== "--run") {
    process.stderr.write("usage: tsx test/bench/harness/isolated.ts [--check|--run]\n");
    return 2;
  }
  const missing = missingOwnerRunInputs(environment);
  const inputs = readOwnerRunInputs(environment);
  if (inputs === undefined) {
    const detail =
      missing.length > 0 ? missing.join(", ") : "valid positive limits and JSON command arrays";
    process.stderr.write(`benchmark run blocked: provide ${detail}\n`);
    return 2;
  }
  const results = runBenchmark(inputs, localRunner);
  const path = writeBenchmarkResults(inputs, results);
  if (results.some((result) => result.exitCode !== 0)) return 1;
  const archivePath = archiveBenchmarkTrace(inputs, results, new Date().toISOString());
  process.stdout.write(`benchmark results stored ${path}; trace archived ${archivePath}\n`);
  return 0;
}

if (process.argv[1]?.endsWith("isolated.ts"))
  process.exitCode = main(process.argv.slice(2), process.env);
