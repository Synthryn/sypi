const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const MAX_METRIC = 65_536;
const REPORT_FIELDS = Object.freeze([
  "revision",
  "dedicatedHost",
  "thresholdsEnforced",
  "evidence",
  "gate",
  "timing",
  "correctnessHash",
  "measurements",
]);
const MEASUREMENT_FIELDS = Object.freeze([
  "workloadId",
  "variant",
  "samplesMicros",
  "p50Micros",
  "p95Micros",
  "p99Micros",
  "maxMicros",
  "cpuSamplesMicros",
  "cpuP95Micros",
  "cpuMicros",
  "rssBytes",
  "queuePeak",
  "idleFrames",
  "metrics",
  "correctnessHash",
  "threshold",
  "thresholdOutcome",
]);
const METRIC_FIELDS = new Set([
  "operations",
  "queuePeak",
  "bytes",
  "acceptedBytes",
  "editorCommands",
  "events",
  "errors",
  "frameCells",
  "idleFrames",
  "parserChunks",
  "remainderBytes",
  "renderPasses",
  "writerCalls",
]);

export function assertTrustedPerformanceReport(report, environment, options) {
  const workloads = requireWorkloads(options.workloads);
  const thresholds = options.thresholds;
  assertEnvironment(environment, report, options.runtime, options.architecture);
  const value = requireRecord(report, "dedicated performance report");
  requireExactKeys(value, REPORT_FIELDS, "dedicated performance report");
  if (value.revision !== "0.1")
    throw new Error("dedicated performance report revision is unsupported");
  if (value.dedicatedHost !== true || value.thresholdsEnforced !== true) {
    throw new Error("dedicated performance report is not dedicated and threshold-enforced");
  }
  requireDigest(value.correctnessHash, "dedicated performance report.correctnessHash");
  assertEvidence(value.evidence);
  assertGate(value.gate);
  assertTiming(value.timing);
  if (!Array.isArray(value.measurements) || value.measurements.length !== workloads.length) {
    throw new Error("dedicated performance report does not cover the exact workload matrix");
  }
  const seen = new Set();
  for (const measurement of value.measurements) {
    assertMeasurement(measurement, workloads, thresholds, options.minSamples, seen);
  }
}

function assertEnvironment(environment, report, runtime, architecture) {
  const value = requireRecord(environment, "dedicated performance environment");
  requireString(value.environmentId, "dedicated performance environment.environmentId");
  requireDigest(value.artifactHash, "dedicated performance environment.artifactHash");
  requireDigest(value.routeHash, "dedicated performance environment.routeHash");
  if (value.runtime !== runtime) throw new Error("dedicated performance runtime is not current");
  if (value.architecture !== architecture) {
    throw new Error("dedicated performance architecture is not current");
  }
  if (
    value.availability !== "available" ||
    value.dedicatedHost !== true ||
    value.timingGate !== true
  ) {
    throw new Error("dedicated performance environment is not timing-gated");
  }
  if (value.limitations.length !== 0 || value.nextCommand !== null) {
    throw new Error("dedicated performance environment has unresolved limitations");
  }
  if (
    value.clockMetadata.source !== "monotonic" ||
    value.clockMetadata.unit !== "microseconds" ||
    value.clockMetadata.wallClock !== "excluded" ||
    value.clockMetadata.traces !== "disabled" ||
    !Number.isSafeInteger(value.clockMetadata.resolutionMicros) ||
    value.clockMetadata.resolutionMicros <= 0
  ) {
    throw new Error("dedicated performance environment has unsafe clock metadata");
  }
  if (value.route.routeHash !== value.routeHash) {
    throw new Error("dedicated performance environment route binding is stale");
  }
  requireString(value.route.routeId, "dedicated performance environment.route.routeId");
  requireString(value.route.topology, "dedicated performance environment.route.topology");
  const evidence = requireRecord(report?.evidence, "dedicated performance report.evidence");
  if (
    evidence.environmentId !== value.environmentId ||
    evidence.artifactHash !== value.artifactHash
  ) {
    throw new Error("dedicated performance report environment binding is stale");
  }
}

function assertEvidence(evidence) {
  const value = requireRecord(evidence, "dedicated performance report.evidence");
  requireExactKeys(
    value,
    ["artifactHash", "environmentId", "manifestHash", "status"],
    "dedicated performance report.evidence",
  );
  requireString(value.environmentId, "dedicated performance report.evidence.environmentId");
  requireDigest(value.artifactHash, "dedicated performance report.evidence.artifactHash");
  requireDigest(value.manifestHash, "dedicated performance report.evidence.manifestHash");
  if (value.status !== "accepted")
    throw new Error("dedicated performance evidence is not accepted");
}

