import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { serializeCanonicalJson, sha256Text, type JsonObject, type JsonValue } from "@sytui/spec";
import { validateDedicatedEnvironmentManifest } from "./dedicated-benchmarks-manifest.ts";
import { MIN_TIMING_SAMPLES, type DedicatedEnvironment } from "./dedicated-benchmarks-types.ts";
import {
  NAMED_PERFORMANCE_REQUIRED_WORKLOADS,
  NAMED_PERFORMANCE_REQUIRED_METRICS,
  type NamedPerformanceDedicatedEvidence,
  type NamedPerformanceGateOutcome,
  type NamedPerformanceMetricName,
  type NamedPerformanceMeasurement,
  type NamedPerformanceMetrics,
  type NamedPerformanceOptions,
  type NamedPerformanceThreshold,
  type NamedPerformanceWorkload,
} from "./performance-budgets.ts";

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

/** Required counters are observations, not an unbounded replay channel. */
export const MAX_NAMED_PERFORMANCE_METRIC = 65_536;

/**
 * Dedicated performance admission remains closed until a configuration-
 * independent control-plane trust root is provisioned. A manifest can
 * describe a host, but a caller-created manifest cannot make that host
 * trusted by setting `dedicatedHost` or `timingGate`.
 */
export const NAMED_PERFORMANCE_EVIDENCE_ADMISSION = Object.freeze({
  enabled: false,
  reason:
    "dedicated performance evidence admission is disabled until an independently authenticated control-plane trust root is provisioned",
});

export const NAMED_PERFORMANCE_REQUIRED_METRICS_BY_WORKLOAD: Readonly<
  Record<NamedPerformanceWorkload, readonly NamedPerformanceMetricName[]>
> = Object.freeze({
  "no-op": Object.freeze([]),
  "one-cell": Object.freeze([]),
  "rows-1k": Object.freeze([]),
  "rows-10k": Object.freeze([]),
  "long-editor": Object.freeze([]),
  "stream-append": Object.freeze([]),
  "markdown-stream": Object.freeze([]),
  editor: Object.freeze([]),
  "virtualized-10k": Object.freeze([]),
  idle: Object.freeze(["idleFrames"] as const),
  stream: Object.freeze([]),
  "parser-flood": Object.freeze(["queuePeak"] as const),
  "partial-writer": Object.freeze(["queuePeak"] as const),
});

/** Bind evidence to emitted build inputs as well as measured source bytes. */
export const NAMED_PERFORMANCE_ARTIFACT_INPUTS = Object.freeze([
  "package.json",
  "package-lock.json",
  "tsconfig.base.json",
  "tsconfig.sytui.json",
  "scripts/sytui/build-packages.mjs",
  "packages/sytui-testing/package.json",
  "packages/sytui-testing/tsconfig.build.json",
  "packages/sytui/package.json",
  "packages/sytui/tsconfig.build.json",
  "packages/sytui-spec/package.json",
  "packages/sytui-spec/tsconfig.build.json",
  "packages/sytui-core/package.json",
  "packages/sytui-core/tsconfig.build.json",
  "packages/sytui-controllers/package.json",
  "packages/sytui-controllers/tsconfig.build.json",
  "packages/sytui-host-node/package.json",
  "packages/sytui-host-node/tsconfig.build.json",
  "packages/sytui-jsx/package.json",
  "packages/sytui-jsx/tsconfig.build.json",
  "packages/sytui-ui/package.json",
  "packages/sytui-ui/tsconfig.build.json",
  "scripts/sytui/p4-04-performance.mjs",
  "scripts/sytui/p4-04-performance-paths.mjs",
  "scripts/sytui/p4-04-performance-receipt.mjs",
  "scripts/sytui/p4-04-artifacts.mjs",
  "scripts/sytui/p4-04-performance.test.mjs",
  "scripts/sytui/p4-04-artifacts.test.mjs",
  "scripts/sytui/check-quality-p4-04-budgets.mjs",
  "scripts/sytui/release-evidence-admission.mjs",
  "scripts/sytui/release-evidence-gate-support.mjs",
  "scripts/sytui/release-evidence-gate.mjs",
] as const);

