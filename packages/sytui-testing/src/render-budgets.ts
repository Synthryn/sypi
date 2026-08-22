import { performance } from "node:perf_hooks";

import {
  renderScene,
  renderVirtualList,
  VirtualList,
  type SceneRenderStage,
  type SceneRenderResult,
  type VirtualListDataSource,
  type VirtualListWindow,
} from "@sytui/core";
import { createBenchmarkEnvironment, type BenchmarkEnvironmentOptions } from "./benchmarks.ts";
import {
  serializeCanonicalJson,
  sha256Text,
  SYTUI_CORE_REVISION,
  type JsonObject,
  type JsonValue,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";

export const RENDER_BUDGET_REVISION = "0.1" as const;

export const RENDER_BUDGET_WORKLOADS = Object.freeze([
  "no-op",
  "one-cell",
  "rows-1k",
  "rows-10k",
  "long-editor",
  "stream-append",
] as const);

export type RenderBudgetWorkload = (typeof RENDER_BUDGET_WORKLOADS)[number];

export type RenderBudgetOutcome = "not-configured" | "within-budget" | "over-budget";

export interface RenderBudgetLimit {
  readonly p95Micros?: number;
  readonly maxMicros?: number;
}

export interface RenderBudgetExecution {
  readonly variant: string;
  readonly correctness: JsonValue;
  readonly phaseMicros: Readonly<Record<SceneRenderStage, number>>;
  /** Deterministic shape counters; these are not allocator or wall-time claims. */
  readonly metrics?: RenderBudgetMetrics;
  /** Coverage describes what a diagnostic rendered; it is not a release claim. */
  readonly coverage?: RenderBudgetCoverage;
}

/**
 * Stable render-shape counters for local regression checks.
 *
 * These counters describe the work admitted to the reference pipeline. They
 * intentionally exclude process memory, allocator events, and elapsed time;
 * those measurements require a dedicated benchmark host.
 */
export interface RenderBudgetMetrics extends JsonObject {
  readonly frameCells: number;
  readonly maxMaterializedRows: number;
  readonly renderPasses: number;
}

/** Scope of the public VirtualList diagnostic. */
export interface RenderBudgetCoverage extends JsonObject {
  readonly frameworkVirtualization: "core-virtual-list";
  readonly invalidationReasons: readonly string[];
  readonly lazySourceAccess: "materialized-range";
  readonly logicalRows: number;
  readonly maxMaterializedRows: number;
  readonly maxSceneNodes: number;
  readonly overscanRows: number;
  readonly operations: readonly string[];
  readonly rendererPath: "public-renderVirtualList";
  readonly revisionSequence: readonly string[];
  readonly sampledOffsets: readonly number[];
  readonly scenePath: "virtual-list-scene-layout-cellframe";
  readonly sourceCalls: JsonObject;
  readonly totalMaterializedRows: number;
  readonly viewportRows: number;
  readonly windowing: "framework-owned";
}

export type RenderBudgetRunner = (
  workloadId: RenderBudgetWorkload,
  nowMicros: () => number,
) => RenderBudgetExecution;

export interface RenderBudgetRunOptions {
  readonly workloads?: readonly RenderBudgetWorkload[];
  readonly samples?: number;
  readonly warmup?: number;
  readonly environment?: BenchmarkEnvironmentOptions;
  readonly budgets?: Partial<Record<RenderBudgetWorkload, RenderBudgetLimit>>;
  /** Diagnostic-only runner override for hermetic tests and alternate hosts. */
  readonly runner?: RenderBudgetRunner;
  /** Monotonic microseconds; defaults to performance.now and never gates release. */
  readonly nowMicros?: () => number;
}

export interface RenderBudgetMeasurement {
  readonly workloadId: RenderBudgetWorkload;
  readonly variant: string;
  readonly coverage: RenderBudgetCoverage | null;
  readonly samplesMicros: readonly number[];
  readonly p50Micros: number;
  readonly p95Micros: number;
  readonly maxMicros: number;
  readonly phaseMicros: Readonly<Record<SceneRenderStage, number>>;
  readonly metrics: RenderBudgetMetrics | null;
  readonly correctnessHash: string;
  readonly budget: RenderBudgetLimit | null;
  readonly budgetOutcome: RenderBudgetOutcome;
}

export interface RenderBudgetReport {
  readonly revision: typeof RENDER_BUDGET_REVISION;
  readonly environment: ReturnType<typeof createBenchmarkEnvironment>;
  readonly dedicatedHost: false;
  readonly budgetsEnforced: false;
  readonly timing: Readonly<{
    readonly status: "diagnostic";
    readonly source: "performance.now" | "injected-monotonic-clock";
  }>;
  readonly correctnessHash: string;
  readonly measurements: readonly RenderBudgetMeasurement[];
}

export class RenderBudgetFailure extends Error {
  readonly code:
    | "SYTUI_RENDER_BUDGET_INVALID_RUN"
    | "SYTUI_RENDER_BUDGET_CLOCK_FAILED"
    | "SYTUI_RENDER_BUDGET_CORRECTNESS_MISMATCH"
    | "SYTUI_RENDER_BUDGET_WORKLOAD_FAILED";

  constructor(code: RenderBudgetFailure["code"], message: string) {
    super(message);
    this.name = "RenderBudgetFailure";
    this.code = code;
  }
}

const RENDER_STAGES: readonly SceneRenderStage[] = Object.freeze([
  "admission",
  "layout",
  "unicode",
  "composition",
  "interaction",
]);

const EMPTY_PHASE_MICROS: Readonly<Record<SceneRenderStage, number>> = Object.freeze({
  admission: 0,
  composition: 0,
  interaction: 0,
  layout: 0,
  unicode: 0,
});

const DEFAULT_EDITOR_TEXT = "line with cafe\u0301, 界, and 👨‍👩‍👧‍👦\n";
const STREAM_CHUNKS = Object.freeze([
  "first ",
  "second ",
  "界 ",
  "third ",
  "fourth ",
  "fifth ",
  "sixth ",
  "seventh",
]);

const VIRTUALIZED_ROW_COUNT = 10_000;
const VIRTUALIZED_VIEWPORT_ROWS = 40;
const VIRTUALIZED_OVERSCAN_ROWS = 4;
const VIRTUALIZED_SCROLL_OFFSETS = Object.freeze([0, 1, 2_500, 4_980, 7_500, 9_960]);
const VIRTUALIZED_RESIZED_VIEWPORT = Object.freeze({ columns: 80, rows: 20 });

export function runRenderBudgetDiagnostics(
  options: RenderBudgetRunOptions = {},
): RenderBudgetReport {
  const workloads = normalizeWorkloads(options.workloads);
  const samples = boundedCount(options.samples ?? 3, "samples", 1, 100);
  const warmup = boundedCount(options.warmup ?? 1, "warmup", 0, 10);
  const nowSource =
    options.nowMicros === undefined ? "performance.now" : "injected-monotonic-clock";
  const clock = monotonicClock(options.nowMicros ?? defaultNowMicros);
  const runner = options.runner ?? runDefaultRenderBudgetWorkload;
  const budgets = normalizeBudgets(options.budgets);
  const environment = createBenchmarkEnvironment(options.environment);
  const measurements = workloads.map((workloadId) =>
    measureWorkload(workloadId, samples, warmup, runner, clock, budgets[workloadId]),
  );
  const correctnessHash = sha256Text(
    serializeCanonicalJson(
      measurements.map((measurement) => ({
        correctnessHash: measurement.correctnessHash,
        coverage: measurement.coverage,
        metrics: measurement.metrics,
        variant: measurement.variant,
        workloadId: measurement.workloadId,
      })),
    ),
  );
  return Object.freeze({
    budgetsEnforced: false as const,
    correctnessHash,
    dedicatedHost: false as const,
    environment,
    measurements: Object.freeze(measurements),
    revision: RENDER_BUDGET_REVISION,
    timing: Object.freeze({ status: "diagnostic" as const, source: nowSource }),
  });
}

function measureWorkload(
  workloadId: RenderBudgetWorkload,
  samples: number,
  warmup: number,
  runner: RenderBudgetRunner,
  nowMicros: () => number,
  budget: RenderBudgetLimit | undefined,
): RenderBudgetMeasurement {
  for (let index = 0; index < warmup; index += 1) {
    runWorkload(workloadId, runner, nowMicros);
  }
  const samplesMicros: number[] = [];
  const phases: Record<SceneRenderStage, number> = { ...EMPTY_PHASE_MICROS };
  let correctnessHash: string | undefined;
  let coverage: RenderBudgetCoverage | null = null;
  let coverageHash: string | undefined;
  let metrics: RenderBudgetMetrics | null = null;
  let metricsHash: string | undefined;
  let variant = "default";
  for (let index = 0; index < samples; index += 1) {
    const started = nowMicros();
    const execution = runWorkload(workloadId, runner, nowMicros);
    const elapsed = nowMicros() - started;
    if (!Number.isFinite(elapsed) || elapsed < 0) {
      throw new RenderBudgetFailure(
        "SYTUI_RENDER_BUDGET_CLOCK_FAILED",
        `${workloadId} returned a negative or non-finite sample duration`,
      );
    }
    samplesMicros.push(Math.round(elapsed));
    variant = execution.variant;
    for (const phase of RENDER_STAGES) {
      const elapsedPhase = execution.phaseMicros[phase];
      if (!Number.isFinite(elapsedPhase) || elapsedPhase < 0) {
        throw new RenderBudgetFailure(
          "SYTUI_RENDER_BUDGET_WORKLOAD_FAILED",
          `${workloadId} returned an invalid ${phase} phase duration`,
        );
      }
      phases[phase] = Math.min(Number.MAX_SAFE_INTEGER, phases[phase] + Math.round(elapsedPhase));
    }
    const currentHash = hashJson(execution.correctness);
    if (correctnessHash === undefined) correctnessHash = currentHash;
    else if (correctnessHash !== currentHash) {
      throw new RenderBudgetFailure(
        "SYTUI_RENDER_BUDGET_CORRECTNESS_MISMATCH",
        `${workloadId} produced different correctness hashes across samples`,
      );
    }
    const currentCoverage = execution.coverage ?? null;
    const currentCoverageHash = hashJson(currentCoverage);
    if (coverageHash === undefined) {
      coverageHash = currentCoverageHash;
      coverage = currentCoverage;
    } else if (coverageHash !== currentCoverageHash) {
      throw new RenderBudgetFailure(
        "SYTUI_RENDER_BUDGET_CORRECTNESS_MISMATCH",
        `${workloadId} changed coverage across samples`,
      );
    }
    const currentMetrics = execution.metrics ?? null;
    const currentMetricsHash = hashJson(currentMetrics);
    if (metricsHash === undefined) {
      metricsHash = currentMetricsHash;
      metrics = currentMetrics;
    } else if (metricsHash !== currentMetricsHash) {
      throw new RenderBudgetFailure(
        "SYTUI_RENDER_BUDGET_CORRECTNESS_MISMATCH",
        `${workloadId} changed deterministic metrics across samples`,
      );
    }
  }
  const p50Micros = percentile(samplesMicros, 0.5);
  const p95Micros = percentile(samplesMicros, 0.95);
  const maxMicros = percentile(samplesMicros, 1);
  return Object.freeze({
    budget: budget === undefined ? null : budget,
    budgetOutcome: budgetOutcome(budget, p95Micros, maxMicros),
    coverage,
    correctnessHash: correctnessHash ?? hashJson(null),
    maxMicros,
    metrics: metrics === null ? null : Object.freeze(metrics),
    p50Micros,
    p95Micros,
    phaseMicros: Object.freeze(phases),
    samplesMicros: Object.freeze(samplesMicros),
    variant,
    workloadId,
  });
}

function runWorkload(
  workloadId: RenderBudgetWorkload,
  runner: RenderBudgetRunner,
  nowMicros: () => number,
): RenderBudgetExecution {
  try {
    const execution = runner(workloadId, nowMicros);
    if (typeof execution.variant !== "string" || execution.variant.length === 0) {
      throw new Error("runner returned an empty variant");
    }
    if (execution.phaseMicros === null || typeof execution.phaseMicros !== "object") {
      throw new Error("runner returned no phase measurements");
    }
    return execution;
  } catch (cause: unknown) {
    if (cause instanceof RenderBudgetFailure) throw cause;
    const detail = cause instanceof Error ? cause.message : "unknown failure";
    throw new RenderBudgetFailure(
      "SYTUI_RENDER_BUDGET_WORKLOAD_FAILED",
      `${workloadId} failed: ${detail}`,
    );
  }
}

function budgetOutcome(
  budget: RenderBudgetLimit | undefined,
  p95Micros: number,
  maxMicros: number,
): RenderBudgetOutcome {
  if (budget === undefined) return "not-configured";
  if (budget.p95Micros !== undefined && p95Micros > budget.p95Micros) return "over-budget";
  if (budget.maxMicros !== undefined && maxMicros > budget.maxMicros) return "over-budget";
  return "within-budget";
}

function normalizeWorkloads(
  workloads: readonly RenderBudgetWorkload[] | undefined,
): readonly RenderBudgetWorkload[] {
  const selected = workloads ?? RENDER_BUDGET_WORKLOADS;
  if (selected.length === 0 || selected.length > RENDER_BUDGET_WORKLOADS.length) {
    throw new RenderBudgetFailure(
      "SYTUI_RENDER_BUDGET_INVALID_RUN",
      `workloads must contain one through ${RENDER_BUDGET_WORKLOADS.length} entries`,
    );
  }
  const seen = new Set<RenderBudgetWorkload>();
  for (const workload of selected) {
    if (!RENDER_BUDGET_WORKLOADS.includes(workload)) {
      throw new RenderBudgetFailure(
        "SYTUI_RENDER_BUDGET_INVALID_RUN",
        `unsupported render budget workload ${workload}`,
      );
    }
    if (seen.has(workload)) {
      throw new RenderBudgetFailure(
        "SYTUI_RENDER_BUDGET_INVALID_RUN",
        `render budget workload ${workload} is duplicated`,
      );
    }
    seen.add(workload);
  }
  return Object.freeze([...selected]);
}

function normalizeBudgets(
  budgets: Partial<Record<RenderBudgetWorkload, RenderBudgetLimit>> | undefined,
): Partial<Record<RenderBudgetWorkload, RenderBudgetLimit>> {
  if (budgets === undefined) return {};
  const normalized: Partial<Record<RenderBudgetWorkload, RenderBudgetLimit>> = {};
  for (const [workload, value] of Object.entries(budgets)) {
    if (!isRenderBudgetWorkload(workload)) {
      throw new RenderBudgetFailure(
        "SYTUI_RENDER_BUDGET_INVALID_RUN",
        `unsupported render budget limit ${workload}`,
      );
    }
    if (value === undefined) continue;
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new RenderBudgetFailure(
        "SYTUI_RENDER_BUDGET_INVALID_RUN",
        `${workload} budget must be a plain object`,
      );
    }
    for (const [name, limit] of Object.entries(value)) {
      if (name !== "p95Micros" && name !== "maxMicros") {
        throw new RenderBudgetFailure(
          "SYTUI_RENDER_BUDGET_INVALID_RUN",
          `unsupported ${workload} budget field ${name}`,
        );
      }
      if (!Number.isSafeInteger(limit) || limit < 0) {
        throw new RenderBudgetFailure(
          "SYTUI_RENDER_BUDGET_INVALID_RUN",
          `${workload} ${name} must be a non-negative safe integer`,
        );
      }
    }
    if (value.p95Micros === undefined && value.maxMicros === undefined) {
      throw new RenderBudgetFailure(
        "SYTUI_RENDER_BUDGET_INVALID_RUN",
        `${workload} budget must define p95Micros or maxMicros`,
      );
    }
    normalized[workload] = Object.freeze({ ...value });
  }
  return Object.freeze(normalized);
}

