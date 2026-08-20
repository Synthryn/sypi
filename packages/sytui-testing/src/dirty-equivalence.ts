import { performance } from "node:perf_hooks";

import { sha256Text } from "@sytui/spec";

export const DIRTY_EQUIVALENCE_REVISION = "0.1" as const;
export const DIRTY_TRANSITION_COUNT = 1_000_000 as const;
export const DIRTY_FRAME_CELLS = 48 as const;
export const DIRTY_GATE_PERCENT = 25 as const;
export const DIRTY_REGRESSION_LIMIT_PERCENT = 10 as const;

export type DirtyPath = "layout" | "cache" | "composition" | "scroll" | "patch";

export const DIRTY_PATHS: readonly DirtyPath[] = Object.freeze([
  "layout",
  "cache",
  "composition",
  "scroll",
  "patch",
]);

export interface DirtyTransition {
  readonly id: string;
  readonly path: DirtyPath;
  readonly slot: number;
  readonly delta: number;
}

export interface DirtyState {
  readonly cells: number[];
}

export type DirtyFrame = readonly number[];

export type DirtyRenderer = (
  state: DirtyState,
  previous: DirtyFrame | null,
  transition: DirtyTransition | null,
) => DirtyFrame;

export interface DirtyEquivalenceOptions {
  readonly transitions?: number;
  readonly seed?: number;
  readonly corpus?: readonly DirtyTransition[];
  readonly cleanRender?: DirtyRenderer;
  readonly dirtyRender?: DirtyRenderer;
  /**
   * Identifies the real frame/layout/renderer implementation exercised by
   * the supplied renderers. The reference scalar harness intentionally has
   * no binding and can never admit dirty work.
   */
  readonly implementation?: DirtyImplementationBinding;
}

export interface DirtyImplementationBinding {
  readonly implementationId: string;
  readonly implementationHash: string;
  readonly artifactHash: string;
  readonly sourcePaths: readonly string[];
  readonly candidatePaths: readonly DirtyPath[];
}

export interface DirtyMismatch {
  readonly sequence: number;
  readonly transition: DirtyTransition;
  readonly cell: number;
  readonly clean: number | null;
  readonly dirty: number | null;
}

export interface DirtySequenceResult {
  readonly transitions: number;
  readonly mismatches: number;
  readonly firstMismatch: DirtyMismatch | null;
  readonly cleanHash: string;
  readonly dirtyHash: string;
}

export interface DirtyEquivalenceReport {
  readonly schemaVersion: 1;
  readonly benchmarkRevision: typeof DIRTY_EQUIVALENCE_REVISION;
  readonly seed: number;
  readonly corpus: DirtySequenceResult;
  readonly generated: DirtySequenceResult;
  readonly status: "passed" | "failed";
  readonly implementation: DirtyImplementationBinding | null;
  readonly implementationBound: boolean;
  readonly implementationStatus: "bound" | "unavailable";
  readonly candidatePaths: readonly DirtyPath[];
  readonly unavailablePaths: readonly DirtyPath[];
}

export interface DirtyRuntimeDiagnostics {
  readonly availability: "available" | "conditional" | "unavailable";
  readonly enabled: boolean;
  readonly dedicatedHost: boolean;
  readonly timingGate: boolean;
  readonly reason: string;
  readonly disableCommand: string;
  readonly rebuildCommand: string;
}

export interface DirtyPerformanceEvidence {
  readonly workloadId: string;
  readonly class: "sparse" | "common";
  readonly cleanP95Micros: number;
  readonly dirtyP95Micros: number;
  readonly cleanCpuMicros: number;
  readonly dirtyCpuMicros: number;
  readonly cleanMemoryBytes: number;
  readonly dirtyMemoryBytes: number;
  readonly implementationHash?: string;
  readonly artifactHash?: string;
}

export interface DirtyValueGateOptions {
  readonly equivalence: DirtyEquivalenceReport;
  readonly runtime?: DirtyRuntimeDiagnostics;
  readonly evidence?: readonly DirtyPerformanceEvidence[];
}