const NAMED_PERFORMANCE_SOURCE_ROOTS = Object.freeze([
  "packages/sytui-core/src",
  "packages/sytui-controllers/src",
  "packages/sytui-host-node/src",
  "packages/sytui-jsx/src",
  "packages/sytui-spec/src",
  "packages/sytui-ui/src",
  "packages/sytui/src",
  "packages/sytui-testing/src",
] as const);

export class NamedPerformanceFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NamedPerformanceFailure";
  }
}

export interface NamedPerformanceResourceSnapshot {
  readonly cpuMicros: number;
  readonly rssBytes: number;
}

export type NamedPerformanceResourceSampler = (
  workloadId: NamedPerformanceWorkload,
) => NamedPerformanceResourceSnapshot;

export function sampleNamedPerformanceResources(
  workloadId: NamedPerformanceWorkload,
): NamedPerformanceResourceSnapshot {
  const usage = process.cpuUsage();
  const cpuMicros = usage.user + usage.system;
  const rssBytes = process.memoryUsage().rss;
  if (!Number.isSafeInteger(cpuMicros) || cpuMicros < 0) {
    throw new NamedPerformanceFailure(`${workloadId} returned an invalid CPU sample`);
  }
  if (!Number.isSafeInteger(rssBytes) || rssBytes <= 0) {
    throw new NamedPerformanceFailure(`${workloadId} returned an invalid RSS sample`);
  }
  return { cpuMicros, rssBytes };
}

export function readNamedPerformanceResourceSample(
  workloadId: NamedPerformanceWorkload,
  sampler: NamedPerformanceResourceSampler,
): NamedPerformanceResourceSnapshot {
  try {
    const sample = sampler(workloadId);
    if (sample === null || typeof sample !== "object" || Array.isArray(sample)) {
      throw new NamedPerformanceFailure(`${workloadId} returned an invalid resource sample`);
    }
    if (
      !Number.isSafeInteger(sample.cpuMicros) ||
      sample.cpuMicros < 0 ||
      !Number.isSafeInteger(sample.rssBytes) ||
      sample.rssBytes <= 0
    ) {
      throw new NamedPerformanceFailure(`${workloadId} returned an invalid resource sample`);
    }
    return sample;
  } catch (cause: unknown) {
    if (cause instanceof NamedPerformanceFailure) throw cause;
    const detail = cause instanceof Error ? cause.message : "unknown resource sample failure";
    throw new NamedPerformanceFailure(`${workloadId} resource sampling failed: ${detail}`);
  }
}

export function hasMeasuredNamedPerformanceMetric(
  metrics: NamedPerformanceMetrics,
  metric: NamedPerformanceMetricName,
): boolean {
  const value = metric === "queuePeak" ? metrics.queuePeak : metrics.idleFrames;
  return (
    value !== undefined &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_NAMED_PERFORMANCE_METRIC
  );
}

export function validateNamedPerformanceMetrics(metrics: NamedPerformanceMetrics): void {
  if (!Number.isSafeInteger(metrics.operations) || metrics.operations < 0) {
    throw new Error("runner returned an invalid operations");
  }
  if (metrics.operations === 0) {
    throw new Error("runner returned no operations");
  }
  if (!Number.isSafeInteger(metrics.bytes) || metrics.bytes < 0) {
    throw new Error("runner returned an invalid bytes");
  }
  for (const [name, value] of Object.entries(metrics)) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
      throw new Error(`runner returned an invalid ${name}`);
    }
    if (
      value !== undefined &&
      (name === "queuePeak" || name === "idleFrames") &&
      value > MAX_NAMED_PERFORMANCE_METRIC
    ) {
      throw new Error(`runner returned an invalid ${name}`);
    }
  }
}

export interface NamedPerformanceMetricObservation {
  readonly idleFrames: number | undefined;
  readonly idleFramesObserved: boolean;
  readonly queuePeak: number | undefined;
  readonly queuePeakObserved: boolean;
}

export function observeNamedPerformanceMetricSample(
  previous: NamedPerformanceMetricObservation,
  metrics: NamedPerformanceMetrics,
): NamedPerformanceMetricObservation {
  const idleFrames = observeMetric(
    previous.idleFrames,
    previous.idleFramesObserved,
    metrics.idleFrames,
  );
  const queuePeak = observeMetric(
    previous.queuePeak,
    previous.queuePeakObserved,
    metrics.queuePeak,
  );
  return Object.freeze({
    idleFrames: idleFrames.value,
    idleFramesObserved: idleFrames.observed,
    queuePeak: queuePeak.value,
    queuePeakObserved: queuePeak.observed,
  });
}

