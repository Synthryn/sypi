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
import {
  archiveBenchmarkRun,
  type BenchmarkTokenClasses,
} from "../../../tooling/bench/benchmark-runs.ts";

export const BENCHMARK_TARGETS = ["jardopi", "pi", "sypi"] as const;
export const REQUIRED_CHEAP_MODEL = "openrouter/deepseek/deepseek-v4-flash";

export type BenchmarkTarget = (typeof BENCHMARK_TARGETS)[number];
export type BenchmarkModelTier = "cheap" | "frontier";

export interface BenchmarkModel {
  readonly id: string;
  readonly tier: BenchmarkModelTier;
}

export interface BenchmarkCorpus {
  readonly id: string;
  readonly path: string;
  readonly tasks: readonly string[];
}

export interface OwnerRunInputs {
  readonly runId: string;
  readonly corpora: readonly BenchmarkCorpus[];
  readonly metric: string;
  readonly models: readonly BenchmarkModel[];
  readonly repeats: number;
  readonly maxCostUsd: number;
  readonly caps: CaseCaps;
  readonly resultsDir: string;
  readonly commands: Readonly<Record<BenchmarkTarget, readonly [string, ...string[]]>>;
}

export interface BenchmarkSelection {
  readonly target: BenchmarkTarget;
  readonly model: string;
  readonly modelTier: BenchmarkModelTier;
  readonly corpus: string;
  readonly corpusPath: string;
  readonly task: string;
  readonly sample: number;
}

export interface BenchmarkResult {
  readonly selection: BenchmarkSelection;
  readonly exitCode: number;
  readonly elapsedMs: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly trace?: BenchmarkTokenClasses;
  readonly calls?: number;
  readonly outcome?: CaseOutcome;
}

export interface CommandRunner {
  (
    selection: BenchmarkSelection,
    command: readonly [string, ...string[]],
  ): Omit<BenchmarkResult, "selection">;
}

export interface ConfidenceInterval {
  readonly confidence: 0.95;
  readonly low: number;
  readonly high: number;
}

export interface BenchmarkSummary {
  readonly target: BenchmarkTarget;
  readonly model: string;
  readonly modelTier: BenchmarkModelTier;
  readonly corpus: string;
  readonly task: string;
  readonly samples: number;
  readonly succeeded: number;
  readonly successRate: number;
  readonly successInterval: ConfidenceInterval;
  readonly meanElapsedMs: number;
  readonly elapsedInterval: ConfidenceInterval;
  readonly meanCalls: number;
  readonly loopingExhaustions: number;
  readonly loopingRate: number;
  readonly loopingInterval: ConfidenceInterval;
  readonly timeExhaustions: number;
}

export interface BenchmarkReport {
  readonly design: {
    readonly corpora: number;
    readonly tasks: number;
    readonly models: number;
    readonly repeats: number;
    readonly observations: number;
  };
  readonly summaries: readonly BenchmarkSummary[];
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
  "SYPI_BENCH_CORPORA",
  "SYPI_BENCH_METRIC",
  "SYPI_BENCH_MODELS",
  "SYPI_BENCH_REPEATS",
  "SYPI_BENCH_MAX_COST_USD",
  "SYPI_BENCH_MAX_CALLS",
  "SYPI_BENCH_MAX_ELAPSED_MS",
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

function nonEmptyStrings(value: unknown): string[] | undefined {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((entry) => typeof entry === "string" && entry.length > 0)
  ) {
    return undefined;
  }
  const strings = value as string[];
  return new Set(strings).size === strings.length ? strings.toSorted() : undefined;
}

function modelList(value: string | undefined): BenchmarkModel[] | undefined {
  if (value === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length === 0) return undefined;
    const models: BenchmarkModel[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return undefined;
      const record = entry as Record<string, unknown>;
      const id = record["id"];
      const tier = record["tier"];
      if (typeof id !== "string" || id.length === 0 || (tier !== "cheap" && tier !== "frontier")) {
        return undefined;
      }
      models.push({ id, tier });
    }
    const ids = models.map((model) => model.id);
    if (new Set(ids).size !== ids.length) return undefined;
    return models.toSorted((left, right) =>
      left.tier === right.tier
        ? left.id.localeCompare(right.id)
        : left.tier.localeCompare(right.tier),
    );
  } catch {
    return undefined;
  }
}