function assertGate(gate) {
  const value = requireRecord(gate, "dedicated performance report.gate");
  requireExactKeys(value, ["failures", "outcome", "reason"], "dedicated performance report.gate");
  if (value.outcome !== "passed" || value.failures !== 0) {
    throw new Error("dedicated performance report gate did not pass");
  }
  requireString(value.reason, "dedicated performance report.gate.reason");
}

function assertTiming(timing) {
  const value = requireRecord(timing, "dedicated performance report.timing");
  requireExactKeys(value, ["status", "source", "resources"], "dedicated performance report.timing");
  if (
    value.status !== "enforced" ||
    value.source !== "dedicated-monotonic-clock" ||
    value.resources !== "process"
  ) {
    throw new Error("dedicated performance report timing provenance is not trusted");
  }
}

function assertMeasurement(measurement, workloads, thresholds, minSamples, seen) {
  const value = requireRecord(measurement, "dedicated performance measurement");
  requireExactKeys(value, MEASUREMENT_FIELDS, "dedicated performance measurement");
  const workload = requireString(value.workloadId, "dedicated performance measurement.workloadId");
  if (!workloads.includes(workload))
    throw new Error(`dedicated performance workload ${workload} is not required`);
  if (seen.has(workload)) throw new Error(`dedicated performance repeats workload ${workload}`);
  seen.add(workload);
  requireString(value.variant, `dedicated performance ${workload}.variant`);
  requireDigest(value.correctnessHash, `dedicated performance ${workload}.correctnessHash`);
  const samples = requireSamples(value.samplesMicros, minSamples, `${workload}.samplesMicros`);
  const cpuSamples = requireSamples(
    value.cpuSamplesMicros,
    minSamples,
    `${workload}.cpuSamplesMicros`,
  );
  if (cpuSamples.length !== samples.length)
    throw new Error(`dedicated performance ${workload} CPU samples are incomplete`);
  const p95 = percentile(samples, 0.95);
  if (
    value.p50Micros !== percentile(samples, 0.5) ||
    value.p95Micros !== p95 ||
    value.p99Micros !== percentile(samples, 0.99) ||
    value.maxMicros !== percentile(samples, 1)
  ) {
    throw new Error(`dedicated performance ${workload} timing summary is not derived from samples`);
  }
  const cpuP95 = percentile(cpuSamples, 0.95);
  requireInteger(value.cpuP95Micros, `${workload}.cpuP95Micros`);
  requireInteger(value.cpuMicros, `${workload}.cpuMicros`);
  if (
    value.cpuP95Micros !== cpuP95 ||
    value.cpuMicros !== cpuSamples.reduce((total, sample) => total + sample, 0)
  ) {
    throw new Error(`dedicated performance ${workload} CPU summary is not derived from samples`);
  }
  requireInteger(value.rssBytes, `${workload}.rssBytes`, 1);
  assertBoundedMetric(value.queuePeak, `${workload}.queuePeak`);
  assertBoundedMetric(value.idleFrames, `${workload}.idleFrames`);
  assertMetrics(value.metrics, workload, value.queuePeak, value.idleFrames);
  assertThreshold(value.threshold, thresholds[workload], workload);
  if (value.thresholdOutcome !== "within-threshold")
    throw new Error(`dedicated performance ${workload} is outside its threshold`);
  assertWithinThreshold(value, workload);
}

function assertMetrics(metrics, workload, queuePeak, idleFrames) {
  const value = requireRecord(metrics, `dedicated performance ${workload}.metrics`);
  for (const key of Object.keys(value)) {
    if (!METRIC_FIELDS.has(key))
      throw new Error(`dedicated performance ${workload} has unknown metric ${key}`);
    if (key === "queuePeak" || key === "idleFrames") {
      assertBoundedMetric(value[key], `${workload}.metrics.${key}`);
    } else {
      assertOptionalMetric(value[key], `${workload}.metrics.${key}`);
    }
  }
  requireInteger(value.operations, `${workload}.metrics.operations`, 1);
  requireInteger(value.bytes, `${workload}.metrics.bytes`);
  if (
    (queuePeak === null || queuePeak === undefined) &&
    value.queuePeak !== null &&
    value.queuePeak !== undefined
  ) {
    throw new Error(`dedicated performance ${workload} queue claim is stale`);
  }
  if (queuePeak !== null && queuePeak !== undefined && value.queuePeak !== queuePeak) {
    throw new Error(`dedicated performance ${workload} queue claim is stale`);
  }
  if (
    (idleFrames === null || idleFrames === undefined) &&
    value.idleFrames !== null &&
    value.idleFrames !== undefined
  ) {
    throw new Error(`dedicated performance ${workload} idle claim is stale`);
  }
  if (idleFrames !== null && idleFrames !== undefined && value.idleFrames !== idleFrames) {
    throw new Error(`dedicated performance ${workload} idle claim is stale`);
  }
  if (workload === "idle" && idleFrames !== 0)
    throw new Error("dedicated performance idle workload did not prove zero idle frames");
  if (
    (workload === "parser-flood" || workload === "partial-writer") &&
    (queuePeak === null || queuePeak === undefined)
  ) {
    throw new Error(`dedicated performance ${workload} did not prove queue pressure`);
  }
}