function observeMetric(
  previous: number | undefined,
  previousObserved: boolean,
  current: number | undefined,
): Readonly<{ readonly observed: boolean; readonly value: number | undefined }> {
  if (
    (previous !== undefined && !isBoundedNamedPerformanceMetric(previous)) ||
    (current !== undefined && !isBoundedNamedPerformanceMetric(current))
  ) {
    throw new NamedPerformanceFailure("named performance metric observation is invalid");
  }
  if (!previousObserved || current === undefined) {
    return Object.freeze({ observed: false, value: undefined });
  }
  return Object.freeze({ observed: true, value: Math.max(previous ?? 0, current) });
}

function isBoundedNamedPerformanceMetric(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_NAMED_PERFORMANCE_METRIC;
}

export function metricsJson(metrics: NamedPerformanceMetrics): JsonObject {
  const value: Record<string, JsonValue> = {
    bytes: metrics.bytes,
    operations: metrics.operations,
  };
  if (metrics.queuePeak !== undefined) value.queuePeak = metrics.queuePeak;
  if (metrics.acceptedBytes !== undefined) value.acceptedBytes = metrics.acceptedBytes;
  if (metrics.editorCommands !== undefined) value.editorCommands = metrics.editorCommands;
  if (metrics.events !== undefined) value.events = metrics.events;
  if (metrics.errors !== undefined) value.errors = metrics.errors;
  if (metrics.frameCells !== undefined) value.frameCells = metrics.frameCells;
  if (metrics.idleFrames !== undefined) value.idleFrames = metrics.idleFrames;
  if (metrics.parserChunks !== undefined) value.parserChunks = metrics.parserChunks;
  if (metrics.remainderBytes !== undefined) value.remainderBytes = metrics.remainderBytes;
  if (metrics.renderPasses !== undefined) value.renderPasses = metrics.renderPasses;
  if (metrics.writerCalls !== undefined) value.writerCalls = metrics.writerCalls;
  return Object.freeze(value);
}

export function stableMetricsJson(metrics: NamedPerformanceMetrics): JsonObject {
  return metricsJson({ ...metrics, idleFrames: undefined, queuePeak: undefined });
}

export function observedMetricsForSamples(
  metrics: NamedPerformanceMetrics,
  observation: NamedPerformanceMetricObservation,
): NamedPerformanceMetrics {
  return Object.freeze({
    ...metrics,
    ...(observation.queuePeakObserved && observation.queuePeak !== undefined
      ? { queuePeak: observation.queuePeak }
      : { queuePeak: undefined }),
    ...(observation.idleFramesObserved && observation.idleFrames !== undefined
      ? { idleFrames: observation.idleFrames }
      : { idleFrames: undefined }),
  });
}

export function normalizeNamedPerformanceRequiredMetrics(
  required: readonly NamedPerformanceMetricName[] | undefined,
  workloads: readonly NamedPerformanceWorkload[] | undefined,
): readonly NamedPerformanceMetricName[] {
  if (required === undefined) return Object.freeze([]);
  if (workloads === undefined) {
    throw new NamedPerformanceFailure("required metrics need required workloads");
  }
  return normalizeMetricList(required, false);
}

export function resolveNamedPerformanceRequiredMetrics(
  options: NamedPerformanceOptions,
): Readonly<Partial<Record<NamedPerformanceWorkload, readonly NamedPerformanceMetricName[]>>> {
  const requiredWorkloads = options.requiredWorkloads;
  if (options.requiredMetrics !== undefined && options.requiredMetricsByWorkload !== undefined) {
    throw new NamedPerformanceFailure(
      "required metrics cannot be combined with per-workload required metrics",
    );
  }
  if (options.requiredMetrics !== undefined) {
    const requiredMetrics = normalizeNamedPerformanceRequiredMetrics(
      options.requiredMetrics,
      requiredWorkloads,
    );
    return Object.freeze(
      Object.fromEntries(
        (requiredWorkloads ?? []).map((workload) => [
          workload,
          requiredReleaseMetrics(options, workload, requiredMetrics),
        ]),
      ) as Partial<Record<NamedPerformanceWorkload, readonly NamedPerformanceMetricName[]>>,
    );
  }
  if (requiredWorkloads === undefined) {
    if (options.requiredMetricsByWorkload !== undefined) {
      throw new NamedPerformanceFailure("required metrics need required workloads");
    }
    return Object.freeze({});
  }
  const source =
    options.requiredMetricsByWorkload ?? NAMED_PERFORMANCE_REQUIRED_METRICS_BY_WORKLOAD;
  const normalized = normalizeNamedPerformanceRequiredMetricsByWorkload(source, requiredWorkloads);
  return Object.freeze(
    Object.fromEntries(
      requiredWorkloads.map((workload) => [
        workload,
        requiredReleaseMetrics(options, workload, normalized[workload] ?? Object.freeze([])),
      ]),
    ) as Partial<Record<NamedPerformanceWorkload, readonly NamedPerformanceMetricName[]>>,
  );
}