function isRenderBudgetWorkload(value: string): value is RenderBudgetWorkload {
  return RENDER_BUDGET_WORKLOADS.some((workload) => workload === value);
}

function boundedCount(value: number, label: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new RenderBudgetFailure(
      "SYTUI_RENDER_BUDGET_INVALID_RUN",
      `${label} must be an integer from ${minimum} through ${maximum}`,
    );
  }
  return value;
}

function monotonicClock(read: () => number): () => number {
  let previous: number | undefined;
  return (): number => {
    let value: number;
    try {
      value = read();
    } catch (cause: unknown) {
      const detail = cause instanceof Error ? cause.message : "unknown failure";
      throw new RenderBudgetFailure("SYTUI_RENDER_BUDGET_CLOCK_FAILED", `clock failed: ${detail}`);
    }
    if (!Number.isFinite(value) || value < 0 || (previous !== undefined && value < previous)) {
      throw new RenderBudgetFailure(
        "SYTUI_RENDER_BUDGET_CLOCK_FAILED",
        "clock must return finite non-negative monotonic microseconds",
      );
    }
    previous = value;
    return value;
  };
}

function defaultNowMicros(): number {
  return performance.now() * 1_000;
}

function percentile(values: readonly number[], ratio: number): number {
  const ordered = values.toSorted((left, right) => left - right);
  if (ordered.length === 0) return 0;
  const index = Math.min(ordered.length - 1, Math.max(0, Math.ceil(ordered.length * ratio) - 1));
  return ordered[index] ?? 0;
}

