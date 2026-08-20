import { cpus, totalmem } from "node:os";
import { performance } from "node:perf_hooks";

import {
  composeCellFrame,
  createRetainedHost,
  fixed,
  flex,
  frameFromUnicode,
  renderUnicode,
  solveLayout,
  type LayoutNode,
  type RetainedHost,
  type UnicodeRenderResult,
} from "@sytui/core";
import {
  serializeCanonicalJson,
  sha256Text,
  validateContractValue,
  type BenchmarkEnvironment,
  type BenchmarkResult,
  type CellFrame,
  type ContractResult,
  type JsonValue,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";

export const BENCHMARK_REVISION = "0.1" as const;

export type TierAWorkload = "W00" | "W01" | "W02" | "W03" | "W04" | "W07" | "W08" | "W09";

export const TIER_A_WORKLOADS: readonly TierAWorkload[] = Object.freeze([
  "W00",
  "W01",
  "W02",
  "W03",
  "W04",
  "W07",
  "W08",
  "W09",
]);

export type BenchmarkPhase =
  | "admission"
  | "layout"
  | "unicode"
  | "composition"
  | "interaction"
  | "adapter";

export interface BenchmarkCounters {
  readonly nodesVisited: number;
  readonly cellsScanned: number;
  readonly queuePeak: number;
  readonly allocations: number;
  readonly bytes: number;
  readonly writeCalls: number;
  readonly changedCells: number;
}

export interface BenchmarkMeasurement {
  readonly workloadId: TierAWorkload;
  readonly variant: string;
  readonly result: BenchmarkResult;
  readonly phases: Readonly<Record<BenchmarkPhase, number>>;
  readonly counters: BenchmarkCounters;
  readonly samplesMicros: readonly number[];
}

export type BenchmarkRecord = BenchmarkResult;

export interface TierABenchmarkReport {
  readonly benchmarkRevision: typeof BENCHMARK_REVISION;
  readonly tier: "A";
  readonly environment: BenchmarkEnvironment;
  readonly dedicatedHost: false;
  readonly wallTimeBudgetsEnforced: false;
  readonly artifactHash: string;
  readonly correctnessHash: string;
  readonly measurements: readonly BenchmarkMeasurement[];
}

export interface BenchmarkEnvironmentOptions {
  readonly environmentId?: string;
  readonly os?: string;
  readonly architecture?: string;
  readonly cpu?: string;
  readonly memoryBytes?: number;
  readonly runtime?: string;
  readonly compiler?: string;
  readonly powerPolicy?: string;
  readonly routeHash?: string;
  readonly artifactHash?: string;
  readonly clock?: string;
}

export interface BenchmarkRunOptions {
  readonly workloads?: readonly TierAWorkload[];
  readonly samples?: number;
  readonly warmup?: number;
  readonly environment?: BenchmarkEnvironmentOptions;
  readonly adapterProbe?: BenchmarkAdapterProbe;
  /**
   * Supplies monotonic microseconds for hermetic benchmark evidence. The
   * default is the process monotonic clock and is intended for diagnostics.
   */
  readonly nowMicros?: () => number;
  /**
   * Resource sampling is opt-in for deterministic runs. The default preserves
   * the diagnostic RSS and CPU counters used by the original Tier A harness.
   */
  readonly sampleResources?: boolean;
}

export interface BenchmarkAdapterResult {
  readonly correctness: JsonValue;
  readonly counters: BenchmarkCounters;
}

export type BenchmarkAdapterProbe = (nodeCount: number) => BenchmarkAdapterResult;

export class BenchmarkFailure extends Error {
  readonly code:
    | "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE"
    | "SYTUI_BENCHMARK_CORRECTNESS_MISMATCH"
    | "SYTUI_BENCHMARK_INVALID_MEASUREMENT"
    | "SYTUI_BENCHMARK_WORKLOAD_FAILED";

  constructor(code: BenchmarkFailure["code"], message: string) {
    super(message);
    this.name = "BenchmarkFailure";
    this.code = code;
  }
}

interface WorkloadExecution {
  readonly variant: string;
  readonly correctness: JsonValue;
  readonly phases: Readonly<Record<BenchmarkPhase, number>>;
  readonly counters: BenchmarkCounters;
}

interface MutableCounters {
  nodesVisited: number;
  cellsScanned: number;
  queuePeak: number;
  allocations: number;
  bytes: number;
  writeCalls: number;
  changedCells: number;
}

type ResultLike<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: Readonly<{ readonly code: string }> }>;