function requiredReleaseMetrics(
  options: NamedPerformanceOptions,
  workload: NamedPerformanceWorkload,
  configured: readonly NamedPerformanceMetricName[],
): readonly NamedPerformanceMetricName[] {
  if (options.enforceThresholds !== true) return configured;
  const required = NAMED_PERFORMANCE_REQUIRED_METRICS_BY_WORKLOAD[workload] ?? [];
  const merged = [...required, ...configured].filter(
    (metric, index, metrics) => metrics.indexOf(metric) === index,
  );
  return normalizeMetricList(merged, true);
}

export function normalizeNamedPerformanceRequiredMetricsByWorkload(
  required: Partial<
    Readonly<Record<NamedPerformanceWorkload, readonly NamedPerformanceMetricName[]>>
  >,
  workloads: readonly NamedPerformanceWorkload[],
): Readonly<Partial<Record<NamedPerformanceWorkload, readonly NamedPerformanceMetricName[]>>> {
  for (const workload of Object.keys(required)) {
    if (
      !Object.prototype.hasOwnProperty.call(
        NAMED_PERFORMANCE_REQUIRED_METRICS_BY_WORKLOAD,
        workload,
      )
    ) {
      throw new NamedPerformanceFailure(`unsupported required metric workload ${workload}`);
    }
  }
  const normalized: Partial<
    Record<NamedPerformanceWorkload, readonly NamedPerformanceMetricName[]>
  > = {};
  for (const workload of workloads) {
    if (!Object.prototype.hasOwnProperty.call(required, workload)) {
      throw new NamedPerformanceFailure(`required metrics missing for workload ${workload}`);
    }
    const metrics = required[workload];
    if (metrics === undefined) {
      throw new NamedPerformanceFailure(`required metrics missing for workload ${workload}`);
    }
    normalized[workload] = normalizeMetricList(metrics, true);
  }
  return Object.freeze(normalized);
}

function normalizeMetricList(
  required: readonly NamedPerformanceMetricName[],
  allowEmpty: boolean,
): readonly NamedPerformanceMetricName[] {
  if (
    (!allowEmpty && required.length === 0) ||
    required.length > NAMED_PERFORMANCE_REQUIRED_METRICS.length
  ) {
    throw new NamedPerformanceFailure(
      `required metrics must contain one through ${NAMED_PERFORMANCE_REQUIRED_METRICS.length} entries`,
    );
  }
  const seen = new Set<NamedPerformanceMetricName>();
  for (const metric of required) {
    if (!NAMED_PERFORMANCE_REQUIRED_METRICS.includes(metric)) {
      throw new NamedPerformanceFailure(`unsupported required metric ${metric}`);
    }
    if (seen.has(metric)) throw new NamedPerformanceFailure(`duplicate required metric ${metric}`);
    seen.add(metric);
  }
  return Object.freeze([...required]);
}

type NamedPerformanceThresholdField = keyof NamedPerformanceThreshold;

const NAMED_PERFORMANCE_THRESHOLD_FIELDS: readonly NamedPerformanceThresholdField[] = Object.freeze(
  ["p95Micros", "cpuP95Micros", "cpuMicros", "rssBytes", "queuePeak", "idleFrames"],
);