function hashJson(value: JsonValue): string {
  return sha256Text(serializeCanonicalJson(value));
}

function runDefaultRenderBudgetWorkload(
  workloadId: RenderBudgetWorkload,
  nowMicros: () => number,
): RenderBudgetExecution {
  switch (workloadId) {
    case "no-op":
      return renderOne(
        "empty-view",
        sceneForRows(0, () => ""),
        { columns: 20, rows: 4 },
        nowMicros,
      );
    case "one-cell":
      return renderOne(
        "one-cell",
        sceneForRows(1, () => "x"),
        { columns: 1, rows: 1 },
        nowMicros,
      );
    case "rows-1k":
      return renderOne(
        "1k-rows",
        sceneForRows(1_000, (index) => `row-${index}`),
        {
          columns: 120,
          rows: 40,
        },
        nowMicros,
      );
    case "rows-10k":
      return runVirtualizedRows10k(nowMicros);
    case "long-editor":
      return renderOne(
        "long-editor-8k",
        inputScene(DEFAULT_EDITOR_TEXT.repeat(256)),
        { columns: 120, rows: 40 },
        nowMicros,
      );
    case "stream-append": {
      let text = "";
      const frames: JsonValue[] = [];
      const phases: Record<SceneRenderStage, number> = { ...EMPTY_PHASE_MICROS };
      for (const chunk of STREAM_CHUNKS) {
        text += chunk;
        const execution = renderOne(
          "stream-append",
          textScene(text),
          { columns: 120, rows: 40 },
          nowMicros,
        );
        frames.push(execution.correctness);
        addPhases(phases, execution.phaseMicros);
      }
      return {
        correctness: frames,
        phaseMicros: Object.freeze(phases),
        variant: "stream-append-8-chunks",
      };
    }
  }
}