const PHASES: readonly BenchmarkPhase[] = Object.freeze([
  "admission",
  "layout",
  "unicode",
  "composition",
  "interaction",
  "adapter",
]);

const MIXED_TEXT = "ASCII cafe\u0301 界🙂 family: 👨‍👩‍👧‍👦 नमस्ते\tend\nnext";
const ZERO_HASH = "0".repeat(64);

function wallClockMicros(): number {
  return Math.max(0, Math.round(performance.now() * 1000));
}

export function createBenchmarkEnvironment(
  options: BenchmarkEnvironmentOptions = {},
): BenchmarkEnvironment {
  const cpu = cpus()[0]?.model ?? "unknown cpu";
  const nodeVersion = process.versions.node;
  const artifactHash = options.artifactHash ?? sha256Text("sytui-benchmark:0.1");
  return Object.freeze({
    environmentId: options.environmentId ?? "local-undedicated",
    os: options.os ?? `${process.platform} ${process.release.name}`,
    architecture: options.architecture ?? process.arch,
    cpu: options.cpu ?? cpu,
    memoryBytes: options.memoryBytes ?? totalmem(),
    runtime: options.runtime ?? `Node ${nodeVersion}`,
    compiler: options.compiler ?? "TypeScript native-free reference",
    powerPolicy: options.powerPolicy ?? "undetermined",
    routeHash: options.routeHash ?? sha256Text("headless-memory-route"),
    artifactHash,
    clock: options.clock ?? "performance.now monotonic; no wall-time gate",
  });
}

export function validateBenchmarkRecord(record: BenchmarkResult): ContractResult<BenchmarkResult> {
  const validated = validateContractValue("BenchmarkResult", record);
  if (!validated.ok) return validated;
  return Object.freeze({ ok: true as const, value: record });
}

export function runTierABenchmarks(options: BenchmarkRunOptions = {}): TierABenchmarkReport {
  const workloads = options.workloads ?? TIER_A_WORKLOADS;
  if (workloads.length === 0 || workloads.length > TIER_A_WORKLOADS.length) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      `workloads must contain one through ${TIER_A_WORKLOADS.length} entries`,
    );
  }
  for (let index = 0; index < workloads.length; index += 1) {
    if (workloads.indexOf(workloads[index]) !== index) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
        "workloads must not contain duplicate IDs",
      );
    }
  }
  const samples = boundedCount(options.samples ?? 3, "samples", 1, 100);
  const warmup = boundedCount(options.warmup ?? 1, "warmup", 0, 10);
  const nowMicros = options.nowMicros ?? wallClockMicros;
  const sampleResources = options.sampleResources ?? true;
  const environment = createBenchmarkEnvironment(options.environment);
  const validEnvironment = validateContractValue("BenchmarkEnvironment", environment);
  if (!validEnvironment.ok) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      `benchmark environment is invalid: ${validEnvironment.error.code}`,
    );
  }
  const measurements: BenchmarkMeasurement[] = [];

  for (const workloadId of workloads) {
    if (!TIER_A_WORKLOADS.includes(workloadId)) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
        `unsupported Tier A workload ${workloadId}`,
      );
    }
    if (workloadId === "W09" && options.adapterProbe === undefined) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE",
        "W09 requires the native JSX adapter probe",
      );
    }
    measurements.push(
      measureWorkload(
        workloadId,
        samples,
        warmup,
        options.adapterProbe,
        environment.environmentId,
        nowMicros,
        sampleResources,
      ),
    );
  }

  const correctnessPayload: JsonValue = measurements.map((measurement) => ({
    result: measurement.result.correctnessHash,
    workloadId: measurement.workloadId,
    variant: measurement.variant,
  }));
  const correctnessHash = sha256Text(serializeCanonicalJson(correctnessPayload));
  const artifactHash = sha256Text(
    serializeCanonicalJson({
      benchmarkRevision: BENCHMARK_REVISION,
      environment: { ...environment },
      workloads: workloads as readonly string[],
    }),
  );
  return Object.freeze({
    benchmarkRevision: BENCHMARK_REVISION,
    tier: "A",
    environment,
    dedicatedHost: false,
    wallTimeBudgetsEnforced: false,
    artifactHash,
    correctnessHash,
    measurements: Object.freeze(measurements),
  });
}