export function normalizeNamedPerformanceThresholds(
  overrides: Partial<Record<NamedPerformanceWorkload, NamedPerformanceThreshold>> | undefined,
  baselines: Readonly<Record<NamedPerformanceWorkload, NamedPerformanceThreshold>>,
): Partial<Record<NamedPerformanceWorkload, NamedPerformanceThreshold>> {
  if (overrides === undefined) return {};
  const normalized: Partial<Record<NamedPerformanceWorkload, NamedPerformanceThreshold>> = {};
  for (const [workload, value] of Object.entries(overrides)) {
    if (!isNamedPerformanceWorkload(workload, baselines)) {
      throw new NamedPerformanceFailure(`unsupported named performance threshold ${workload}`);
    }
    if (value === undefined) continue;
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new NamedPerformanceFailure(`${workload} threshold must be a plain object`);
    }
    const unknownField = Object.keys(value).find((field) => !isThresholdField(field));
    if (unknownField !== undefined) {
      throw new NamedPerformanceFailure(`unsupported ${workload} threshold field ${unknownField}`);
    }
    const baseline = baselines[workload];
    for (const field of NAMED_PERFORMANCE_THRESHOLD_FIELDS) {
      const limit = value[field];
      if (limit === undefined) continue;
      if (!Number.isSafeInteger(limit) || limit < 0) {
        throw new NamedPerformanceFailure(
          `${workload} ${field} must be a non-negative safe integer`,
        );
      }
      const baselineLimit = baseline[field];
      if (baselineLimit !== undefined && limit > baselineLimit) {
        throw new NamedPerformanceFailure(
          `${workload} ${field} cannot weaken the named performance threshold`,
        );
      }
    }
    normalized[workload] = Object.freeze({ ...baseline, ...value });
  }
  return Object.freeze(normalized);
}

export interface NamedPerformanceEvidenceResolution {
  readonly artifactHash: string | null;
  readonly environment: DedicatedEnvironment | null;
  readonly manifestHash: string | null;
  readonly reason: string;
  readonly status: "absent" | "untrusted" | "accepted";
}

export function resolveNamedPerformanceEvidence(
  evidence: NamedPerformanceDedicatedEvidence | undefined,
): NamedPerformanceEvidenceResolution {
  if (evidence === undefined) {
    return {
      artifactHash: null,
      environment: null,
      manifestHash: null,
      reason: "dedicated timing-gated environment evidence is required",
      status: "absent",
    };
  }
  if (evidence.environmentId.length === 0) {
    throw new NamedPerformanceFailure("dedicated evidence environmentId is empty");
  }
  try {
    validateDedicatedEnvironmentManifest(evidence.manifest);
  } catch (cause: unknown) {
    const detail = cause instanceof Error ? cause.message : "unknown manifest failure";
    throw new NamedPerformanceFailure(`dedicated evidence is invalid: ${detail}`);
  }
  const environment = evidence.manifest.environments.find(
    (candidate) => candidate.environmentId === evidence.environmentId,
  );
  if (environment === undefined) {
    throw new NamedPerformanceFailure(
      `dedicated evidence environment ${evidence.environmentId} is not present in the manifest`,
    );
  }
  validateCurrentBinding(environment, evidence.binding);
  return {
    artifactHash: environment.artifactHash,
    environment,
    manifestHash: evidence.manifest.manifestHash,
    reason: NAMED_PERFORMANCE_EVIDENCE_ADMISSION.enabled
      ? "dedicated environment manifest accepted"
      : NAMED_PERFORMANCE_EVIDENCE_ADMISSION.reason,
    status: NAMED_PERFORMANCE_EVIDENCE_ADMISSION.enabled ? "accepted" : "untrusted",
  };
}

function validateCurrentBinding(
  environment: DedicatedEnvironment,
  binding: NamedPerformanceDedicatedEvidence["binding"] | undefined,
): void {
  if (binding === undefined) {
    throw new NamedPerformanceFailure(
      "dedicated evidence must bind the current artifact and runtime",
    );
  }
  if (!SHA256_PATTERN.test(binding.artifactHash)) {
    throw new NamedPerformanceFailure("dedicated evidence has an invalid artifact binding");
  }
  const expectedArtifactHash = namedPerformanceArtifactHash();
  if (expectedArtifactHash === null || binding.artifactHash !== expectedArtifactHash) {
    throw new NamedPerformanceFailure(
      "dedicated evidence artifact is not bound to the current implementation",
    );
  }
  const expectedRuntime = `Node ${process.versions.node}`;
  if (binding.runtime !== expectedRuntime || environment.runtime !== expectedRuntime) {
    throw new NamedPerformanceFailure(
      "dedicated evidence runtime is not bound to the current runtime",
    );
  }
  if (environment.artifactHash !== binding.artifactHash) {
    throw new NamedPerformanceFailure(
      "dedicated evidence environment is not bound to the current artifact",
    );
  }
  if (environment.architecture !== process.arch) {
    throw new NamedPerformanceFailure(
      "dedicated evidence environment is not bound to the current architecture",
    );
  }
}