function runVirtualizedRows10k(nowMicros: () => number): RenderBudgetExecution {
  const initialCalls = { getItem: 0, getKey: 0 };
  const updatedCalls = { getItem: 0, getKey: 0 };
  const initialSource = virtualRowsSource("row", initialCalls);
  const updatedSource = virtualRowsSource("updated-row", updatedCalls);
  const list = new VirtualList({
    overscan: VIRTUALIZED_OVERSCAN_ROWS,
    source: initialSource,
    viewport: { columns: 120, rows: VIRTUALIZED_VIEWPORT_ROWS },
  });
  const windows: JsonValue[] = [];
  const operations: string[] = [];
  const invalidationReasons: string[] = [];
  const revisions: string[] = [];
  const phases: Record<SceneRenderStage, number> = { ...EMPTY_PHASE_MICROS };
  let metrics: RenderBudgetMetrics | undefined;
  let maxMaterializedRows = 0;
  let totalMaterializedRows = 0;

  const recordFrame = (
    operation: "materialize" | "scroll" | "resize" | "update",
    frame: VirtualListFrame,
  ): void => {
    const { execution, window } = frame;
    addPhases(phases, execution.phaseMicros);
    metrics = addRenderMetrics(metrics, execution.metrics);
    windows.push({ operation, window: execution.correctness });
    operations.push(operation);
    invalidationReasons.push(window.invalidationReason);
    revisions.push(window.revision.toString());
    maxMaterializedRows = Math.max(maxMaterializedRows, window.rows.length);
    totalMaterializedRows += window.rows.length;
  };

  recordFrame("materialize", renderVirtualListFrame(list, "10k-rows-virtual-list", nowMicros));

  for (const offset of VIRTUALIZED_SCROLL_OFFSETS) {
    requireVirtualWindow(list.scrollTo(offset));
    recordFrame("scroll", renderVirtualListFrame(list, "10k-rows-virtual-list", nowMicros));
  }

  requireVirtualWindow(list.resize(VIRTUALIZED_RESIZED_VIEWPORT));
  recordFrame("resize", renderVirtualListFrame(list, "10k-rows-virtual-list", nowMicros));

  requireVirtualWindow(list.update(updatedSource));
  recordFrame("update", renderVirtualListFrame(list, "10k-rows-virtual-list", nowMicros));

  return {
    correctness: {
      initialSourceHash: hashJson({ count: VIRTUALIZED_ROW_COUNT, prefix: "row" }),
      logicalRows: VIRTUALIZED_ROW_COUNT,
      maxMaterializedRows,
      operations,
      overscanRows: VIRTUALIZED_OVERSCAN_ROWS,
      revisions,
      sourceCalls: {
        initial: initialCalls,
        updated: updatedCalls,
      },
      totalMaterializedRows,
      updatedSourceHash: hashJson({ count: VIRTUALIZED_ROW_COUNT, prefix: "updated-row" }),
      viewportRows: VIRTUALIZED_VIEWPORT_ROWS,
      windows,
    },
    coverage: Object.freeze({
      frameworkVirtualization: "core-virtual-list" as const,
      invalidationReasons: Object.freeze(invalidationReasons),
      lazySourceAccess: "materialized-range" as const,
      logicalRows: VIRTUALIZED_ROW_COUNT,
      maxMaterializedRows,
      maxSceneNodes: maxMaterializedRows + 1,
      operations: Object.freeze(operations),
      overscanRows: VIRTUALIZED_OVERSCAN_ROWS,
      rendererPath: "public-renderVirtualList" as const,
      revisionSequence: Object.freeze(revisions),
      sampledOffsets: VIRTUALIZED_SCROLL_OFFSETS,
      scenePath: "virtual-list-scene-layout-cellframe" as const,
      sourceCalls: Object.freeze({
        initial: Object.freeze({ ...initialCalls }),
        updated: Object.freeze({ ...updatedCalls }),
      }),
      totalMaterializedRows,
      viewportRows: VIRTUALIZED_VIEWPORT_ROWS,
      windowing: "framework-owned" as const,
    }),
    metrics,
    phaseMicros: Object.freeze(phases),
    variant: "10k-rows-core-virtual-list",
  };
}