function measureWorkload(
  workloadId: TierAWorkload,
  samples: number,
  warmup: number,
  adapterProbe: BenchmarkAdapterProbe | undefined,
  environmentId: string,
  nowMicros: () => number,
  sampleResources: boolean,
): BenchmarkMeasurement {
  for (let index = 0; index < warmup; index += 1) {
    executeWorkload(workloadId, adapterProbe, nowMicros);
  }

  const timings: number[] = [];
  const phaseTotals = emptyPhases();
  const counterTotals = emptyCounters();
  let correctnessHash: string | null = null;
  let variant = "default";
  let peakRss = 0;
  let cpuMicros = 0;

  for (let index = 0; index < samples; index += 1) {
    const beforeCpu = sampleResources ? process.cpuUsage() : undefined;
    const beforeRss = sampleResources ? process.memoryUsage().rss : 0;
    const started = nowMicros();
    let execution: WorkloadExecution;
    try {
      execution = executeWorkload(workloadId, adapterProbe, nowMicros);
    } catch (cause: unknown) {
      if (cause instanceof BenchmarkFailure) throw cause;
      const detail = cause instanceof Error ? cause.message : "unknown failure";
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        `${workloadId} failed: ${detail}`,
      );
    }
    const elapsed = Math.max(0, Math.round(nowMicros() - started));
    const afterCpu =
      sampleResources && beforeCpu !== undefined ? process.cpuUsage(beforeCpu) : null;
    const afterRss = sampleResources ? process.memoryUsage().rss : 0;
    timings.push(elapsed);
    peakRss = Math.max(peakRss, beforeRss, afterRss);
    if (afterCpu !== null) cpuMicros += afterCpu.user + afterCpu.system;
    variant = execution.variant;
    for (const phaseName of PHASES) phaseTotals[phaseName] += execution.phases[phaseName];
    addCounters(counterTotals, execution.counters);

    const currentHash = hashJson(execution.correctness);
    if (correctnessHash === null) correctnessHash = currentHash;
    else if (correctnessHash !== currentHash) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_CORRECTNESS_MISMATCH",
        `${workloadId} produced different correctness hashes across samples`,
      );
    }
  }

  const result: BenchmarkResult = {
    allocations: Math.max(0, Math.round(counterTotals.allocations / samples)),
    artifactHash: sha256Text(`${BENCHMARK_REVISION}:${workloadId}:${variant}`),
    benchmarkRevision: BENCHMARK_REVISION,
    bytes: Math.max(0, Math.round(counterTotals.bytes / samples)),
    changedCells: Math.max(0, Math.round(counterTotals.changedCells / samples)),
    correctnessHash: correctnessHash ?? ZERO_HASH,
    cpuMicros: Math.max(0, cpuMicros),
    environmentId,
    maxMicros: percentile(timings, 1),
    p50Micros: percentile(timings, 0.5),
    p95Micros: percentile(timings, 0.95),
    p99Micros: percentile(timings, 0.99),
    queuePeak: Math.max(0, Math.round(counterTotals.queuePeak / samples)),
    rssBytes: peakRss,
    samples,
    status: "available",
    workloadId,
    writeCalls: Math.max(0, Math.round(counterTotals.writeCalls / samples)),
  };
  const valid = validateBenchmarkRecord(result);
  if (!valid.ok) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      `${workloadId} produced an invalid BenchmarkResult: ${valid.error.code}`,
    );
  }
  return Object.freeze({
    counters: averageCounters(counterTotals, samples),
    phases: averagePhases(phaseTotals, samples),
    result,
    samplesMicros: Object.freeze([...timings]),
    variant,
    workloadId,
  });
}