export interface DirtyWorkloadResult {
  readonly workloadId: string;
  readonly p95WinPercent: number;
  readonly cpuWinPercent: number;
  readonly memoryRegressionPercent: number;
  readonly p95RegressionPercent: number;
  readonly admitted: boolean;
}

export interface DirtyValueGateReport {
  readonly schemaVersion: 1;
  readonly benchmarkRevision: typeof DIRTY_EQUIVALENCE_REVISION;
  readonly status: "passed" | "failed" | "conditional" | "unavailable";
  readonly availability: "available" | "conditional" | "unavailable";
  readonly runtime: DirtyRuntimeDiagnostics;
  readonly sparse: readonly DirtyWorkloadResult[];
  readonly common: readonly DirtyWorkloadResult[];
  readonly sparseWinPercent: number | null;
  readonly cpuWinPercent: number | null;
  readonly maxP95RegressionPercent: number | null;
  readonly maxMemoryRegressionPercent: number | null;
  readonly thresholds: Readonly<{
    readonly sparseWinPercent: typeof DIRTY_GATE_PERCENT;
    readonly maxRegressionPercent: typeof DIRTY_REGRESSION_LIMIT_PERCENT;
  }>;
  readonly diagnostics: readonly string[];
  readonly admitDirtyWork: boolean;
}

export const DIRTY_EQUIVALENCE_CORPUS: readonly DirtyTransition[] = Object.freeze([
  { delta: 1, id: "layout-narrow", path: "layout", slot: 0 },
  { delta: -2, id: "cache-first", path: "cache", slot: 1 },
  { delta: 3, id: "composition-wide", path: "composition", slot: 47 },
  { delta: 2, id: "scroll-top", path: "scroll", slot: 2 },
  { delta: -1, id: "patch-middle", path: "patch", slot: 23 },
  { delta: 7, id: "layout-last", path: "layout", slot: 46 },
  { delta: -6, id: "cache-last", path: "cache", slot: 47 },
  { delta: 4, id: "composition-first", path: "composition", slot: 0 },
  { delta: -3, id: "scroll-bottom", path: "scroll", slot: 45 },
  { delta: 5, id: "patch-zero", path: "patch", slot: 0 },
  { delta: 1, id: "layout-repeat", path: "layout", slot: 23 },
  { delta: -1, id: "cache-repeat", path: "cache", slot: 23 },
  { delta: 2, id: "composition-repeat", path: "composition", slot: 23 },
  { delta: -2, id: "scroll-repeat", path: "scroll", slot: 23 },
  { delta: 3, id: "patch-repeat", path: "patch", slot: 23 },
  { delta: 0, id: "patch-noop", path: "patch", slot: 24 },
]);

const DEFAULT_RUNTIME: DirtyRuntimeDiagnostics = Object.freeze({
  availability: "unavailable",
  dedicatedHost: false,
  disableCommand: "SYTUI_DIRTY_RUNTIME=0",
  enabled: false,
  reason:
    "dedicated runtime evidence is unavailable; dirty work remains disabled and full rebuild is required",
  rebuildCommand: "npm run sytui:build && npm run sytui:test",
  timingGate: false,
});

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

export function createDirtyState(): DirtyState {
  const cells = Array.from({ length: DIRTY_FRAME_CELLS }, (_, index) => index * 17 - 31);
  return { cells };
}

export function applyDirtyTransition(state: DirtyState, transition: DirtyTransition): void {
  const current = state.cells[transition.slot];
  if (current === undefined)
    throw new RangeError(`dirty transition slot ${transition.slot} is invalid`);
  const pathBias = DIRTY_PATHS.indexOf(transition.path) + 1;
  state.cells[transition.slot] = wrapInt32(current + transition.delta * pathBias);
}

export function renderCleanFrame(
  state: DirtyState,
  _previous: DirtyFrame | null,
  _transition: DirtyTransition | null,
): DirtyFrame {
  return Object.freeze([...state.cells]);
}

export function renderDirtyFrame(
  state: DirtyState,
  previous: DirtyFrame | null,
  transition: DirtyTransition | null,
): DirtyFrame {
  if (previous === null) return renderCleanFrame(state, null, transition);
  const frame = [...previous];
  if (transition !== null) {
    const value = state.cells[transition.slot];
    if (value === undefined)
      throw new RangeError(`dirty transition slot ${transition.slot} is invalid`);
    frame[transition.slot] = value;
  }
  return Object.freeze(frame);
}