interface VirtualListSourceCalls {
  getItem: number;
  getKey: number;
}

function virtualRowsSource(
  prefix: string,
  calls: VirtualListSourceCalls,
): VirtualListDataSource<string> {
  return {
    count: VIRTUALIZED_ROW_COUNT,
    getItem: (index) => {
      calls.getItem += 1;
      return `${prefix}-${index}`;
    },
    getKey: (index) => {
      calls.getKey += 1;
      return `key-${index}`;
    },
  };
}

interface VirtualListFrame {
  readonly execution: RenderBudgetExecution;
  readonly window: VirtualListWindow<string>;
}

function renderVirtualListFrame(
  list: VirtualList<string>,
  variant: string,
  nowMicros: () => number,
): VirtualListFrame {
  const result = renderVirtualList(
    list,
    (window) =>
      sceneForRows(
        window.rows.length,
        (index) => {
          const row = window.rows[index];
          if (row === undefined) throw new Error(`virtual list omitted materialized row ${index}`);
          return row.item;
        },
        "text",
        window.viewport,
      ),
    {
      metrics: { now: () => nowMicros() / 1_000 },
      viewport: list.viewport,
    },
  );
  if (!result.ok) throw new Error(`virtual list render returned ${result.error.code}`);
  const windowResult = list.materialize();
  if (!windowResult.ok)
    throw new Error(`virtual list materialize returned ${windowResult.error.code}`);
  const window = windowResult.value;
  return {
    execution: {
      correctness: {
        cells: result.value.frame.cells.length,
        frameHash: result.value.frame.frameHash,
        invalidationEpoch: window.invalidationEpoch.toString(),
        invalidationReason: window.invalidationReason,
        layoutPlacements: result.value.layout.placements.length,
        logicalRows: window.totalCount,
        materializedRows: window.rows.length,
        offset: window.offset,
        revision: window.revision.toString(),
        sceneNodes: window.rows.length + 1,
        spans: result.value.frame.spans.length,
      },
      metrics: {
        frameCells: result.value.frame.cells.length,
        maxMaterializedRows: window.rows.length,
        renderPasses: 1,
      },
      phaseMicros: sceneMetrics(result.value),
      variant,
    },
    window,
  };
}