function executeWorkload(
  workloadId: TierAWorkload,
  adapterProbe: BenchmarkAdapterProbe | undefined,
  nowMicros: () => number,
): WorkloadExecution {
  switch (workloadId) {
    case "W00":
      return runW00(nowMicros);
    case "W01":
      return runW01(nowMicros);
    case "W02":
      return runW02(nowMicros);
    case "W03":
      return runW03(nowMicros);
    case "W04":
      return runW04(nowMicros);
    case "W07":
      return runW07(nowMicros);
    case "W08":
      return runW08(nowMicros);
    case "W09":
      return runW09(adapterProbe, nowMicros);
  }
}

function emptyPhases(): Record<BenchmarkPhase, number> {
  return {
    adapter: 0,
    admission: 0,
    composition: 0,
    interaction: 0,
    layout: 0,
    unicode: 0,
  };
}

function emptyCounters(): MutableCounters {
  return {
    allocations: 0,
    bytes: 0,
    cellsScanned: 0,
    changedCells: 0,
    nodesVisited: 0,
    queuePeak: 0,
    writeCalls: 0,
  };
}

function addCounters(target: MutableCounters, source: BenchmarkCounters): void {
  target.allocations += source.allocations;
  target.bytes += source.bytes;
  target.cellsScanned += source.cellsScanned;
  target.changedCells += source.changedCells;
  target.nodesVisited += source.nodesVisited;
  target.queuePeak = Math.max(target.queuePeak, source.queuePeak);
  target.writeCalls += source.writeCalls;
}

function averageCounters(source: MutableCounters, samples: number): BenchmarkCounters {
  return Object.freeze({
    allocations: Math.max(0, Math.round(source.allocations / samples)),
    bytes: Math.max(0, Math.round(source.bytes / samples)),
    cellsScanned: Math.max(0, Math.round(source.cellsScanned / samples)),
    changedCells: Math.max(0, Math.round(source.changedCells / samples)),
    nodesVisited: Math.max(0, Math.round(source.nodesVisited / samples)),
    queuePeak: source.queuePeak,
    writeCalls: Math.max(0, Math.round(source.writeCalls / samples)),
  });
}

function averagePhases(
  source: Record<BenchmarkPhase, number>,
  samples: number,
): Readonly<Record<BenchmarkPhase, number>> {
  const result = emptyPhases();
  for (const phaseName of PHASES)
    result[phaseName] = Math.max(0, Math.round(source[phaseName] / samples));
  return Object.freeze(result);
}

function percentile(values: readonly number[], ratio: number): number {
  if (values.length === 0) return 0;
  const index = Math.min(values.length - 1, Math.max(0, Math.ceil(values.length * ratio) - 1));
  const ordered = [...values];
  for (let position = 0; position <= index; position += 1) {
    let smallest = position;
    for (let candidate = position + 1; candidate < ordered.length; candidate += 1) {
      if ((ordered[candidate] ?? 0) < (ordered[smallest] ?? 0)) smallest = candidate;
    }
    const value = ordered[position];
    ordered[position] = ordered[smallest] ?? 0;
    ordered[smallest] = value ?? 0;
  }
  return ordered[index] ?? 0;
}

function boundedCount(value: number, label: string, minimum: number, maximum: number): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      `${label} must be an integer from ${minimum} through ${maximum}`,
    );
  }
  return value;
}

function hashJson(value: JsonValue): string {
  return sha256Text(serializeCanonicalJson(value));
}

function phase<Value>(
  phases: Record<BenchmarkPhase, number>,
  name: BenchmarkPhase,
  nowMicros: () => number,
  work: () => Value,
): Value {
  const started = nowMicros();
  try {
    return work();
  } finally {
    phases[name] += Math.max(0, Math.round(nowMicros() - started));
  }
}

function requireValue<Value>(result: ResultLike<Value>, operation: string): Value {
  if (!result.ok) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `${operation} returned ${result.error.code}`,
    );
  }
  return result.value;
}

function baseCounters(): MutableCounters {
  return emptyCounters();
}