export function generateDirtyTransition(seed: number, sequence: number): DirtyTransition {
  const random = xorshift32((seed ^ sequence) >>> 0);
  const path = DIRTY_PATHS[random % DIRTY_PATHS.length] ?? "patch";
  const slot = Math.floor(random / DIRTY_PATHS.length) % DIRTY_FRAME_CELLS;
  const delta = (Math.floor(random / (DIRTY_PATHS.length * DIRTY_FRAME_CELLS)) % 15) - 7;
  return Object.freeze({
    delta: delta === 0 ? 1 : delta,
    id: `generated-${sequence}`,
    path,
    slot,
  });
}

export function runDirtyEquivalence(options: DirtyEquivalenceOptions = {}): DirtyEquivalenceReport {
  const transitions = boundedTransitions(options.transitions ?? DIRTY_TRANSITION_COUNT);
  const seed = boundedSeed(options.seed ?? 0x51_7a_91_0d);
  const corpus = options.corpus ?? DIRTY_EQUIVALENCE_CORPUS;
  const cleanRender = options.cleanRender ?? renderCleanFrame;
  const dirtyRender = options.dirtyRender ?? renderDirtyFrame;
  const implementation =
    options.implementation === undefined
      ? null
      : normalizeImplementationBinding(options.implementation);
  const implementationBound =
    implementation !== null &&
    options.cleanRender !== undefined &&
    options.dirtyRender !== undefined;
  const candidatePaths = implementationBound ? implementation.candidatePaths : [];
  const unavailablePaths = DIRTY_PATHS.filter((path) => !candidatePaths.includes(path));
  const corpusResult = runSequence(corpus, cleanRender, dirtyRender);
  const generatedResult = runSequence(
    { length: transitions, at: (sequence) => generateDirtyTransition(seed, sequence) },
    cleanRender,
    dirtyRender,
  );
  return Object.freeze({
    benchmarkRevision: DIRTY_EQUIVALENCE_REVISION,
    corpus: corpusResult,
    generated: generatedResult,
    implementation,
    implementationBound,
    implementationStatus: implementationBound ? "bound" : "unavailable",
    candidatePaths: Object.freeze([...candidatePaths]),
    unavailablePaths: Object.freeze(unavailablePaths),
    schemaVersion: 1,
    seed,
    status: corpusResult.mismatches === 0 && generatedResult.mismatches === 0 ? "passed" : "failed",
  });
}