function requireVirtualWindow(
  result: ReturnType<VirtualList<string>["materialize"]>,
): VirtualListWindow<string> {
  if (!result.ok) throw new Error(`virtual list operation returned ${result.error.code}`);
  return result.value;
}

function renderOne(
  variant: string,
  scene: SceneSnapshot,
  viewport: { readonly columns: number; readonly rows: number },
  nowMicros: () => number,
  logicalRows = scene.nodes.length - 1,
  metadata?: JsonObject,
): RenderBudgetExecution {
  const result = renderScene(scene, {
    metrics: { now: () => nowMicros() / 1_000 },
    viewport,
  });
  if (!result.ok) {
    throw new Error(`render returned ${result.error.code}`);
  }
  return {
    correctness:
      metadata === undefined
        ? {
            cells: result.value.frame.cells.length,
            frameHash: result.value.frame.frameHash,
            layoutPlacements: result.value.layout.placements.length,
            logicalRows,
            sceneNodes: scene.nodes.length,
            spans: result.value.frame.spans.length,
          }
        : {
            cells: result.value.frame.cells.length,
            frameHash: result.value.frame.frameHash,
            layoutPlacements: result.value.layout.placements.length,
            logicalRows,
            metadata,
            sceneNodes: scene.nodes.length,
            spans: result.value.frame.spans.length,
          },
    phaseMicros: sceneMetrics(result.value),
    metrics: {
      frameCells: result.value.frame.cells.length,
      maxMaterializedRows: logicalRows,
      renderPasses: 1,
    },
    variant,
  };
}