export function namedPerformanceArtifactHash(
  repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../.."),
): string | null {
  try {
    const root = resolve(repositoryRoot);
    const relativePaths = namedPerformanceArtifactSourcePaths(root);
    if (relativePaths === null) return null;
    const paths = relativePaths.map((relativePath) => ({
      absolutePath: repositoryPath(root, relativePath),
      relativePath,
    }));
    if (paths.some(({ absolutePath }) => absolutePath === null || !isRegularFile(absolutePath))) {
      return null;
    }
    return hashNamedPerformanceInputs(
      Object.fromEntries(
        paths.map(({ absolutePath, relativePath }) => [
          relativePath,
          sha256Text(readFileSync(requirePath(absolutePath), "utf8")),
        ]),
      ),
    );
  } catch {
    // An unreadable input cannot produce a valid implementation binding.
    return null;
  }
}

/** Return every repository-relative input bound to named performance evidence. */
export function namedPerformanceArtifactSourcePaths(
  repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../.."),
): readonly string[] | null {
  try {
    const root = resolve(repositoryRoot);
    if (!isDirectory(root)) return null;
    if (
      NAMED_PERFORMANCE_SOURCE_ROOTS.some(
        (relativePath) => !isDirectory(repositoryPath(root, relativePath)),
      )
    ) {
      return null;
    }
    const relativePaths = [
      ...NAMED_PERFORMANCE_ARTIFACT_INPUTS,
      ...NAMED_PERFORMANCE_SOURCE_ROOTS.flatMap((relativePath) => sourceFiles(root, relativePath)),
    ];
    const seen = new Set<string>();
    for (const relativePath of relativePaths) {
      if (seen.has(relativePath)) return null;
      seen.add(relativePath);
    }
    const paths = relativePaths.map((relativePath) => repositoryPath(root, relativePath));
    if (paths.some((absolutePath) => absolutePath === null || !isRegularFile(absolutePath))) {
      return null;
    }
    return Object.freeze([...relativePaths]);
  } catch {
    return null;
  }
}

export function hashNamedPerformanceInputs(inputs: Readonly<Record<string, string>>): string {
  return sha256Text(serializeCanonicalJson({ inputs }));
}

function sourceFiles(repositoryRoot: string, relativeRoot: string): readonly string[] {
  const absoluteRoot = requirePath(repositoryPath(repositoryRoot, relativeRoot));
  const output: string[] = [];
  collectSourceFiles(absoluteRoot, relativeRoot, output);
  return output.toSorted();
}

function collectSourceFiles(
  absoluteDirectory: string,
  relativeDirectory: string,
  output: string[],
): void {
  for (const entry of readdirSync(absoluteDirectory, { withFileTypes: true })) {
    const relativePath = `${relativeDirectory}/${entry.name}`;
    const absolutePath = join(absoluteDirectory, entry.name);
    const stats = lstatSync(absolutePath);
    if (stats.isSymbolicLink()) {
      throw new Error(`artifact closure contains a symbolic link: ${relativePath}`);
    }
    if (stats.isDirectory()) {
      collectSourceFiles(absolutePath, relativePath, output);
      continue;
    }
    if (stats.isFile() && /\.(?:cjs|cts|js|json|mjs|mts|ts|tsx)$/u.test(entry.name)) {
      output.push(relativePath);
    }
  }
}

function repositoryPath(root: string, relativePath: string): string | null {
  const absolutePath = resolve(root, relativePath);
  const relation = relative(root, absolutePath);
  if (relation === "" || relation.startsWith("..") || isAbsolute(relation)) return null;
  return absolutePath;
}

function isDirectory(path: string | null): path is string {
  return path !== null && lstatSync(path).isDirectory();
}

function isRegularFile(path: string | null): path is string {
  if (path === null) return false;
  const stats = lstatSync(path);
  return stats.isFile() && !stats.isSymbolicLink();
}