function sceneStyle(focusable: boolean): SceneNode["style"] {
  return {
    layout: {
      direction: "column",
      width: { kind: "auto" },
      height: { kind: "auto" },
      gap: 0,
      padding: 0,
      overflow: "visible",
    },
    paint: { foreground: "text", background: "canvas", emphasis: [] },
    interaction: { disabled: false, focusable, pointerEvents: "auto" },
  };
}

function sceneFor(
  count: number,
  revision: string,
  baseRevision: string | null,
  mutation: number,
): SceneSnapshot {
  const bounded = boundedCount(count, "scene nodes", 1, 5_000);
  const children: string[] = [];
  const nodes: SceneNode[] = [];
  for (let index = 0; index < bounded; index += 1) {
    const id = String(index + 1);
    if (index > 0) children.push(id);
    const isRoot = index === 0;
    const isFocusable = index === 1;
    const text = mutation > 0 && index <= mutation ? `changed-${index}` : `node-${index}`;
    nodes.push({
      bindings: isFocusable
        ? [
            {
              actionId: "10",
              commandId: "dialog.open",
              disabled: false,
              keyboardRoutes: [{ keys: ["Enter"] }],
              pointerRoutes: [{ button: "primary", gesture: "activate" }],
              title: "open dialog",
            },
          ]
        : [],
      children: [],
      id,
      kind: isRoot ? "View" : "Text",
      portalTarget: null,
      props: isRoot
        ? { kind: "view", label: "benchmark" }
        : { kind: "text", selectable: false, text },
      semantics: isRoot
        ? {
            description: null,
            live: "off",
            name: "benchmark",
            relationships: [],
            role: "application",
            sensitive: false,
            state: { checked: null, disabled: false, expanded: null, selected: false },
            value: null,
          }
        : isFocusable
          ? {
              description: null,
              live: "off",
              name: "open",
              relationships: [],
              role: "button",
              sensitive: false,
              state: { checked: null, disabled: false, expanded: null, selected: false },
              value: null,
            }
          : null,
      style: sceneStyle(isFocusable),
    });
  }
  const root = nodes[0];
  if (root === undefined)
    throw new BenchmarkFailure("SYTUI_BENCHMARK_WORKLOAD_FAILED", "root missing");
  nodes[0] = Object.freeze({ ...root, children: Object.freeze(children) });
  return Object.freeze({
    baseRevision,
    nodes: Object.freeze(nodes.map((node) => Object.freeze(node))),
    revision,
    roots: Object.freeze([{ nodeId: "1", surfaceId: "1" }]),
    sessionGeneration: "1",
    spec: { contractId: "sytui.core" as const, revision: "0.2" as const },
    surfaces: Object.freeze([
      {
        columns: 120,
        id: "1",
        kind: "fullscreen" as const,
        ownership: "entire-viewport" as const,
        rows: 40,
      },
    ]),
  });
}

function drainHost(host: RetainedHost, counters: MutableCounters): void {
  counters.queuePeak = Math.max(counters.queuePeak, host.state.scheduler.queue.length);
  while (host.state.scheduler.queue.length > 0) {
    requireValue(host.reduceNext(), "host.reduce");
    counters.queuePeak = Math.max(counters.queuePeak, host.state.scheduler.queue.length);
  }
}

function frameInput(columns: number, rows: number, spanCount: number) {
  const spans: {
    id: string;
    row: number;
    startColumn: number;
    width: number;
    text: string;
    styleId: string;
    linkId: string | null;
    semanticOwner: string;
    hitOwner: string | null;
    sourceStart: number;
    sourceEnd: number;
  }[] = [];
  const perRow = Math.max(1, Math.floor(columns / 2));
  const total = Math.min(spanCount, perRow * rows);
  for (let index = 0; index < total; index += 1) {
    spans.push({
      hitOwner: index % 2 === 0 ? "button" : null,
      id: String(index),
      linkId: null,
      row: Math.floor(index / perRow),
      semanticOwner: "surface",
      sourceEnd: index + 1,
      sourceStart: index,
      startColumn: (index % perRow) * 2,
      styleId: "primary",
      text: index % 2 === 0 ? "界" : "x",
      width: 2,
    });
  }
  return {
    columns,
    cursor: { column: 0, row: 0, shape: "bar" as const, visible: true },
    frameId: "1",
    links: [],
    rows,
    sceneRevision: "1",
    spans,
    styles: [{ attributes: [], background: "default", foreground: "cyan", id: "primary" }],
    themeProfileHash: "b".repeat(64),
    unicodeProfileHash: "a".repeat(64),
  };
}