function assertThreshold(actual, expected, workload) {
  const value = requireRecord(actual, `dedicated performance ${workload}.threshold`);
  const target = requireRecord(expected, `dedicated performance ${workload} baseline threshold`);
  requireExactKeys(value, Object.keys(target), `dedicated performance ${workload}.threshold`);
  for (const [key, limit] of Object.entries(target)) {
    if (value[key] !== limit)
      throw new Error(`dedicated performance ${workload} threshold is not pinned`);
  }
}

function assertWithinThreshold(measurement, workload) {
  const threshold = measurement.threshold;
  if (threshold.p95Micros !== undefined && measurement.p95Micros > threshold.p95Micros)
    throw new Error(`dedicated performance ${workload} p95 exceeds threshold`);
  if (threshold.cpuP95Micros !== undefined && measurement.cpuP95Micros > threshold.cpuP95Micros)
    throw new Error(`dedicated performance ${workload} CPU p95 exceeds threshold`);
  if (threshold.cpuMicros !== undefined && measurement.cpuMicros > threshold.cpuMicros)
    throw new Error(`dedicated performance ${workload} CPU exceeds threshold`);
  if (threshold.rssBytes !== undefined && measurement.rssBytes > threshold.rssBytes)
    throw new Error(`dedicated performance ${workload} RSS exceeds threshold`);
  if (threshold.queuePeak !== undefined && measurement.queuePeak > threshold.queuePeak)
    throw new Error(`dedicated performance ${workload} queue exceeds threshold`);
  if (threshold.idleFrames !== undefined && measurement.idleFrames > threshold.idleFrames)
    throw new Error(`dedicated performance ${workload} idle frames exceed threshold`);
}

function requireWorkloads(workloads) {
  if (!Array.isArray(workloads) || workloads.length === 0)
    throw new Error("dedicated performance workload matrix is empty");
  const seen = new Set();
  for (const workload of workloads) {
    requireString(workload, "dedicated performance workload");
    if (seen.has(workload)) throw new Error(`dedicated performance repeats workload ${workload}`);
    seen.add(workload);
  }
  return workloads;
}

function requireSamples(value, minimum, label) {
  if (!Array.isArray(value) || value.length < minimum)
    throw new Error(`${label} needs at least ${minimum} samples`);
  for (const sample of value) requireInteger(sample, label);
  return value;
}

function assertOptionalMetric(value, label) {
  if (value !== null && value !== undefined) requireInteger(value, label);
}

function assertBoundedMetric(value, label) {
  assertOptionalMetric(value, label);
  if (value !== null && value !== undefined && value > MAX_METRIC) {
    throw new Error(`${label} is invalid`);
  }
}

function requireInteger(value, label, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`${label} is invalid`);
}

function requireDigest(value, label) {
  requireString(value, label);
  if (!SHA256_PATTERN.test(value)) throw new Error(`${label} is not a SHA-256 digest`);
}

function requireString(value, label) {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} is invalid`);
  return value;
}

function requireRecord(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error(`${label} must be an object`);
  return value;
}

function requireExactKeys(value, fields, label) {
  const expected = new Set(fields);
  for (const key of Object.keys(value))
    if (!expected.has(key)) throw new Error(`${label} has unknown field ${key}`);
  for (const field of fields)
    if (!Object.hasOwn(value, field)) throw new Error(`${label}.${field} is required`);
}

function percentile(values, ratio) {
  const ordered = values.toSorted((left, right) => left - right);
  return ordered[Math.min(ordered.length - 1, Math.ceil(ordered.length * ratio) - 1)] ?? 0;
}