function requirePath(path: string | null): string {
  if (path === null) throw new Error("artifact path escapes repository root");
  return path;
}

export function namedPerformanceGateReady(
  environment: DedicatedEnvironment | null,
  options: NamedPerformanceOptions,
  samples: number,
  sampleResources: boolean,
): boolean {
  return namedPerformanceGateBlockReason(environment, options, samples, sampleResources) === null;
}

export function namedPerformanceGateBlockReason(
  environment: DedicatedEnvironment | null,
  options: NamedPerformanceOptions,
  samples: number,
  sampleResources: boolean,
): string | null {
  if (environment === null) return "dedicated timing-gated environment evidence is required";
  if (!NAMED_PERFORMANCE_EVIDENCE_ADMISSION.enabled) {
    return NAMED_PERFORMANCE_EVIDENCE_ADMISSION.reason;
  }
  if (options.enforceThresholds !== true) {
    return "dedicated performance timing gates require enforceThresholds: true";
  }
  if (environment.availability !== "available") return "dedicated environment is not available";
  if (!environment.dedicatedHost || !environment.timingGate) {
    return "dedicated environment is not timing-gated";
  }
  if (environment.limitations.length > 0 || environment.nextCommand !== null) {
    return "dedicated environment has unresolved limitations";
  }
  if (
    environment.clockMetadata.source !== "monotonic" ||
    environment.clockMetadata.unit !== "microseconds" ||
    environment.clockMetadata.wallClock !== "excluded" ||
    environment.clockMetadata.traces !== "disabled" ||
    environment.clockMetadata.resolutionMicros === null ||
    environment.clockMetadata.resolutionMicros <= 0
  ) {
    return "dedicated environment has no pinned monotonic clock resolution";
  }
  if (options.nowMicros !== undefined)
    return "injected clocks cannot produce dedicated timing evidence";
  if (options.resourceSampler !== undefined) {
    return "injected resource samples cannot produce dedicated timing evidence";
  }
  if (!sampleResources) return "process resource sampling is required for a dedicated gate";
  if (samples < MIN_TIMING_SAMPLES) {
    return `dedicated gates require at least ${MIN_TIMING_SAMPLES} timing samples`;
  }
  if (options.enforceThresholds) {
    const requiredWorkloads = options.requiredWorkloads ?? NAMED_PERFORMANCE_REQUIRED_WORKLOADS;
    for (const workload of NAMED_PERFORMANCE_REQUIRED_WORKLOADS) {
      if (!requiredWorkloads.includes(workload)) {
        return `dedicated gate is missing required workload ${workload}`;
      }
    }
    if (options.workloads !== undefined) {
      for (const workload of requiredWorkloads) {
        if (!options.workloads.includes(workload)) {
          return `dedicated gate is missing required workload ${workload}`;
        }
      }
    }
  }
  return null;
}

export function summarizeNamedPerformanceGate(
  evidence: NamedPerformanceEvidenceResolution,
  gateReady: boolean,
  failures: readonly NamedPerformanceMeasurement[],
  blockReason: string | null,
): {
  readonly failures: number;
  readonly outcome: NamedPerformanceGateOutcome;
  readonly reason: string;
} {
  if (!gateReady) {
    return {
      failures: failures.length,
      outcome: "blocked",
      reason: blockReason ?? evidence.reason,
    };
  }
  if (failures.length > 0) {
    const unmeasured = failures.filter(
      (measurement) => measurement.thresholdOutcome === "not-measured",
    );
    return {
      failures: failures.length,
      outcome: "failed",
      reason:
        unmeasured.length > 0
          ? `${unmeasured.map((measurement) => measurement.workloadId).join(", ")} did not produce required threshold measurements`
          : `${failures.map((measurement) => measurement.workloadId).join(", ")} exceeded a named threshold`,
    };
  }
  return {
    failures: 0,
    outcome: "passed",
    reason: "all named thresholds passed on the dedicated timing-gated environment",
  };
}

function isNamedPerformanceWorkload(
  value: string,
  baselines: Readonly<Record<NamedPerformanceWorkload, NamedPerformanceThreshold>>,
): value is NamedPerformanceWorkload {
  return Object.keys(baselines).some((workload) => workload === value);
}

function isThresholdField(value: string): value is NamedPerformanceThresholdField {
  return NAMED_PERFORMANCE_THRESHOLD_FIELDS.some((field) => field === value);
}