export function runDirtyValueGate(options: DirtyValueGateOptions): DirtyValueGateReport {
  const runtime = options.runtime ?? DEFAULT_RUNTIME;
  const evidence = options.evidence ?? [];
  const sparseEvidence = evidence.filter((entry) => entry.class === "sparse");
  const commonEvidence = evidence.filter((entry) => entry.class === "common");
  const sparse = sparseEvidence.map(toWorkloadResult);
  const common = commonEvidence.map(toWorkloadResult);
  const diagnostics: string[] = [];
  if (options.equivalence.status !== "passed") {
    diagnostics.push("equivalence failed; dirty work is refused and full rebuild is required");
  }
  if (!options.equivalence.implementationBound) {
    diagnostics.push(
      "equivalence evidence is not bound to a real CellFrame, layout, and renderer artifact; candidate dirty paths remain unavailable",
    );
  }
  const runtimeEligible =
    runtime.enabled &&
    runtime.availability === "available" &&
    runtime.dedicatedHost &&
    runtime.timingGate;
  if (!runtimeEligible) {
    diagnostics.push(runtime.reason);
    if (runtime.availability !== "available") {
      diagnostics.push("dirty work requires available dedicated runtime evidence");
    }
    if (!runtime.dedicatedHost) diagnostics.push("dirty work requires a dedicated host");
    if (!runtime.timingGate) diagnostics.push("dirty work requires a timing-gated runtime");
    diagnostics.push(`disable dirty work with ${runtime.disableCommand}`);
    diagnostics.push(`diagnose with ${runtime.rebuildCommand}`);
  }
  if (sparse.length < 2) diagnostics.push("two sparse workloads are required before admission");
  if (common.length === 0) {
    diagnostics.push("at least one common workload is required before admission");
  }
  if (sparse.some((workload) => !workload.admitted)) {
    diagnostics.push("a sparse workload did not clear the p95 or steady-state CPU threshold");
  }
  if (common.some((workload) => workload.p95RegressionPercent > DIRTY_REGRESSION_LIMIT_PERCENT)) {
    diagnostics.push("common p95 regression exceeds the 10% limit");
  }
  if (
    common.some((workload) => workload.memoryRegressionPercent > DIRTY_REGRESSION_LIMIT_PERCENT)
  ) {
    diagnostics.push("common memory regression exceeds the 10% limit");
  }
  const evidenceMatchesImplementation = hasImplementationEvidence(options.equivalence, evidence);
  if (!evidenceMatchesImplementation && evidence.length > 0) {
    diagnostics.push(
      "performance evidence is not bound to the equivalence implementation and artifact hashes",
    );
  }
  const sparseWinPercent = minimumOrNull(sparse.map((workload) => workload.p95WinPercent));
  const cpuWinPercent = minimumOrNull(sparse.map((workload) => workload.cpuWinPercent));
  const maxP95RegressionPercent = maximumOrNull(
    common.map((workload) => workload.p95RegressionPercent),
  );
  const maxMemoryRegressionPercent = maximumOrNull(
    common.map((workload) => workload.memoryRegressionPercent),
  );
  const evidencePasses =
    sparse.length >= 2 &&
    common.length > 0 &&
    evidenceMatchesImplementation &&
    sparse.every((workload) => workload.admitted) &&
    common.every(
      (workload) =>
        workload.p95RegressionPercent <= DIRTY_REGRESSION_LIMIT_PERCENT &&
        workload.memoryRegressionPercent <= DIRTY_REGRESSION_LIMIT_PERCENT,
    );
  const admitDirtyWork =
    options.equivalence.status === "passed" &&
    options.equivalence.implementationBound &&
    runtimeEligible &&
    evidencePasses;
  const status = !runtimeEligible
    ? "conditional"
    : options.equivalence.status !== "passed" || !evidencePasses
      ? "failed"
      : "passed";
  const availability = runtime.availability;
  return Object.freeze({
    admitDirtyWork,
    availability,
    benchmarkRevision: DIRTY_EQUIVALENCE_REVISION,
    common: Object.freeze(common),
    cpuWinPercent,
    diagnostics: Object.freeze(diagnostics),
    maxMemoryRegressionPercent,
    maxP95RegressionPercent,
    runtime,
    schemaVersion: 1,
    sparse: Object.freeze(sparse),
    sparseWinPercent,
    status,
    thresholds: Object.freeze({
      maxRegressionPercent: DIRTY_REGRESSION_LIMIT_PERCENT,
      sparseWinPercent: DIRTY_GATE_PERCENT,
    }),
  });
}

export function dirtyRuntimeDiagnostics(
  overrides: Partial<DirtyRuntimeDiagnostics> = {},
): DirtyRuntimeDiagnostics {
  return Object.freeze({ ...DEFAULT_RUNTIME, ...overrides });
}

