import { performance } from "node:perf_hooks";

import { renderScene, type SceneRenderStage, type SceneRenderResult } from "@sytui/core";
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
  /** Coverage describes what a diagnostic rendered; it is not a release claim. */
  readonly coverage?: RenderBudgetCoverage;
}

/**
 * Scope of the virtual-row diagnostic.
 *
 * The core currently accepts a virtual surface declaration but does not
 * perform framework-managed node virtualization. The diagnostic therefore
 * owns the row window and renders each bounded window through the public
 * scene, layout, interaction, Unicode, and CellFrame pipeline.
 */
export interface RenderBudgetCoverage extends JsonObject {
  readonly frameworkVirtualization: "not-provided";
  readonly logicalRows: number;
  readonly maxMaterializedRows: number;
  readonly maxSceneNodes: number;
  readonly overscanRows: number;
  readonly rendererPath: "public-renderScene";
  readonly sampledOffsets: readonly number[];
  readonly scenePath: "scene-layout-cellframe";
  readonly totalMaterializedRows: number;
  readonly viewportRows: number;
  readonly windowing: "producer-owned";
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
  const rows = Array.from({ length: VIRTUALIZED_ROW_COUNT }, (_, index) => `row-${index}`);
  const sourceHash = hashJson(rows);
  const windows: JsonValue[] = [];
  const phases: Record<SceneRenderStage, number> = { ...EMPTY_PHASE_MICROS };
  let maxMaterializedRows = 0;
  let totalMaterializedRows = 0;

  for (const offset of VIRTUALIZED_SCROLL_OFFSETS) {
    const window = virtualWindow(
      VIRTUALIZED_ROW_COUNT,
      VIRTUALIZED_VIEWPORT_ROWS,
      VIRTUALIZED_OVERSCAN_ROWS,
      offset,
    );
    const materializedRows = window.end - window.start;
    const execution = renderOne(
      "10k-rows-virtualized-window",
      sceneForRows(
        materializedRows,
        (index) => {
          const row = rows[window.start + index];
          if (row === undefined) throw new Error("virtualized row source returned no row");
          return row;
        },
        "text",
      ),
      { columns: 120, rows: VIRTUALIZED_VIEWPORT_ROWS },
      nowMicros,
      VIRTUALIZED_ROW_COUNT,
      {
        window: {
          end: window.end,
          offset: window.offset,
          start: window.start,
          visibleRows: rows.slice(window.start, window.end),
        },
      },
    );
    addPhases(phases, execution.phaseMicros);
    windows.push(execution.correctness);
    maxMaterializedRows = Math.max(maxMaterializedRows, materializedRows);
    totalMaterializedRows += materializedRows;
  }

  return {
    correctness: {
      logicalRows: VIRTUALIZED_ROW_COUNT,
      maxMaterializedRows,
      overscanRows: VIRTUALIZED_OVERSCAN_ROWS,
      sourceHash,
      totalMaterializedRows,
      viewportRows: VIRTUALIZED_VIEWPORT_ROWS,
      windows,
    },
    coverage: Object.freeze({
      frameworkVirtualization: "not-provided" as const,
      logicalRows: VIRTUALIZED_ROW_COUNT,
      maxMaterializedRows,
      maxSceneNodes: maxMaterializedRows + 1,
      overscanRows: VIRTUALIZED_OVERSCAN_ROWS,
      rendererPath: "public-renderScene" as const,
      sampledOffsets: VIRTUALIZED_SCROLL_OFFSETS,
      scenePath: "scene-layout-cellframe" as const,
      totalMaterializedRows,
      viewportRows: VIRTUALIZED_VIEWPORT_ROWS,
      windowing: "producer-owned" as const,
    }),
    phaseMicros: Object.freeze(phases),
    variant: "10k-rows-producer-windowed-scene",
  };
}

function virtualWindow(
  itemCount: number,
  viewportRows: number,
  overscanRows: number,
  requestedOffset: number,
): Readonly<{ readonly end: number; readonly offset: number; readonly start: number }> {
  const offset = Math.min(Math.max(0, requestedOffset), Math.max(0, itemCount - viewportRows));
  return Object.freeze({
    end: Math.min(itemCount, offset + viewportRows + overscanRows),
    offset,
    start: Math.max(0, offset - overscanRows),
  });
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
      { columns: 120, id: "1", kind: "fullscreen", ownership: "entire-viewport", rows: 40 },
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