function corpusList(value: string | undefined): BenchmarkCorpus[] | undefined {
  if (value === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return undefined;
    const corpora: BenchmarkCorpus[] = [];
    for (const entry of parsed) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return undefined;
      const record = entry as Record<string, unknown>;
      const id = record["id"];
      const path = record["path"];
      const tasks = nonEmptyStrings(record["tasks"]);
      if (
        typeof id !== "string" ||
        id.length === 0 ||
        typeof path !== "string" ||
        path.length === 0 ||
        tasks === undefined
      ) {
        return undefined;
      }
      corpora.push({ id, path, tasks });
    }
    const ids = corpora.map((corpus) => corpus.id);
    const paths = corpora.map((corpus) => corpus.path);
    if (new Set(ids).size !== ids.length || new Set(paths).size !== paths.length) return undefined;
    return corpora.toSorted((left, right) => left.id.localeCompare(right.id));
  } catch {
    return undefined;
  }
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

/** Read the command's observed tool-call count without trusting a claimed outcome. */
export function parseBenchmarkCallCount(stdout: string): number | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    const calls = (parsed as Record<string, unknown>)["calls"];
    return isNonNegativeInteger(calls) ? calls : undefined;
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
  const maxCalls = positiveNumber(environment["SYPI_BENCH_MAX_CALLS"]);
  const maxElapsedMs = positiveNumber(environment["SYPI_BENCH_MAX_ELAPSED_MS"]);
  const id = runId(environment["SYPI_BENCH_RUN_ID"]);
  const jardopi = command(environment["SYPI_BENCH_JARDOPI_COMMAND"]);
  const pi = command(environment["SYPI_BENCH_PI_COMMAND"]);
  const sypi = command(environment["SYPI_BENCH_SYPI_COMMAND"]);
  const corpora = corpusList(environment["SYPI_BENCH_CORPORA"]);
  const metric = environment["SYPI_BENCH_METRIC"];
  const models = modelList(environment["SYPI_BENCH_MODELS"]);
  const resultsDir = environment["SYPI_BENCH_RESULTS_DIR"];
  const taskCount = corpora?.reduce((total, corpus) => total + corpus.tasks.length, 0);
  if (
    id === undefined ||
    repeats === undefined ||
    repeats < 4 ||
    maxCostUsd === undefined ||
    maxCalls === undefined ||
    !Number.isSafeInteger(maxCalls) ||
    maxElapsedMs === undefined ||
    jardopi === undefined ||
    pi === undefined ||
    sypi === undefined ||
    corpora === undefined ||
    corpora.length < 2 ||
    taskCount === undefined ||
    taskCount < 4 ||
    metric === undefined ||
    models === undefined ||
    models.length < 2 ||
    !models.some((model) => model.tier === "frontier") ||
    !models.some((model) => model.tier === "cheap" && model.id === REQUIRED_CHEAP_MODEL) ||
    models.some((model) => model.tier === "cheap" && model.id !== REQUIRED_CHEAP_MODEL) ||
    resultsDir === undefined
  ) {
    return undefined;
  }
  return {
    runId: id,
    corpora,
    metric,
    models,
    repeats,
    maxCostUsd,
    caps: { maxCalls, maxElapsedMs },
    resultsDir,
    commands: { jardopi, pi, sypi },
  };
}

/** Expand an owner-approved design into a stable, complete measurement matrix. */
export function benchmarkSelections(inputs: OwnerRunInputs): BenchmarkSelection[] {
  const selections: BenchmarkSelection[] = [];
  for (const model of inputs.models.toSorted((left, right) =>
    left.tier === right.tier
      ? left.id.localeCompare(right.id)
      : left.tier.localeCompare(right.tier),
  )) {
    for (const corpus of inputs.corpora.toSorted((left, right) =>
      left.id.localeCompare(right.id),
    )) {
      for (const task of corpus.tasks.toSorted()) {
        for (const target of BENCHMARK_TARGETS) {
          for (let sample = 1; sample <= inputs.repeats; sample += 1) {
            selections.push({
              target,
              model: model.id,
              modelTier: model.tier,
              corpus: corpus.id,
              corpusPath: corpus.path,
              task,
              sample,
            });
          }
        }
      }
    }
  }
  return selections;
}

/** Execute target commands in deterministic matrix order; only caller opts into this. */
export function runBenchmark(inputs: OwnerRunInputs, runner: CommandRunner): BenchmarkResult[] {
  return benchmarkSelections(inputs).map((selection) => ({
    selection,
    ...runner(selection, inputs.commands[selection.target]),
  }));
}