function runSequence(
  input:
    | readonly DirtyTransition[]
    | { readonly length: number; readonly at: (sequence: number) => DirtyTransition },
  cleanRender: DirtyRenderer,
  dirtyRender: DirtyRenderer,
): DirtySequenceResult {
  const cleanState = createDirtyState();
  const dirtyState = createDirtyState();
  let cleanFrame: DirtyFrame | null = null;
  let dirtyFrame: DirtyFrame | null = null;
  let cleanAccumulator = 0x811c9dc5;
  let dirtyAccumulator = 0x811c9dc5;
  let mismatches = 0;
  let firstMismatch: DirtyMismatch | null = null;
  const length = isTransitionList(input) ? input.length : input.length;
  for (let sequence = 0; sequence < length; sequence += 1) {
    const transition = isTransitionList(input) ? input[sequence] : input.at(sequence);
    if (transition === undefined) throw new Error(`dirty transition ${sequence} is missing`);
    applyDirtyTransition(cleanState, transition);
    applyDirtyTransition(dirtyState, transition);
    const nextClean = validateFrame(cleanRender(cleanState, cleanFrame, transition));
    const nextDirty = validateFrame(dirtyRender(dirtyState, dirtyFrame, transition));
    const mismatchCell = firstFrameMismatch(nextClean, nextDirty);
    if (mismatchCell !== null) {
      mismatches += 1;
      if (firstMismatch === null) {
        firstMismatch = Object.freeze({
          cell: mismatchCell,
          clean: nextClean[mismatchCell] ?? null,
          dirty: nextDirty[mismatchCell] ?? null,
          sequence,
          transition,
        });
      }
    }
    cleanAccumulator = mixFrame(cleanAccumulator, nextClean);
    dirtyAccumulator = mixFrame(dirtyAccumulator, nextDirty);
    cleanFrame = nextClean;
    dirtyFrame = nextDirty;
  }
  return Object.freeze({
    cleanHash: sha256Text(`${cleanAccumulator >>> 0}:${length}`),
    dirtyHash: sha256Text(`${dirtyAccumulator >>> 0}:${length}`),
    firstMismatch,
    mismatches,
    transitions: length,
  });
}

function isTransitionList(
  input:
    | readonly DirtyTransition[]
    | { readonly length: number; readonly at: (sequence: number) => DirtyTransition },
): input is readonly DirtyTransition[] {
  return !Object.hasOwn(input, "at");
}

function toWorkloadResult(evidence: DirtyPerformanceEvidence): DirtyWorkloadResult {
  const p95WinPercent = improvementPercent(evidence.cleanP95Micros, evidence.dirtyP95Micros);
  const cpuWinPercent = improvementPercent(evidence.cleanCpuMicros, evidence.dirtyCpuMicros);
  const memoryRegressionPercent = regressionPercent(
    evidence.cleanMemoryBytes,
    evidence.dirtyMemoryBytes,
  );
  const p95RegressionPercent = regressionPercent(evidence.cleanP95Micros, evidence.dirtyP95Micros);
  return Object.freeze({
    admitted: p95WinPercent >= DIRTY_GATE_PERCENT || cpuWinPercent >= DIRTY_GATE_PERCENT,
    cpuWinPercent,
    memoryRegressionPercent,
    p95RegressionPercent,
    p95WinPercent,
    workloadId: evidence.workloadId,
  });
}

function hasImplementationEvidence(
  equivalence: DirtyEquivalenceReport,
  evidence: readonly DirtyPerformanceEvidence[],
): boolean {
  if (!equivalence.implementationBound || equivalence.implementation === null) return false;
  if (evidence.length === 0) return false;
  return evidence.every(
    (entry) =>
      entry.implementationHash === equivalence.implementation?.implementationHash &&
      entry.artifactHash === equivalence.implementation?.artifactHash,
  );
}

function normalizeImplementationBinding(
  binding: DirtyImplementationBinding,
): DirtyImplementationBinding {
  if (binding.implementationId.length === 0) {
    throw new RangeError("dirty implementation ID must not be empty");
  }
  if (!SHA256_PATTERN.test(binding.implementationHash)) {
    throw new RangeError("dirty implementation hash must be a lowercase SHA-256 digest");
  }
  if (!SHA256_PATTERN.test(binding.artifactHash)) {
    throw new RangeError("dirty artifact hash must be a lowercase SHA-256 digest");
  }
  if (binding.sourcePaths.length === 0) {
    throw new RangeError("dirty implementation must declare source paths");
  }
  for (const sourcePath of binding.sourcePaths) {
    if (
      sourcePath.length === 0 ||
      sourcePath.startsWith("/") ||
      sourcePath.split("/").includes("..")
    ) {
      throw new RangeError("dirty implementation source paths must be safe repository paths");
    }
  }
  if (binding.candidatePaths.length === 0) {
    throw new RangeError("dirty implementation must declare candidate paths");
  }
  const candidatePaths = new Set<DirtyPath>();
  for (const path of binding.candidatePaths) {
    if (!DIRTY_PATHS.includes(path) || candidatePaths.has(path)) {
      throw new RangeError("dirty implementation candidate paths must be unique supported paths");
    }
    candidatePaths.add(path);
  }
  return Object.freeze({
    artifactHash: binding.artifactHash,
    candidatePaths: Object.freeze([...binding.candidatePaths]),
    implementationHash: binding.implementationHash,
    implementationId: binding.implementationId,
    sourcePaths: Object.freeze([...binding.sourcePaths]),
  });
}

