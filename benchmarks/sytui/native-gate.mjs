#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";

const DEFAULT_CONTROL_ROOT = "/Users/dev/Projects/SyTUI/orchestration";
const CONTROL_ROOT = resolve(process.env.SYTUI_CONTROL_ROOT ?? DEFAULT_CONTROL_ROOT);
const DEFAULT_OUTPUT = join(CONTROL_ROOT, "artifacts", "P4-06");

export const NATIVE_GATE_SCHEMA_VERSION = 1;
export const NATIVE_TRIGGER_THRESHOLDS = Object.freeze({
  hardBudgetMissPercent: 20,
  requiredDedicatedReruns: 2,
  stableBulkCpuPercent: 50,
});
export const NATIVE_GATES = Object.freeze([
  Object.freeze({
    id: "violating-p95",
    threshold: ">=40% improvement",
    requirement: "violating-workload p95, including bridge cost",
  }),
  Object.freeze({
    id: "violating-p99",
    threshold: ">=30% improvement",
    requirement: "violating-workload p99, including bridge cost",
  }),
  Object.freeze({
    id: "eligible-geometric-mean",
    threshold: ">=20% improvement",
    requirement: "eligible workload geometric mean, including bridge cost",
  }),
  Object.freeze({
    id: "common-regression",
    threshold: "<=10% regression",
    requirement: "common-workload p95 regression",
  }),
  Object.freeze({
    id: "bridge-cost",
    threshold: "<=10% of violating time",
    requirement: "crossing and serialization cost",
  }),
  Object.freeze({
    id: "cold-start",
    threshold: "<=25 ms p95 increase",
    requirement: "cold-start p95",
  }),
  Object.freeze({
    id: "resident-memory",
    threshold: "<=16 MiB increase",
    requirement: "W01-1000 RSS",
  }),
  Object.freeze({
    id: "artifact-matrix",
    threshold: "100% declared matrix",
    requirement: "packed artifact loading",
  }),
  Object.freeze({
    id: "safety-fallback",
    threshold: "required",
    requirement: "panic safety, revision refusal, and TypeScript fallback",
  }),
  Object.freeze({
    id: "conformance",
    threshold: "zero mismatch",
    requirement:
      "semantic, CellFrame, transaction, parser, Unicode, accessibility, adapter, recovery, and failure vectors",
  }),
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonEmptyString(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function relativeControlPath(controlRoot, file) {
  return relative(controlRoot, file) || basename(file);
}

function readEvidence(file, label, controlRoot) {
  const path = relativeControlPath(controlRoot, file);
  if (!existsSync(file)) {
    return {
      label,
      path,
      sha256: null,
      status: "unavailable",
      value: null,
      reason: `${label} is unavailable at ${path}`,
    };
  }
  try {
    const text = readFileSync(file, "utf8");
    return {
      label,
      path,
      sha256: sha256(text),
      status: "available",
      value: JSON.parse(text),
      reason: null,
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown read failure";
    return {
      label,
      path,
      sha256: null,
      status: "malformed",
      value: null,
      reason: `${label} cannot be used: ${detail}`,
    };
  }
}

function sourceEvidence(evidence) {
  return {
    label: evidence.label,
    path: evidence.path,
    sha256: evidence.sha256,
    status: evidence.status,
  };
}

function readPrerequisites(controlRoot) {
  const p404 = {
    manifest: readEvidence(
      join(controlRoot, "artifacts", "P4-04", "environment-manifest.json"),
      "P4-04 environment manifest",
      controlRoot,
    ),
    results: readEvidence(
      join(controlRoot, "artifacts", "P4-04", "W00-W11-results.json"),
      "P4-04 W00-W11 results",
      controlRoot,
    ),
  };
  const p405 = {
    equivalence: readEvidence(
      join(controlRoot, "artifacts", "P4-05", "dirty-equivalence-report.json"),
      "P4-05 dirty equivalence report",
      controlRoot,
    ),
    value: readEvidence(
      join(controlRoot, "artifacts", "P4-05", "value-gate-results.json"),
      "P4-05 value gate results",
      controlRoot,
    ),
  };
  return { p404, p405 };
}

function candidateRuns(value) {
  if (!isRecord(value)) return [];
  for (const key of ["reruns", "dedicatedReruns", "runs"]) {
    if (Array.isArray(value[key])) return value[key];
  }
  return [];
}

function candidateMeasurements(run) {
  if (!isRecord(run)) return [];
  for (const key of ["workloads", "records", "measurements"]) {
    if (Array.isArray(run[key])) return run[key];
  }
  return [];
}

function numberField(value, keys) {
  for (const key of keys) {
    const number = finiteNumber(value?.[key]);
    if (number !== null) return number;
  }
  return null;
}

function booleanField(value, keys) {
  for (const key of keys) {
    if (typeof value?.[key] === "boolean") return value[key];
  }
  return null;
}

function workloadMeasurement(measurement, result) {
  const workloadId =
    nonEmptyString(measurement.workloadId) ?? nonEmptyString(result.workloadId) ?? null;
  const stableBulkCpuPercent =
    numberField(measurement, ["stableBulkCpuPercent", "bulkCpuPercent"]) ??
    numberField(result, ["stableBulkCpuPercent", "bulkCpuPercent"]);
  const stableBulkCpu =
    booleanField(measurement, ["stableBulkCpu", "bulkCpuStable"]) ??
    booleanField(result, ["stableBulkCpu", "bulkCpuStable"]);
  return {
    stableBulkCpu,
    stableBulkCpuPercent,
    workloadId,
  };
}

function violationMeasurement(measurement, result) {
  const observed =
    numberField(measurement, ["p95Micros", "observedP95Micros"]) ??
    numberField(result, ["p95Micros", "observedP95Micros"]);
  const budget =
    numberField(measurement, ["hardBudgetMicros", "budgetMicros"]) ??
    numberField(result, ["hardBudgetMicros", "budgetMicros"]);
  const explicitMiss =
    numberField(measurement, ["hardBudgetMissPercent", "missPercent"]) ??
    numberField(result, ["hardBudgetMissPercent", "missPercent"]);
  const metric = nonEmptyString(measurement.metric) ?? nonEmptyString(result.metric);
  const isP95 = metric === null || metric === "p95";
  const missPercent =
    explicitMiss !== null
      ? explicitMiss
      : observed !== null && budget !== null && budget > 0
        ? ((observed - budget) / budget) * 100
        : null;
  if (!isP95 || missPercent === null) return null;
  const workload = workloadMeasurement(measurement, result);
  return {
    budgetMicros: budget,
    missPercent,
    observedP95Micros: observed,
    stableBulkCpu: workload.stableBulkCpu,
    stableBulkCpuPercent: workload.stableBulkCpuPercent,
    stableBulkCpuQualified:
      workload.workloadId !== null &&
      workload.stableBulkCpu === true &&
      workload.stableBulkCpuPercent !== null &&
      workload.stableBulkCpuPercent >= NATIVE_TRIGGER_THRESHOLDS.stableBulkCpuPercent,
    workloadId: workload.workloadId ?? "unidentified workload",
    workloadIdentified: workload.workloadId !== null,
  };
}

function selectViolatingMeasurement(misses) {
  return (
    [...misses].toSorted(
      (left, right) =>
        right.missPercent - left.missPercent || left.workloadId.localeCompare(right.workloadId),
    )[0] ?? null
  );
}

function measurementEvidence(run) {
  const measurements = candidateMeasurements(run);
  const misses = [];

  for (const measurement of measurements) {
    if (!isRecord(measurement)) continue;
    const result = isRecord(measurement.result) ? measurement.result : measurement;
    const violation = violationMeasurement(measurement, result);
    if (violation !== null) misses.push(violation);
  }

  const runTrigger = isRecord(run.triggerEvidence) ? run.triggerEvidence : null;
  if (runTrigger !== null) {
    const triggerViolation = violationMeasurement(runTrigger, runTrigger);
    if (triggerViolation !== null && misses.length === 0) misses.push(triggerViolation);
  }

  const violatingMeasurement = selectViolatingMeasurement(misses);
  const hardBudgetMissPercent = misses.reduce(
    (highest, candidate) => Math.max(highest, candidate.missPercent),
    Number.NEGATIVE_INFINITY,
  );
  return {
    hardBudgetMissPercent:
      hardBudgetMissPercent === Number.NEGATIVE_INFINITY ? null : hardBudgetMissPercent,
    misses,
    violatingMeasurement,
  };
}

function summarizeRun(run, index) {
  const value = isRecord(run) ? run : {};
  const evidence = measurementEvidence(value);
  const availability = nonEmptyString(value.availability) ?? "unavailable";
  const status = nonEmptyString(value.status) ?? "unavailable";
  const dedicatedHost = value.dedicatedHost === true;
  const timingGate = value.timingGate === true;
  const environmentId =
    nonEmptyString(value.environmentId) ??
    (isRecord(value.environment) ? nonEmptyString(value.environment.environmentId) : null);
  const manifestHash =
    nonEmptyString(value.manifestHash) ??
    nonEmptyString(value.environmentManifestHash) ??
    (isRecord(value.environment) ? nonEmptyString(value.environment.manifestHash) : null);
  const suppliedRunId = nonEmptyString(value.runId);
  const runId = suppliedRunId ?? `rerun-${index + 1}`;
  const pinnedEnvironment = environmentId !== null && manifestHash !== null;
  const violatingMeasurement = evidence.violatingMeasurement;
  const qualifyingMiss =
    dedicatedHost &&
    timingGate &&
    availability === "available" &&
    status === "available" &&
    evidence.hardBudgetMissPercent !== null &&
    evidence.hardBudgetMissPercent > NATIVE_TRIGGER_THRESHOLDS.hardBudgetMissPercent;
  const qualifyingBulkCpu =
    qualifyingMiss && violatingMeasurement !== null && violatingMeasurement.stableBulkCpuQualified;
  return {
    availability,
    dedicatedHost,
    environmentId,
    hardBudgetMissPercent: evidence.hardBudgetMissPercent,
    hardBudgetMissQualified: qualifyingMiss,
    manifestHash,
    pinnedEnvironment,
    runId,
    runIdentityPresent: suppliedRunId !== null,
    stableBulkCpu: violatingMeasurement?.stableBulkCpu ?? null,
    stableBulkCpuPercent: violatingMeasurement?.stableBulkCpuPercent ?? null,
    stableBulkCpuQualified: qualifyingBulkCpu,
    status,
    timingGate,
    violatingWorkloadId: violatingMeasurement?.workloadId ?? null,
    violations: evidence.misses,
  };
}

function p405Ready(value) {
  if (!isRecord(value)) return false;
  return value.status === "passed" && value.availability === "available";
}

export function evaluateNativeTrigger({ p404, p405 }) {
  const rawRuns = candidateRuns(p404);
  const runs = rawRuns.map(summarizeRun);
  const dedicatedRuns = runs.filter(
    (run) =>
      run.dedicatedHost &&
      run.timingGate &&
      run.availability === "available" &&
      run.status === "available" &&
      run.runIdentityPresent &&
      run.pinnedEnvironment,
  );
  const environmentGroups = new Map();
  for (const run of dedicatedRuns) {
    const key = JSON.stringify([run.environmentId, run.manifestHash]);
    const group = environmentGroups.get(key) ?? [];
    group.push(run);
    environmentGroups.set(key, group);
  }
  const uniqueEnvironmentGroups = [...environmentGroups.values()].map((group) => [
    ...new Map(group.map((run) => [run.runId, run])).values(),
  ]);
  const sameEnvironmentReruns = uniqueEnvironmentGroups.filter(
    (group) => group.length >= NATIVE_TRIGGER_THRESHOLDS.requiredDedicatedReruns,
  );
  const qualifyingEnvironmentGroups = sameEnvironmentReruns.filter(
    (group) =>
      group.filter((run) => run.hardBudgetMissQualified).length >=
        NATIVE_TRIGGER_THRESHOLDS.requiredDedicatedReruns &&
      group.filter((run) => run.stableBulkCpuQualified).length >=
        NATIVE_TRIGGER_THRESHOLDS.requiredDedicatedReruns,
  );
  const sameEnvironmentRuns = sameEnvironmentReruns.flat();
  const qualifyingMisses = sameEnvironmentRuns.filter((run) => run.hardBudgetMissQualified);
  const qualifyingBulkCpu = sameEnvironmentRuns.filter((run) => run.stableBulkCpuQualified);
  const prerequisites = {
    p404Reruns: dedicatedRuns.length > 0,
    p405Optimization: p405Ready(p405),
  };
  const reasons = [];
  if (rawRuns.length === 0) {
    reasons.push("P4-04 does not record dedicated-host reruns with timing-gated evidence");
  }
  if (rawRuns.length > 0 && dedicatedRuns.length === 0) {
    reasons.push(
      "P4-04 reruns lack explicit run identity, a pinned manifest, or a dedicated timing gate",
    );
  }
  if (dedicatedRuns.length < NATIVE_TRIGGER_THRESHOLDS.requiredDedicatedReruns) {
    reasons.push(
      `only ${dedicatedRuns.length} pinned eligible dedicated-host rerun(s) are recorded; ${NATIVE_TRIGGER_THRESHOLDS.requiredDedicatedReruns} are required`,
    );
  }
  if (sameEnvironmentReruns.length === 0) {
    reasons.push(
      `fewer than ${NATIVE_TRIGGER_THRESHOLDS.requiredDedicatedReruns} reruns share the same pinned environment identity and manifest`,
    );
  }
  if (
    sameEnvironmentReruns.length > 0 &&
    qualifyingMisses.length < NATIVE_TRIGGER_THRESHOLDS.requiredDedicatedReruns
  ) {
    reasons.push(
      `fewer than ${NATIVE_TRIGGER_THRESHOLDS.requiredDedicatedReruns} same-environment reruns exceed the hard-budget threshold of >${NATIVE_TRIGGER_THRESHOLDS.hardBudgetMissPercent}%`,
    );
  }
  if (
    sameEnvironmentReruns.length > 0 &&
    qualifyingBulkCpu.length < NATIVE_TRIGGER_THRESHOLDS.requiredDedicatedReruns
  ) {
    reasons.push(
      `fewer than ${NATIVE_TRIGGER_THRESHOLDS.requiredDedicatedReruns} same-environment violating reruns record stable bulk CPU of >=${NATIVE_TRIGGER_THRESHOLDS.stableBulkCpuPercent}% on the violating workload`,
    );
  }
  if (!prerequisites.p405Optimization) {
    reasons.push("P4-05 ordinary-optimization evidence is conditional or unavailable");
  }
  const triggered =
    prerequisites.p404Reruns &&
    prerequisites.p405Optimization &&
    qualifyingEnvironmentGroups.length > 0;
  return {
    evidenceStatus:
      triggered || (dedicatedRuns.length > 0 && p405Ready(p405)) ? "available" : "unavailable",
    prerequisites,
    reasons: [...new Set(reasons)],
    required: {
      dedicatedHostReruns: NATIVE_TRIGGER_THRESHOLDS.requiredDedicatedReruns,
      hardBudgetMissPercent: NATIVE_TRIGGER_THRESHOLDS.hardBudgetMissPercent,
      stableBulkCpuPercent: NATIVE_TRIGGER_THRESHOLDS.stableBulkCpuPercent,
    },
    runs,
    status: triggered ? "triggered" : "not-triggered",
    triggered,
  };
}

function sourceStatus(evidence) {
  return evidence.status === "available" ? "available" : "unavailable";
}

function markdownDecision(decision, sources) {
  const rerunRows = decision.runs.length
    ? decision.runs
        .map(
          (run) =>
            `| ${run.runId} | ${run.environmentId ?? "unavailable"} | ${run.manifestHash ?? "unavailable"} | ${run.dedicatedHost ? "yes" : "no"} | ${run.timingGate ? "yes" : "no"} | ${run.violatingWorkloadId ?? "unavailable"} | ${run.hardBudgetMissPercent === null ? "unavailable" : `${run.hardBudgetMissPercent.toFixed(2)}%`} | ${run.stableBulkCpuPercent === null ? "unavailable" : `${run.stableBulkCpuPercent.toFixed(2)}%`} | ${run.hardBudgetMissQualified && run.stableBulkCpuQualified ? "qualifies" : "does not qualify"} |`,
        )
        .join("\n")
    : "| none recorded | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | unavailable | does not qualify |";
  return `# P4-06 native trigger decision

## Decision

- status: **${decision.status}**
- native production package: **not started**
- TypeScript reference path: **retained**
- Rust/Wasm measurements: **not run**

The TECH trigger is conjunctive. It requires a hard-budget miss of **more than
20%** on **two dedicated-host reruns** after ordinary optimization, and
**at least 50%** stable bulk CPU in the violating p95. No native spike is
permitted while either prerequisite is conditional or unavailable.

## Recorded reruns

| rerun | environment | manifest | dedicated host | timing gate | violating workload | hard-budget miss | stable bulk CPU | result |
| --- | --- | --- | --- | --- | --- | ---: | ---: | --- |
${rerunRows}

## Prerequisites

- P4-04 dedicated rerun evidence: ${decision.prerequisites.p404Reruns ? "available" : "unavailable"}
- P4-05 ordinary-optimization evidence: ${decision.prerequisites.p405Optimization ? "available" : "unavailable"}
- P4-04 environment manifest: ${sourceStatus(sources.p404.manifest)} (\`${sources.p404.manifest.path}\`)
- P4-04 W00-W11 results: ${sourceStatus(sources.p404.results)} (\`${sources.p404.results.path}\`)
- P4-05 value gate results: ${sourceStatus(sources.p405.value)} (\`${sources.p405.value.path}\`)
- P4-05 equivalence report: ${sourceStatus(sources.p405.equivalence)} (\`${sources.p405.equivalence.path}\`)

## Reasons

${decision.reasons.map((reason) => `- ${reason}`).join("\n")}

## Next safe action

Provision the registered dedicated hosts, rerun the P4-04 workloads twice with
the monotonic timing gate enabled, record explicit p95 budget and stable bulk
CPU evidence, then rerun P4-05 ordinary optimization. Do not add a native
package or retain a native spike before those receipts exist.
`;
}

function markdownNativeGates(decision) {
  const rows = NATIVE_GATES.map(
    (gate) => `| ${gate.id} | ${gate.threshold} | not run | ${gate.requirement} |`,
  ).join("\n");
  return `# P4-06 native gate report

## Result

- trigger: **${decision.triggered ? "met" : "not met"}**
- native candidate comparison: **${decision.triggered ? "required before promotion" : "not applicable"}**
- production native package: **not started**
- measurements: **none claimed**

The trigger must pass before a disposable FrameKernel experiment is allowed.
Because the trigger is not met, Rust Node-API and Rust-Wasm are both recorded
as not run; this report does not substitute local or conditional timings.

## Native promotion gates

| gate | threshold | status | evidence |
| --- | --- | --- | --- |
${rows}

Every native gate remains unevaluable until the trigger is evidenced. A future
candidate must use identical semantic inputs, capabilities, profiles, and
route evidence, include bridge cost, and retain the TypeScript fallback.
`;
}

function markdownFallback(decision, prerequisites) {
  const equivalence = isRecord(prerequisites.p405.equivalence.value)
    ? prerequisites.p405.equivalence.value
    : null;
  const corpusMismatches = numberField(equivalence?.corpus, ["mismatches"]);
  const generatedMismatches = numberField(equivalence?.generated, ["mismatches"]);
  const transitionCount = numberField(equivalence?.generated, ["transitions"]);
  const mismatchLine =
    corpusMismatches !== null && generatedMismatches !== null
      ? `- recorded equivalence mismatches: corpus ${corpusMismatches}, generated ${generatedMismatches}${transitionCount === null ? "" : ` across ${transitionCount} generated transitions`}`
      : "- recorded equivalence mismatches: unavailable in the conditional prerequisite";
  return `# P4-06 TypeScript fallback report

## Retained path

- status: **retained**
- native trigger: **${decision.triggered ? "met" : "not met"}**
- native package: **absent**
- native spike: **removed/not started**
- fallback: complete TypeScript reference construction and cell diff path

The trigger decision is fail-closed. Conditional P4-04 timing and unavailable
P4-05 value evidence cannot justify a language or architecture change. The
existing TypeScript path remains the only production path and keeps full-frame
rebuild diagnostics available.

## Existing prerequisite evidence

${mismatchLine}
- P4-05 value status: ${isRecord(prerequisites.p405.value.value) ? (prerequisites.p405.value.value.status ?? "unavailable") : "unavailable"}
- P4-04 timing gate: ${isRecord(prerequisites.p404.results.value) ? (prerequisites.p404.results.value.timingGate ?? "unavailable") : "unavailable"}

## Recovery and re-evaluation

Keep dirty work disabled while its own value gate is conditional. Re-run the
registered P4-04 and P4-05 commands after dedicated-host receipts are
available. Only then may the P4-06 trigger be evaluated again; until that
point, no Rust/Wasm artifact, package, measurement, or production dependency
is allowed.
`;
}

function engineComparison(decision, sources) {
  return {
    schemaVersion: NATIVE_GATE_SCHEMA_VERSION,
    ticket: "P4-06",
    status: decision.status,
    comparisonPerformed: false,
    trigger: decision,
    decision: "retain-typescript",
    identicalInputs: null,
    engines: [
      {
        id: "typescript-reference",
        role: "production-reference",
        status: "retained",
        measurements: [],
      },
      {
        id: "rust-node-api",
        role: "disposable-experiment",
        status: "not-run",
        measurements: [],
      },
      {
        id: "rust-wasm",
        role: "disposable-experiment",
        status: "not-run",
        measurements: [],
      },
    ],
    sourceEvidence: {
      p404Manifest: sourceEvidence(sources.p404.manifest),
      p404Results: sourceEvidence(sources.p404.results),
      p405Equivalence: sourceEvidence(sources.p405.equivalence),
      p405Value: sourceEvidence(sources.p405.value),
    },
  };
}

function writeBundle(output, files) {
  const parent = dirname(output);
  mkdirSync(parent, { recursive: true });
  const temporary = mkdtempSync(join(parent, `${basename(output)}.tmp-`));
  try {
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(join(temporary, name), content);
    }
    mkdirSync(output, { recursive: true });
    for (const name of Object.keys(files)) {
      renameSync(join(temporary, name), join(output, name));
    }
  } finally {
    rmSync(temporary, { force: true, recursive: true });
  }
}

function parseArguments(argv) {
  let output = DEFAULT_OUTPUT;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--") continue;
    if (argument === "--output") {
      const value = argv[index + 1];
      if (value === undefined || value.length === 0 || value.startsWith("--")) {
        throw new Error("--output requires a directory");
      }
      output = resolve(value);
      index += 1;
      continue;
    }
    throw new Error(`unknown option ${argument}`);
  }
  return output;
}

export function buildNativeArtifacts({ controlRoot = CONTROL_ROOT, output = DEFAULT_OUTPUT } = {}) {
  const prerequisites = readPrerequisites(controlRoot);
  const p404 = prerequisites.p404.results.value;
  const p405 = prerequisites.p405.value.value;
  const decision = evaluateNativeTrigger({ p404, p405 });
  const sources = prerequisites;
  const files = {
    "native-trigger-decision.md": markdownDecision(decision, sources),
    "engine-comparison.json": canonicalJson(engineComparison(decision, sources)),
    "native-gate-report.md": markdownNativeGates(decision),
    "fallback-report.md": markdownFallback(decision, prerequisites),
  };
  writeBundle(output, files);
  return { decision, files, output, prerequisites };
}

function main() {
  const output = parseArguments(process.argv.slice(2));
  const result = buildNativeArtifacts({ controlRoot: CONTROL_ROOT, output });
  process.stdout.write(
    `${JSON.stringify({
      output,
      status: result.decision.status,
      ticket: "P4-06",
      triggered: result.decision.triggered,
      artifacts: Object.keys(result.files),
    })}\n`,
  );
}

if (
  process.argv[1] !== undefined &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === realpathSync(import.meta.filename)
) {
  try {
    main();
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown P4-06 failure";
    process.stderr.write(`p4-06: ${detail}\n`);
    process.exitCode = 1;
  }
}