function frameHash(frame: CellFrame): JsonValue {
  return { cells: frame.cells.length, frameHash: frame.frameHash, spans: frame.spans.length };
}

function finish(
  variant: string,
  correctness: JsonValue,
  phases: Record<BenchmarkPhase, number>,
  counters: MutableCounters,
): WorkloadExecution {
  return Object.freeze({
    counters: Object.freeze({ ...counters }),
    correctness,
    phases: Object.freeze({ ...phases }),
    variant,
  });
}

function runW00(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const host = createRetainedHost(1n, { viewport: { columns: 80, rows: 24 } });
  const scene = sceneFor(1, "1", null, 0);
  phase(phases, "admission", nowMicros, () => {
    requireValue(host.open(), "host.open");
    requireValue(host.admitScene(scene), "host.admit");
    drainHost(host, counters);
  });
  const frame = phase(phases, "composition", nowMicros, () => {
    const build = requireValue(host.beginFrameBuild(), "host.frame-build");
    requireValue(host.completeFrameBuild(build.build.buildId), "host.frame-complete");
    return requireValue(composeCellFrame(frameInput(80, 24, 1)), "frame.compose");
  });
  counters.allocations = 1 + scene.nodes.length;
  counters.bytes = JSON.stringify(frame).length;
  counters.cellsScanned = frame.cells.length;
  counters.changedCells = frame.spans.length;
  counters.nodesVisited = scene.nodes.length;
  counters.writeCalls = 1;
  return finish(
    "empty-shell",
    { frame: frameHash(frame), phase: host.state.phase },
    phases,
    counters,
  );
}

function runW01(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const host = createRetainedHost(1n, { viewport: { columns: 120, rows: 40 } });
  const scene = sceneFor(32, "1", null, 0);
  phase(phases, "admission", nowMicros, () => {
    requireValue(host.open(), "host.open");
    requireValue(host.admitScene(scene), "host.admit");
    drainHost(host, counters);
  });
  phase(phases, "interaction", nowMicros, () => {
    requireValue(host.setFocus(2n), "host.focus");
    requireValue(
      host.replaceHitMap(1n, [
        { column: 0, height: 1, nodeId: 2n, row: 0, surfaceId: 1n, width: 12 },
        { column: 14, height: 8, nodeId: 3n, row: 2, surfaceId: 1n, width: 40 },
      ]),
      "host.hit-map",
    );
    requireValue(
      host.enqueue({ inputRoute: "keyboard", kind: "command", commandId: "dialog.open" }),
      "host.command",
    );
    requireValue(
      host.enqueue({ column: 18, dragActive: false, kind: "pointer-motion", row: 4 }),
      "host.pointer",
    );
    drainHost(host, counters);
  });
  const layout = phase(phases, "layout", nowMicros, () => {
    const children: LayoutNode[] = [];
    for (let index = 0; index < 6; index += 1) {
      children.push({
        height: fixed(6),
        id: `panel-${index}`,
        width: index === 0 ? fixed(20) : flex("1"),
      });
    }
    return requireValue(
      solveLayout({
        overlays: [
          {
            clipToOwner: true,
            height: 8,
            id: "modal",
            ownerId: "panel-1",
            width: 30,
            x: 20,
            y: 4,
            zIndex: 10,
          },
        ],
        root: {
          children,
          direction: "row",
          gap: 1,
          height: fixed(40),
          id: "shell",
          padding: { left: 1, right: 1 },
          width: fixed(120),
        },
        viewport: { columns: 120, rows: 40 },
      }),
      "layout.shell",
    );
  });
  const frame = phase(phases, "composition", nowMicros, () =>
    requireValue(composeCellFrame(frameInput(120, 40, 18)), "frame.compose"),
  );
  counters.allocations += scene.nodes.length + layout.placements.length + frame.spans.length;
  counters.bytes += JSON.stringify(frame).length;
  counters.cellsScanned += frame.cells.length;
  counters.changedCells += frame.spans.length;
  counters.nodesVisited += scene.nodes.length + layout.placements.length;
  counters.writeCalls += 1;
  return finish(
    "navbar-sidebar-panel-modal-focus-pointer",
    { focus: host.state.focus.focusedNodeId, frame: frameHash(frame), layout: layout.semanticHash },
    phases,
    counters,
  );
}