function sceneMetrics(result: SceneRenderResult): Readonly<Record<SceneRenderStage, number>> {
  const metrics = result.metrics;
  if (metrics === undefined) return EMPTY_PHASE_MICROS;
  return Object.freeze({
    admission: Math.max(0, Math.round(metrics.stages.admission * 1_000)),
    composition: Math.max(0, Math.round(metrics.stages.composition * 1_000)),
    interaction: Math.max(0, Math.round(metrics.stages.interaction * 1_000)),
    layout: Math.max(0, Math.round(metrics.stages.layout * 1_000)),
    unicode: Math.max(0, Math.round(metrics.stages.unicode * 1_000)),
  });
}

function addPhases(
  target: Record<SceneRenderStage, number>,
  source: Readonly<Record<SceneRenderStage, number>>,
): void {
  for (const phase of RENDER_STAGES) {
    target[phase] = Math.min(Number.MAX_SAFE_INTEGER, target[phase] + source[phase]);
  }
}

function addRenderMetrics(
  target: RenderBudgetMetrics | undefined,
  source: RenderBudgetMetrics | undefined,
): RenderBudgetMetrics {
  if (source === undefined) throw new Error("render workload omitted deterministic metrics");
  if (target === undefined) return source;
  return Object.freeze({
    frameCells: Math.min(Number.MAX_SAFE_INTEGER, target.frameCells + source.frameCells),
    maxMaterializedRows: Math.max(target.maxMaterializedRows, source.maxMaterializedRows),
    renderPasses: Math.min(Number.MAX_SAFE_INTEGER, target.renderPasses + source.renderPasses),
  });
}