function validateFrame(frame: DirtyFrame): DirtyFrame {
  if (frame.length !== DIRTY_FRAME_CELLS)
    throw new Error("dirty renderer returned an invalid frame length");
  for (const value of frame) {
    if (!Number.isSafeInteger(value)) throw new Error("dirty renderer returned a non-integer cell");
  }
  return frame;
}

function firstFrameMismatch(clean: DirtyFrame, dirty: DirtyFrame): number | null {
  for (let index = 0; index < DIRTY_FRAME_CELLS; index += 1) {
    if (clean[index] !== dirty[index]) return index;
  }
  return null;
}

function mixFrame(start: number, frame: DirtyFrame): number {
  let hash = start >>> 0;
  for (const value of frame) {
    hash ^= value ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function improvementPercent(clean: number, dirty: number): number {
  if (!Number.isFinite(clean) || !Number.isFinite(dirty) || clean <= 0 || dirty < 0)
    return Number.NEGATIVE_INFINITY;
  return ((clean - dirty) / clean) * 100;
}

function regressionPercent(clean: number, dirty: number): number {
  if (!Number.isFinite(clean) || !Number.isFinite(dirty) || clean <= 0 || dirty < 0)
    return Number.POSITIVE_INFINITY;
  return Math.max(0, ((dirty - clean) / clean) * 100);
}

function minimumOrNull(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return Math.min(...values);
}

function maximumOrNull(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return Math.max(...values);
}

function xorshift32(value: number): number {
  let result = value >>> 0;
  result ^= result << 13;
  result ^= result >>> 17;
  result ^= result << 5;
  return result >>> 0;
}

function wrapInt32(value: number): number {
  return (value | 0) === value ? value : value | 0;
}

function boundedTransitions(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > DIRTY_TRANSITION_COUNT) {
    throw new RangeError(`transitions must be an integer from 1 through ${DIRTY_TRANSITION_COUNT}`);
  }
  return value;
}

function boundedSeed(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new RangeError("seed must be an unsigned 32-bit integer");
  }
  return value >>> 0;
}

export function benchmarkDirtyPaths(
  transitions = 20_000,
  nowMicros: () => number = () => performance.now() * 1_000,
): readonly DirtyPerformanceEvidence[] {
  if (!Number.isSafeInteger(transitions) || transitions < 2) {
    throw new RangeError("benchmark transitions must be at least two");
  }
  const samples = ["sparse-layout", "sparse-scroll", "common-patch"] as const;
  return Object.freeze(
    samples.map((workloadId, index) => {
      const path = DIRTY_PATHS[index] ?? "patch";
      const operations = Array.from({ length: transitions }, (_, sequence) =>
        Object.freeze({
          delta: sequence % 3 === 0 ? 1 : -1,
          id: `${workloadId}-${sequence}`,
          path,
          slot: sequence % DIRTY_FRAME_CELLS,
        }),
      );
      const cleanStarted = nowMicros();
      runSequence(operations, renderCleanFrame, renderCleanFrame);
      const cleanElapsed = Math.max(1, nowMicros() - cleanStarted);
      const dirtyStarted = nowMicros();
      runSequence(operations, renderCleanFrame, renderDirtyFrame);
      const dirtyElapsed = Math.max(1, nowMicros() - dirtyStarted);
      return Object.freeze({
        class: workloadId.startsWith("sparse") ? ("sparse" as const) : ("common" as const),
        cleanCpuMicros: cleanElapsed,
        cleanMemoryBytes: DIRTY_FRAME_CELLS * 8,
        cleanP95Micros: cleanElapsed,
        dirtyCpuMicros: dirtyElapsed,
        dirtyMemoryBytes: DIRTY_FRAME_CELLS * 8,
        dirtyP95Micros: dirtyElapsed,
        workloadId,
      });
    }),
  );
}