function runW02(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const outcomes: JsonValue[] = [];
  const mutationPercentages = [0, 1, 10, 100];
  for (const percentage of mutationPercentages) {
    const mutationCount = Math.floor((5_000 * percentage) / 100);
    const host = createRetainedHost(1n, {
      queueCapacity: 4_096,
      viewport: { columns: 120, rows: 40 },
    });
    const base = sceneFor(5_000, "1", null, 0);
    phase(phases, "admission", nowMicros, () => {
      requireValue(host.open(), "host.open");
      requireValue(host.admitScene(base), "host.admit.base");
      drainHost(host, counters);
      if (mutationCount > 0) {
        const changed = sceneFor(5_000, "2", "1", mutationCount);
        requireValue(host.admitScene(changed), "host.admit.mutation");
        drainHost(host, counters);
      }
    });
    counters.allocations += base.nodes.length + mutationCount;
    counters.nodesVisited += base.nodes.length + (mutationCount > 0 ? base.nodes.length : 0);
    outcomes.push({
      mutationPercent: percentage,
      revision: host.state.committed?.revision ?? "none",
      semanticHash: host.state.committed?.semanticHash ?? ZERO_HASH,
    });
  }
  return finish("5k-retained-tree-mutation-sweep", outcomes, phases, counters);
}

function runW03(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const outcomes: JsonValue[] = [];
  const offsets = [0, 25_000, 50_000, 75_000, 99_960];
  phase(phases, "interaction", nowMicros, () => {
    for (const variableHeight of [false, true]) {
      for (const offset of offsets) {
        const start = Math.max(0, offset - 4);
        const end = Math.min(100_000, offset + 40 + 4);
        let visibleHeight = 0;
        for (let index = start; index < end; index += 1) {
          visibleHeight += variableHeight ? 1 + ((index * 17) % 3) : 1;
          counters.allocations += 1;
        }
        counters.nodesVisited += end - start;
        counters.cellsScanned += (end - start) * 80;
        counters.changedCells += Math.max(1, end - start);
        outcomes.push({ end, offset, start, variableHeight, visibleHeight });
      }
    }
  });
  counters.bytes = JSON.stringify(outcomes).length;
  counters.writeCalls = offsets.length * 2;
  return finish("100k-fixed-and-variable-virtualized-rows", outcomes, phases, counters);
}

function runW04(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const outputs: JsonValue[] = [];
  for (const profile of ["sytui-unicode-17-narrow-v1", "sytui-unicode-17-cjk-wide-v1"] as const) {
    const rendered: UnicodeRenderResult = phase(phases, "unicode", nowMicros, () =>
      requireValue(
        renderUnicode({
          columns: 80,
          hitOwner: "text",
          profile,
          rows: 8,
          semanticOwner: "unicode",
          text: MIXED_TEXT,
          wrap: true,
        }),
        "unicode.render",
      ),
    );
    const frame = phase(phases, "composition", nowMicros, () =>
      requireValue(
        frameFromUnicode({
          columns: rendered.columns,
          frameId: "1",
          rows: rendered.rows,
          sceneRevision: "1",
          spans: rendered.spans,
          themeProfileHash: "b".repeat(64),
          unicodeProfileHash: rendered.profile.hash,
        }),
        "unicode.frame",
      ),
    );
    counters.allocations += rendered.clusters.length + rendered.spans.length;
    counters.bytes += JSON.stringify(frame).length;
    counters.cellsScanned += frame.cells.length;
    counters.changedCells += frame.spans.length;
    counters.nodesVisited += rendered.clusters.length;
    counters.writeCalls += 1;
    outputs.push({
      clusters: rendered.clusters.length,
      diagnostics: rendered.diagnostics.length,
      frame: frameHash(frame),
      profile,
      semanticHash: rendered.semanticHash,
    });
  }
  return finish("ascii-cjk-combining-emoji-zwj-indic-controls", outputs, phases, counters);
}