function textScene(text: string): SceneSnapshot {
  return sceneForRows(1, () => text, "text");
}

function inputScene(value: string): SceneSnapshot {
  return sceneForRows(1, () => value, "input");
}

function sceneForRows(
  count: number,
  text: (index: number) => string,
  kind: "text" | "input" = "text",
  viewport: { readonly columns: number; readonly rows: number } = { columns: 120, rows: 40 },
): SceneSnapshot {
  const children: string[] = [];
  const nodes: SceneNode[] = [
    {
      bindings: [],
      children,
      id: "1",
      kind: "View",
      portalTarget: null,
      props: { kind: "view", label: "render budget" },
      semantics: null,
      style: sceneStyle(false, false),
    },
  ];
  for (let index = 0; index < count; index += 1) {
    const id = String(index + 2);
    children.push(id);
    nodes.push({
      bindings: [],
      children: [],
      id,
      kind: kind === "input" ? "Input" : "Text",
      portalTarget: null,
      props:
        kind === "input"
          ? { kind: "input", multiline: false, placeholder: "", value: text(index) }
          : { kind: "text", selectable: false, text: text(index) },
      semantics: null,
      style: sceneStyle(kind === "input", true),
    });
  }
  return {
    baseRevision: null,
    nodes,
    revision: "1",
    roots: [{ nodeId: "1", surfaceId: "1" }],
    sessionGeneration: "1",
    spec: { contractId: "sytui.core", revision: SYTUI_CORE_REVISION },
    surfaces: [
      {
        columns: viewport.columns,
        id: "1",
        kind: "fullscreen",
        ownership: "entire-viewport",
        rows: viewport.rows,
      },
    ],
  };
}

function sceneStyle(focusable: boolean, child: boolean): SceneNode["style"] {
  return {
    interaction: { disabled: false, focusable, pointerEvents: "auto" },
    layout: {
      direction: "column",
      gap: 0,
      height: child ? { kind: "auto" } : { kind: "fraction", weight: 1 },
      overflow: "clip",
      padding: 0,
      width: { kind: "fraction", weight: 1 },
    },
    paint: { background: "default", emphasis: [], foreground: "default" },
  };
}