function rounded(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function wilsonInterval(succeeded: number, samples: number): ConfidenceInterval {
  const z = 1.959963984540054;
  const rate = succeeded / samples;
  const denominator = 1 + (z * z) / samples;
  const centre = rate + (z * z) / (2 * samples);
  const margin = z * Math.sqrt((rate * (1 - rate) + (z * z) / (4 * samples)) / samples);
  return {
    confidence: 0.95,
    low: rounded((centre - margin) / denominator),
    high: rounded((centre + margin) / denominator),
  };
}

const T95 = [0, 12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262] as const;

function meanInterval(values: readonly number[]): { mean: number; interval: ConfidenceInterval } {
  const mean = values.reduce((total, value) => total + value, 0) / values.length;
  const variance =
    values.reduce((total, value) => total + (value - mean) ** 2, 0) / (values.length - 1);
  const critical = T95[values.length - 1] ?? 1.96;
  const margin = critical * Math.sqrt(variance / values.length);
  return {
    mean: rounded(mean),
    interval: {
      confidence: 0.95,
      low: rounded(Math.max(0, mean - margin)),
      high: rounded(mean + margin),
    },
  };
}

function selectionKey(selection: BenchmarkSelection, includeSample: boolean): string {
  const fields = [selection.target, selection.model, selection.corpus, selection.task];
  if (includeSample) fields.push(String(selection.sample));
  return fields.join("\0");
}

/** Build complete per-cell statistics, refusing missing or duplicate observations. */
export function createBenchmarkReport(
  inputs: OwnerRunInputs,
  results: readonly BenchmarkResult[],
): BenchmarkReport {
  const selections = benchmarkSelections(inputs);
  const expected = new Set(selections.map((selection) => selectionKey(selection, true)));
  const observed = new Map<string, BenchmarkResult>();
  for (const result of results) {
    const key = selectionKey(result.selection, true);
    if (!expected.has(key) || observed.has(key)) {
      throw new Error("benchmark results do not match the approved matrix");
    }
    if (
      result.calls === undefined ||
      !isNonNegativeInteger(result.calls) ||
      result.outcome === undefined
    ) {
      throw new Error("benchmark result is missing bounded call metrics");
    }
    observed.set(key, result);
  }
  if (observed.size !== expected.size) {
    throw new Error("benchmark results do not contain every approved matrix sample");
  }

  const groups = new Map<string, BenchmarkResult[]>();
  for (const selection of selections) {
    const result = observed.get(selectionKey(selection, true));
    if (result === undefined) {
      throw new Error("benchmark results do not contain every approved matrix sample");
    }
    const key = selectionKey(selection, false);
    const group = groups.get(key) ?? [];
    group.push(result);
    groups.set(key, group);
  }
  const summaries = [...groups.values()].map((group) => {
    const first = group[0];
    if (first === undefined) throw new Error("benchmark summary group is empty");
    const succeeded = group.filter(
      (result) => result.exitCode === 0 && result.outcome === "complete",
    ).length;
    const loopingExhaustions = group.filter(
      (result) => result.outcome === "exhausted-calls",
    ).length;
    const elapsed = meanInterval(group.map((result) => result.elapsedMs));
    const meanCalls = rounded(
      group.reduce((total, result) => total + (result.calls ?? 0), 0) / group.length,
    );
    return {
      target: first.selection.target,
      model: first.selection.model,
      modelTier: first.selection.modelTier,
      corpus: first.selection.corpus,
      task: first.selection.task,
      samples: group.length,
      succeeded,
      successRate: rounded(succeeded / group.length),
      successInterval: wilsonInterval(succeeded, group.length),
      meanElapsedMs: elapsed.mean,
      elapsedInterval: elapsed.interval,
      meanCalls,
      loopingExhaustions,
      loopingRate: rounded(loopingExhaustions / group.length),
      loopingInterval: wilsonInterval(loopingExhaustions, group.length),
      timeExhaustions: group.filter((result) => result.outcome === "exhausted-time").length,
    };
  });
  return {
    design: {
      corpora: inputs.corpora.length,
      tasks: inputs.corpora.reduce((total, corpus) => total + corpus.tasks.length, 0),
      models: inputs.models.length,
      repeats: inputs.repeats,
      observations: results.length,
    },
    summaries,
  };
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** Render sample sizes and confidence bounds without reducing cells to bare medians. */
export function renderBenchmarkReport(report: BenchmarkReport): string {
  const lines = [
    "| target | tier | model | corpus | task | n | success (95% CI) | calls/case | loop/call-cap (95% CI) | time cap | elapsed ms (95% CI) |",
    "| --- | --- | --- | --- | --- | ---: | --- | ---: | --- | ---: | --- |",
  ];
  for (const summary of report.summaries) {
    lines.push(
      `| ${summary.target} | ${summary.modelTier} | ${summary.model} | ${summary.corpus} | ${summary.task} | ${summary.samples} | ` +
        `${summary.succeeded}/${summary.samples} ${percent(summary.successRate)} ` +
        `[${percent(summary.successInterval.low)}, ${percent(summary.successInterval.high)}] | ` +
        `${summary.meanCalls} | ${summary.loopingExhaustions}/${summary.samples} ` +
        `${percent(summary.loopingRate)} [${percent(summary.loopingInterval.low)}, ${percent(summary.loopingInterval.high)}] | ` +
        `${summary.timeExhaustions} | ` +
        `${summary.meanElapsedMs} [${summary.elapsedInterval.low}, ${summary.elapsedInterval.high}] |`,
    );
  }
  return lines.join("\n");
}

/** Archive raw target output only after every result supplies all token classes. */
export function archiveBenchmarkTrace(
  inputs: OwnerRunInputs,
  results: readonly BenchmarkResult[],
  recordedAt: string,
): string {
  const report = createBenchmarkReport(inputs, results);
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
    subject: `${inputs.metric} ${inputs.models.map((model) => model.id).join(", ")}`,
    tokens: trace.tokens,
    raw: { inputs, results, report },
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
  const report = createBenchmarkReport(inputs, results);
  writeFileSync(path, `${JSON.stringify({ inputs, results, report }, null, 2)}\n`, { mode: 0o600 });
  return path;
}

/** Store both the owner-visible report and immutable local raw evidence. */
export function persistBenchmarkRun(
  inputs: OwnerRunInputs,
  results: readonly BenchmarkResult[],
  recordedAt: string,
): { readonly resultsPath: string; readonly archivePath: string } {
  const resultsPath = writeBenchmarkResults(inputs, results);
  const archivePath = archiveBenchmarkTrace(inputs, results, recordedAt);
  return { resultsPath, archivePath };
}

function localRunner(
  selection: BenchmarkSelection,
  commandToRun: readonly [string, ...string[]],
  caps: CaseCaps,
): Omit<BenchmarkResult, "selection"> {
  const [file, ...args] = commandToRun;
  const startedAt = performance.now();
  const output = spawnSync(file, args, {
    encoding: "utf8",
    shell: false,
    timeout: caps.maxElapsedMs,
    env: {
      ...process.env,
      SYPI_BENCH_CORPUS: selection.corpusPath,
      SYPI_BENCH_TASK: selection.task,
      SYPI_BENCH_MODEL: selection.model,
      SYPI_BENCH_SAMPLE: String(selection.sample),
    },
  });
  const elapsedMs = Math.round(performance.now() - startedAt);
  const stdout = output.stdout ?? "";
  const trace = parseBenchmarkTokenTrace(stdout);
  const calls = parseBenchmarkCallCount(stdout);
  const timedOut = (output.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  const outcome = timedOut
    ? "exhausted-time"
    : calls === undefined
      ? undefined
      : caseOutcome(calls, elapsedMs, caps);
  return {
    exitCode: output.status ?? 1,
    elapsedMs,
    stdout,
    stderr: output.stderr ?? output.error?.message ?? "",
    ...(trace === undefined ? {} : { trace }),
    ...(calls === undefined ? {} : { calls }),
    ...(outcome === undefined ? {} : { outcome }),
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
  const results = runBenchmark(inputs, (selection, commandToRun) =>
    localRunner(selection, commandToRun, inputs.caps),
  );
  const persisted = persistBenchmarkRun(inputs, results, new Date().toISOString());
  if (results.some((result) => result.exitCode !== 0 || result.outcome !== "complete")) return 1;
  process.stdout.write(`${renderBenchmarkReport(createBenchmarkReport(inputs, results))}\n`);
  process.stdout.write(
    `benchmark results stored ${persisted.resultsPath}; trace archived ${persisted.archivePath}\n`,
  );
  return 0;
}

if (process.argv[1]?.endsWith("isolated.ts"))
  process.exitCode = main(process.argv.slice(2), process.env);