function runW07(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const host = createRetainedHost(1n, { viewport: { columns: 80, rows: 24 } });
  const scene = sceneFor(4, "1", null, 0);
  phase(phases, "interaction", nowMicros, () => {
    requireValue(host.open(), "focus.open");
    requireValue(host.admitScene(scene), "focus.admit");
    drainHost(host, counters);
    requireValue(host.setFocus(2n), "focus.trap");
    requireValue(
      host.enqueue({ inputRoute: "keyboard", kind: "command", commandId: "dialog.close" }),
      "focus.escape",
    );
    drainHost(host, counters);
  });
  const layout = phase(phases, "layout", nowMicros, () =>
    requireValue(
      solveLayout({
        overlays: [
          {
            clipToOwner: true,
            height: 12,
            id: "popover",
            ownerId: "root",
            width: 36,
            x: -4,
            y: 2,
            zIndex: 4,
          },
          {
            clipToOwner: false,
            height: 10,
            id: "modal",
            ownerId: "root",
            width: 40,
            x: 30,
            y: 8,
            zIndex: 8,
          },
        ],
        root: {
          children: [
            {
              height: fixed(20),
              id: "content",
              overflow: "scroll",
              scroll: { rows: 6 },
              width: fixed(80),
            },
          ],
          height: fixed(24),
          id: "root",
          overflow: "clip",
          width: fixed(80),
        },
        viewport: { columns: 80, rows: 24 },
      }),
      "layout.overlay",
    ),
  );
  const frame = phase(phases, "composition", nowMicros, () =>
    requireValue(composeCellFrame(frameInput(80, 24, 160)), "frame.overlay"),
  );
  counters.allocations = layout.placements.length + frame.spans.length;
  counters.bytes = JSON.stringify(frame).length;
  counters.cellsScanned = frame.cells.length;
  counters.changedCells = frame.spans.length;
  counters.nodesVisited += layout.placements.length;
  counters.writeCalls = 1;
  return finish(
    "overlays-transparency-clipping-scrolling-wide-spans-focus-trap",
    { focus: host.state.focus.focusedNodeId, frame: frameHash(frame), layout: layout.semanticHash },
    phases,
    counters,
  );
}

function runW08(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const routes: JsonValue[] = [];
  for (const route of ["direct", "multiplexer", "ssh-shaped"] as const) {
    for (const dimensions of [
      { columns: 1, rows: 1, spans: 0 },
      { columns: 20, rows: 1, spans: 1 },
      { columns: 80, rows: 24, spans: 6 },
      { columns: 120, rows: 40, spans: 80 },
    ]) {
      const frame = phase(phases, "composition", nowMicros, () =>
        requireValue(
          composeCellFrame(frameInput(dimensions.columns, dimensions.rows, dimensions.spans)),
          "frame.route",
        ),
      );
      counters.allocations += frame.spans.length;
      counters.bytes += JSON.stringify(frame).length;
      counters.cellsScanned += frame.cells.length;
      counters.changedCells += frame.spans.length;
      counters.nodesVisited += 1;
      counters.writeCalls += 1;
      routes.push({ dimensions, frame: frameHash(frame), route });
    }
  }
  return finish("no-op-one-cell-one-row-sparse-full-across-routes", routes, phases, counters);
}

function runW09(
  adapterProbe: BenchmarkAdapterProbe | undefined,
  nowMicros: () => number,
): WorkloadExecution {
  if (adapterProbe === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE",
      "W09 requires the native JSX adapter probe",
    );
  }
  const phases = emptyPhases();
  const counters = baseCounters();
  const outputs: JsonValue[] = [];
  for (const nodeCount of [100, 1_000, 10_000]) {
    const result = phase(phases, "adapter", nowMicros, () => adapterProbe(nodeCount));
    addCounters(counters, result.counters);
    outputs.push({ nodeCount, result: result.correctness });
  }
  return finish("native-tsx-and-adapter-node-sizes", outputs, phases, counters);
}
