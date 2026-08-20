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
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const COMMIT_PATTERN = /^[a-f0-9]{40}$/u;
const SPEC_REVISION = "0.2";
const P4_BENCHMARK_REVISION = "0.1";
const P404_ARTIFACTS = [
  "environment-manifest.json",
  "W00-W11-results.json",
  "benchmark-repro.md",
  "resource-counters.json",
];
const P405_ARTIFACTS = [
  "dirty-equivalence-report.json",
  "million-transition-report.md",
  "value-gate-results.json",
];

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

function sha256String(value) {
  return typeof value === "string" && SHA256_PATTERN.test(value) ? value : null;
}

function commitString(value) {
  return typeof value === "string" && COMMIT_PATTERN.test(value) ? value : null;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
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
    let digest = null;
    try {
      digest = sha256(readFileSync(file, "utf8"));
    } catch {
      digest = null;
    }
    return {
      label,
      path,
      sha256: digest,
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
    reproduction: readEvidence(
      join(controlRoot, "artifacts", "P4-04", "benchmark-repro.md"),
      "P4-04 benchmark reproduction",
      controlRoot,
    ),
    resources: readEvidence(
      join(controlRoot, "artifacts", "P4-04", "resource-counters.json"),
      "P4-04 resource counters",
      controlRoot,
    ),
    receipt: readEvidence(
      join(controlRoot, "artifacts", "P4-04", "result.json"),
      "P4-04 receipt",
      controlRoot,
    ),
    entry: readEvidence(
      join(controlRoot, "artifacts", "P4-04", "entry.json"),
      "P4-04 entry receipt",
      controlRoot,
    ),
  };
  const p405 = {
    equivalence: readEvidence(
      join(controlRoot, "artifacts", "P4-05", "dirty-equivalence-report.json"),
      "P4-05 dirty equivalence report",
      controlRoot,
    ),
    reproduction: readEvidence(
      join(controlRoot, "artifacts", "P4-05", "million-transition-report.md"),
      "P4-05 transition report",
      controlRoot,
    ),
    value: readEvidence(
      join(controlRoot, "artifacts", "P4-05", "value-gate-results.json"),
      "P4-05 value gate results",
      controlRoot,
    ),
    receipt: readEvidence(
      join(controlRoot, "artifacts", "P4-05", "result.json"),
      "P4-05 receipt",
      controlRoot,
    ),
    entry: readEvidence(
      join(controlRoot, "artifacts", "P4-05", "entry.json"),
      "P4-05 entry receipt",
      controlRoot,
    ),
  };
  const spec = readEvidence(
    resolve(dirname(import.meta.filename), "../../spec/sytui/manifest.json"),
    "SyTUI spec manifest",
    controlRoot,
  );
  let tickets = null;
  const ticketsEvidence = readEvidence(
    join(controlRoot, "tickets.json"),
    "SyTUI ticket register",
    controlRoot,
  );
  if (isRecord(ticketsEvidence.value) && Array.isArray(ticketsEvidence.value.tickets)) {
    tickets = ticketsEvidence.value.tickets;
  }
  const implementationCommit = (ticketId) => {
    const ticket = tickets?.find((candidate) => candidate?.ticket === ticketId);
    return commitString(ticket?.implementationCommit);
  };
  const accepted = (ticketId) => {
    const ticket = tickets?.find((candidate) => candidate?.ticket === ticketId);
    return ticket?.state === "accepted" && ticket?.gate === "passed";
  };
  return {
    p404: {
      ...p404,
      accepted: accepted("P4-04"),
      implementationCommit: implementationCommit("P4-04"),
    },
    p405: {
      ...p405,
      accepted: accepted("P4-05"),
      implementationCommit: implementationCommit("P4-05"),
    },
    spec,
    tickets: ticketsEvidence,
  };
}

function hasOnlyKeys(value, allowed) {
  return isRecord(value) && Object.keys(value).every((key) => allowed.has(key));
}

function validIdentifier(value) {
  return typeof value === "string" && /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(value);
}

function validateManifest(value) {
  if (
    !hasOnlyKeys(
      value,
      new Set([
        "schemaVersion",
        "ticket",
        "benchmarkRevision",
        "traces",
        "environments",
        "windowsDiagnostics",
        "manifestHash",
      ]),
    )
  )
    return null;
  if (
    value.schemaVersion !== 1 ||
    value.ticket !== "P4-04" ||
    value.benchmarkRevision !== P4_BENCHMARK_REVISION ||
    !sha256String(value.manifestHash) ||
    !Array.isArray(value.environments) ||
    value.environments.length === 0 ||
    !isRecord(value.traces) ||
    !hasOnlyKeys(value.traces, new Set(["enabled", "timingGate", "reason"])) ||
    value.traces.enabled !== false ||
    value.traces.timingGate !== false ||
    !nonEmptyString(value.traces.reason) ||
    !hasOnlyKeys(
      value.windowsDiagnostics,
      new Set([
        "platform",
        "availability",
        "correctness",
        "limitations",
        "nextCommand",
        "performance",
        "source",
      ]),
    ) ||
    value.windowsDiagnostics.platform !== "windows-x64" ||
    !["available", "conditional", "unavailable"].includes(value.windowsDiagnostics.availability) ||
    !["available", "unavailable"].includes(value.windowsDiagnostics.correctness) ||
    !["available", "unavailable"].includes(value.windowsDiagnostics.performance) ||
    !nonEmptyString(value.windowsDiagnostics.source) ||
    !Array.isArray(value.windowsDiagnostics.limitations) ||
    !nonEmptyString(value.windowsDiagnostics.nextCommand)
  )
    return null;
  const unsigned = { ...value };
  delete unsigned.manifestHash;
  if (sha256(canonicalJson(unsigned)) !== value.manifestHash) return null;
  const environments = [];
  const ids = new Set();
  for (const environment of value.environments) {
    if (
      !hasOnlyKeys(
        environment,
        new Set([
          "architecture",
          "artifactHash",
          "clock",
          "compiler",
          "cpu",
          "environmentId",
          "memoryBytes",
          "os",
          "powerPolicy",
          "runtime",
          "routeHash",
          "availability",
          "dedicatedHost",
          "timingGate",
          "allocator",
          "thermalPolicy",
          "route",
          "clockMetadata",
          "limitations",
          "nextCommand",
        ]),
      ) ||
      !validIdentifier(environment.environmentId) ||
      ids.has(environment.environmentId) ||
      !sha256String(environment.artifactHash) ||
      !sha256String(environment.routeHash) ||
      !nonEmptyString(environment.clock) ||
      !nonEmptyString(environment.compiler) ||
      !nonEmptyString(environment.cpu) ||
      !nonEmptyString(environment.os) ||
      !nonEmptyString(environment.powerPolicy) ||
      !nonEmptyString(environment.runtime) ||
      !nonEmptyString(environment.allocator) ||
      !nonEmptyString(environment.thermalPolicy) ||
      typeof environment.memoryBytes !== "number" ||
      !Number.isSafeInteger(environment.memoryBytes) ||
      environment.memoryBytes < 1 ||
      !["available", "conditional", "unavailable"].includes(environment.availability) ||
      typeof environment.dedicatedHost !== "boolean" ||
      typeof environment.timingGate !== "boolean" ||
      !isRecord(environment.route) ||
      !hasOnlyKeys(environment.route, new Set(["routeHash", "routeId", "topology"])) ||
      environment.route.routeHash !== environment.routeHash ||
      !sha256String(environment.route.routeHash) ||
      !validIdentifier(environment.route.routeId) ||
      !nonEmptyString(environment.route.topology) ||
      (environment.timingGate === true &&
        (environment.dedicatedHost !== true || environment.availability !== "available"))
    )
      return null;
    if (environment.clockMetadata !== undefined) {
      if (
        !isRecord(environment.clockMetadata) ||
        !hasOnlyKeys(
          environment.clockMetadata,
          new Set(["source", "unit", "wallClock", "resolutionMicros", "traces"]),
        )
      )
        return null;
    }
    if (environment.limitations !== undefined && !Array.isArray(environment.limitations)) {
      return null;
    }
    if (
      environment.nextCommand !== undefined &&
      environment.nextCommand !== null &&
      !nonEmptyString(environment.nextCommand)
    )
      return null;
    ids.add(environment.environmentId);
    environments.push(environment);
  }
  return {
    environments,
    manifestHash: value.manifestHash,
    benchmarkRevision: value.benchmarkRevision,
  };
}

function validateReceipt(value, ticket, artifactDigests, expectedArtifacts) {
  const allowedArtifacts = new Set([
    ...expectedArtifacts,
    "entry.json",
    "commands.txt",
    "handoff.md",
    "diff.patch",
    "diff.txt",
  ]);
  if (
    !hasOnlyKeys(value, new Set(["artifactDigests", "focused", "status", "ticket"])) ||
    value.ticket !== ticket ||
    value.status !== "passed" ||
    !isRecord(value.artifactDigests) ||
    !Object.keys(value.artifactDigests).every((name) => allowedArtifacts.has(name))
  )
    return false;
  for (const digest of Object.values(value.artifactDigests)) {
    if (!sha256String(digest)) return false;
  }
  return expectedArtifacts.every(
    (name) =>
      sha256String(value.artifactDigests[name]) &&
      value.artifactDigests[name] === artifactDigests[name],
  );
}

function validateEntry(value, ticket, expectedArtifacts) {
  return (
    hasOnlyKeys(
      value,
      new Set(["authority", "baseCommit", "branch", "packetArtifacts", "ticket", "worktree"]),
    ) &&
    value.ticket === ticket &&
    commitString(value.baseCommit) !== null &&
    Array.isArray(value.packetArtifacts) &&
    expectedArtifacts.every((name) => value.packetArtifacts.includes(name))
  );
}

function validateP404Results(value, manifest) {
  if (
    !hasOnlyKeys(
      value,
      new Set([
        "benchmarkRevision",
        "correctnessHash",
        "dedicatedHost",
        "environmentId",
        "limitations",
        "manifestHash",
        "records",
        "reruns",
        "rollback",
        "schemaVersion",
        "status",
        "ticket",
        "timingGate",
        "tracesEnabled",
      ]),
    ) ||
    value.schemaVersion !== 1 ||
    value.ticket !== "P4-04" ||
    value.benchmarkRevision !== manifest.benchmarkRevision ||
    value.manifestHash !== manifest.manifestHash ||
    !validIdentifier(value.environmentId) ||
    !Array.isArray(value.records) ||
    (value.reruns !== undefined && !Array.isArray(value.reruns)) ||
    !["available", "conditional", "blocked"].includes(value.status) ||
    typeof value.dedicatedHost !== "boolean" ||
    typeof value.timingGate !== "boolean" ||
    (value.timingGate === true && value.dedicatedHost !== true) ||
    value.tracesEnabled !== false
  )
    return false;
  const environment = manifest.environments.find(
    (candidate) => candidate.environmentId === value.environmentId,
  );
  if (environment === undefined) return false;
  if (
    value.dedicatedHost !== environment.dedicatedHost ||
    value.timingGate !== environment.timingGate
  )
    return false;
  for (const record of value.records) {
    if (
      !isRecord(record) ||
      !hasOnlyKeys(
        record,
        new Set([
          "workloadId",
          "variant",
          "result",
          "phases",
          "counters",
          "samplesMicros",
          "timing",
          "limitation",
        ]),
      ) ||
      !validIdentifier(record.workloadId) ||
      !isRecord(record.result) ||
      !hasOnlyKeys(
        record.result,
        new Set([
          "allocations",
          "artifactHash",
          "benchmarkRevision",
          "bytes",
          "changedCells",
          "correctnessHash",
          "cpuMicros",
          "environmentId",
          "maxMicros",
          "p50Micros",
          "p95Micros",
          "p99Micros",
          "queuePeak",
          "rssBytes",
          "samples",
          "status",
          "variant",
          "workloadId",
          "writeCalls",
        ]),
      ) ||
      record.result.workloadId !== record.workloadId ||
      record.result.environmentId !== value.environmentId ||
      record.result.benchmarkRevision !== manifest.benchmarkRevision ||
      !sha256String(record.result.artifactHash) ||
      !sha256String(record.result.correctnessHash) ||
      !["available", "failed", "unavailable"].includes(record.result.status)
    )
      return false;
  }
  return true;
}

function validateP405Equivalence(value) {
  return (
    hasOnlyKeys(
      value,
      new Set([
        "benchmarkRevision",
        "corpus",
        "generated",
        "implementation",
        "implementationBound",
        "implementationCommit",
        "implementationStatus",
        "candidatePaths",
        "unavailablePaths",
        "schemaVersion",
        "seed",
        "status",
        "ticket",
        "transitionCount",
        "artifactHash",
      ]),
    ) &&
    value.schemaVersion === 1 &&
    value.ticket === "P4-05" &&
    value.benchmarkRevision === P4_BENCHMARK_REVISION &&
    value.status === "passed" &&
    value.implementationBound === true &&
    commitString(value.implementationCommit) !== null &&
    isRecord(value.implementation) &&
    hasOnlyKeys(
      value.implementation,
      new Set([
        "implementationId",
        "implementationHash",
        "artifactHash",
        "sourcePaths",
        "candidatePaths",
      ]),
    ) &&
    nonEmptyString(value.implementation.implementationId) !== null &&
    sha256String(value.implementation.implementationHash) &&
    sha256String(value.implementation.artifactHash) &&
    sha256String(value.artifactHash) &&
    value.artifactHash === value.implementation.artifactHash &&
    Array.isArray(value.implementation.sourcePaths) &&
    value.implementation.sourcePaths.length > 0 &&
    value.implementation.sourcePaths.every(
      (path) =>
        typeof path === "string" &&
        path.length > 0 &&
        !path.startsWith("/") &&
        !path.split("/").includes(".."),
    ) &&
    Array.isArray(value.implementation.candidatePaths) &&
    value.implementation.candidatePaths.length > 0 &&
    new Set(value.implementation.candidatePaths).size ===
      value.implementation.candidatePaths.length &&
    value.implementation.candidatePaths.every((path) =>
      ["layout", "cache", "composition", "scroll", "patch"].includes(path),
    ) &&
    isRecord(value.corpus) &&
    isRecord(value.generated) &&
    value.corpus.mismatches === 0 &&
    value.generated.mismatches === 0 &&
    Number.isSafeInteger(value.transitionCount) &&
    value.transitionCount > 0
  );
}

function validateP405Value(value, equivalence, context) {
  if (
    !hasOnlyKeys(
      value,
      new Set([
        "admitDirtyWork",
        "availability",
        "benchmarkRevision",
        "common",
        "cpuWinPercent",
        "diagnostics",
        "equivalenceHash",
        "artifactHash",
        "implementationBound",
        "implementationCommit",
        "maxMemoryRegressionPercent",
        "maxP95RegressionPercent",
        "runtime",
        "schemaVersion",
        "sparse",
        "sparseWinPercent",
        "status",
        "thresholds",
        "corpusSize",
        "ticket",
      ]),
    ) ||
    value.schemaVersion !== 1 ||
    value.ticket !== "P4-05" ||
    value.benchmarkRevision !== P4_BENCHMARK_REVISION ||
    value.status !== "passed" ||
    value.availability !== "available" ||
    value.admitDirtyWork !== true ||
    value.implementationBound !== true ||
    value.implementationCommit !== equivalence.implementationCommit ||
    !Array.isArray(value.common) ||
    !Array.isArray(value.sparse) ||
    !Array.isArray(value.diagnostics) ||
    !isRecord(value.thresholds) ||
    !hasOnlyKeys(value.thresholds, new Set(["maxRegressionPercent", "sparseWinPercent"])) ||
    !sha256String(value.equivalenceHash) ||
    !sha256String(value.artifactHash) ||
    value.artifactHash !== equivalence.implementation.artifactHash ||
    !isRecord(value.runtime) ||
    !hasOnlyKeys(
      value.runtime,
      new Set([
        "availability",
        "dedicatedHost",
        "disableCommand",
        "enabled",
        "reason",
        "rebuildCommand",
        "timingGate",
      ]),
    ) ||
    value.runtime.availability !== "available" ||
    value.runtime.dedicatedHost !== true ||
    value.runtime.timingGate !== true ||
    value.runtime.enabled !== true
  )
    return false;
  if (
    context?.equivalenceDigest !== undefined &&
    value.equivalenceHash !== context.equivalenceDigest
  )
    return false;
  return true;
}

function evidenceValue(candidate) {
  if (isRecord(candidate) && Object.hasOwn(candidate, "value")) return candidate.value;
  return candidate;
}

function evidenceDigest(candidate) {
  return isRecord(candidate) && sha256String(candidate.sha256) ? candidate.sha256 : null;
}

function receiptArtifacts(evidence, names) {
  return Object.fromEntries(
    names.map((name) => {
      const source = Object.values(evidence ?? {}).find(
        (candidate) => isRecord(candidate) && candidate.path?.endsWith(`/${name}`),
      );
      return [name, source?.sha256 ?? null];
    }),
  );
}

function validateLoadedPrerequisites(options) {
  const p404Evidence = options.p404Evidence;
  const p405Evidence = options.p405Evidence;
  const p404Manifest = evidenceValue(options.p404Manifest ?? p404Evidence?.manifest);
  const p404Results = evidenceValue(options.p404 ?? p404Evidence?.results);
  const p405Equivalence = evidenceValue(options.p405Equivalence ?? p405Evidence?.equivalence);
  const p405Value = evidenceValue(options.p405 ?? p405Evidence?.value);
  const manifest = validateManifest(p404Manifest);
  const p404ResultsValid = manifest !== null && validateP404Results(p404Results, manifest);
  const p405EquivalenceValid = validateP405Equivalence(p405Equivalence);
  const p405ValueValid =
    p405EquivalenceValid &&
    validateP405Value(p405Value, p405Equivalence, {
      equivalenceDigest: evidenceDigest(p405Evidence?.equivalence),
    });
  const p404Receipt = evidenceValue(options.p404Receipt ?? p404Evidence?.receipt);
  const p405Receipt = evidenceValue(options.p405Receipt ?? p405Evidence?.receipt);
  const p404ReceiptValid =
    p404Receipt === null || p404Receipt === undefined
      ? false
      : validateReceipt(
          p404Receipt,
          "P4-04",
          receiptArtifacts(p404Evidence, P404_ARTIFACTS),
          P404_ARTIFACTS,
        );
  const p405ReceiptValid =
    p405Receipt === null || p405Receipt === undefined
      ? false
      : validateReceipt(
          p405Receipt,
          "P4-05",
          receiptArtifacts(p405Evidence, P405_ARTIFACTS),
          P405_ARTIFACTS,
        );
  const p404Entry = evidenceValue(options.p404Entry ?? p404Evidence?.entry);
  const p405Entry = evidenceValue(options.p405Entry ?? p405Evidence?.entry);
  const p404EntryValid =
    p404Entry === null || p404Entry === undefined
      ? false
      : validateEntry(p404Entry, "P4-04", P404_ARTIFACTS);
  const p405EntryValid =
    p405Entry === null || p405Entry === undefined
      ? false
      : validateEntry(p405Entry, "P4-05", P405_ARTIFACTS);
  const spec = evidenceValue(options.spec ?? options.specEvidence);
  const specRevision = nonEmptyString(spec?.revision);
  const specDigest = sha256String(spec?.manifestDigest);
  const p404Commit = commitString(options.p404ImplementationCommit);
  const p405Commit = commitString(options.p405ImplementationCommit);
  const ticketAcceptance = options.ticketAcceptance ?? { p404: false, p405: false };
  const receiptAndSourceValid =
    p404ReceiptValid &&
    p405ReceiptValid &&
    p404EntryValid &&
    p405EntryValid &&
    ticketAcceptance.p404 === true &&
    ticketAcceptance.p405 === true;
  const p405ImplementationValid =
    p405EquivalenceValid &&
    p405Commit !== null &&
    p405Equivalence.implementationCommit === p405Commit;
  return {
    p404: p404Results,
    p404Commit,
    p404Manifest,
    p404ResultsValid,
    p404ReceiptValid,
    p404EntryValid,
    p404Accepted: ticketAcceptance.p404 === true,
    p404ArtifactDigests: receiptArtifacts(p404Evidence, P404_ARTIFACTS),
    p405: p405Value,
    p405Commit,
    p405Equivalence,
    p405EquivalenceValid,
    p405ImplementationValid,
    p405ValueValid,
    p405ReceiptValid,
    p405EntryValid,
    p405Accepted: ticketAcceptance.p405 === true,
    p405ArtifactDigests: receiptArtifacts(p405Evidence, P405_ARTIFACTS),
    receiptAndSourceValid,
    specRevision,
    specDigest,
    specValid: specRevision === SPEC_REVISION && specDigest !== null,
    manifest,
  };
}

function runProvenance(run, violatingMeasurement, environment, context) {
  const supplied = isRecord(run.provenance) ? run.provenance : run;
  const spec = isRecord(supplied.spec) ? supplied.spec : null;
  const workloadId = nonEmptyString(supplied.workloadId);
  const provenance = {
    artifactHash: sha256String(supplied.artifactHash),
    benchmarkRevision: nonEmptyString(supplied.benchmarkRevision),
    commit: commitString(supplied.commit ?? supplied.implementationCommit ?? supplied.sourceCommit),
    routeHash: sha256String(supplied.routeHash),
    specHash: sha256String(supplied.specHash ?? supplied.contractHash),
    specRevision: nonEmptyString(supplied.specRevision) ?? nonEmptyString(spec?.revision),
    workloadId,
  };
  const expectedSpecRevision = context.specRevision ?? SPEC_REVISION;
  const expectedSpecHash = context.specDigest;
  const expectedCommit = context.p404Commit;
  const valid =
    provenance.commit !== null &&
    provenance.specRevision === expectedSpecRevision &&
    (expectedSpecHash === null || provenance.specHash === expectedSpecHash) &&
    provenance.benchmarkRevision === P4_BENCHMARK_REVISION &&
    provenance.workloadId === violatingMeasurement?.workloadId &&
    provenance.artifactHash === environment.artifactHash &&
    provenance.routeHash === environment.routeHash &&
    (expectedCommit === null || provenance.commit === expectedCommit);
  return { ...provenance, valid };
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

function summarizeRun(run, index, context) {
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
  const environment = context.manifest?.environments.find(
    (candidate) => candidate.environmentId === environmentId,
  );
  const provenance =
    environment === undefined
      ? {
          valid: false,
          artifactHash: null,
          benchmarkRevision: null,
          commit: null,
          routeHash: null,
          specHash: null,
          specRevision: null,
          workloadId: null,
        }
      : runProvenance(value, violatingMeasurement, environment, context);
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
    provenance,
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

function p405Ready(value, context) {
  if (
    !isRecord(value) ||
    !context.p405EquivalenceValid ||
    !context.p405ImplementationValid ||
    !context.p405ValueValid
  )
    return false;
  if (
    value.status !== "passed" ||
    value.availability !== "available" ||
    value.admitDirtyWork !== true ||
    value.implementationBound !== true ||
    value.runtime?.availability !== "available" ||
    value.runtime?.dedicatedHost !== true ||
    value.runtime?.timingGate !== true ||
    value.runtime?.enabled !== true
  )
    return false;
  return true;
}

export function evaluateNativeTrigger(options) {
  const context = validateLoadedPrerequisites(options);
  const p404 = context.p404;
  const p405 = context.p405;
  const rawRuns = candidateRuns(p404);
  const runs = rawRuns.map((run, index) => summarizeRun(run, index, context));
  const runIds = runs.map((run) => run.runId);
  const uniqueRunIds = new Set(runIds);
  const dedicatedRuns = runs.filter(
    (run) =>
      run.dedicatedHost &&
      run.timingGate &&
      run.availability === "available" &&
      run.status === "available" &&
      run.runIdentityPresent &&
      run.pinnedEnvironment &&
      run.provenance.valid,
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
    p404Manifest: context.manifest !== null && context.p404ResultsValid,
    p404Receipt: context.p404ReceiptValid && context.p404EntryValid && context.p404Accepted,
    p404Reruns: dedicatedRuns.length > 0 && uniqueRunIds.size === runIds.length,
    p405Optimization: p405Ready(p405, context),
    p405Receipt: context.p405ReceiptValid && context.p405EntryValid && context.p405Accepted,
    spec: context.specValid,
    receiptChecks: {
      p404Entry: context.p404EntryValid,
      p404Receipt: context.p404ReceiptValid,
      p405Entry: context.p405EntryValid,
      p405Receipt: context.p405ReceiptValid,
    },
    receiptDigests: {
      p404: context.p404ArtifactDigests,
      p405: context.p405ArtifactDigests,
    },
  };
  const reasons = [];
  if (rawRuns.length === 0) {
    reasons.push("P4-04 does not record dedicated-host reruns with timing-gated evidence");
  }
  if (rawRuns.length > 0 && dedicatedRuns.length === 0) {
    reasons.push(
      "P4-04 reruns lack explicit identity, immutable provenance, a valid manifest binding, or a dedicated timing gate",
    );
  }
  if (uniqueRunIds.size !== runIds.length) {
    reasons.push("P4-04 reruns must have unique immutable run IDs");
  }
  if (!prerequisites.p404Manifest) {
    reasons.push("P4-04 manifest/results fail the closed schema or manifest hash check");
  }
  if (!prerequisites.p404Receipt) {
    reasons.push("P4-04 accepted receipt or artifact digests are unavailable or stale");
  }
  if (!prerequisites.p405Receipt) {
    reasons.push("P4-05 accepted receipt or artifact digests are unavailable or stale");
  }
  if (!prerequisites.spec) {
    reasons.push("SyTUI spec provenance is unavailable or stale");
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
    prerequisites.p404Manifest &&
    prerequisites.p404Receipt &&
    prerequisites.p404Reruns &&
    prerequisites.p405Receipt &&
    prerequisites.spec &&
    prerequisites.p405Optimization &&
    qualifyingEnvironmentGroups.length > 0;
  return {
    evidenceStatus: triggered ? "available" : "unavailable",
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
- P4-04 accepted receipt: ${sourceStatus(sources.p404.receipt)} (\`${sources.p404.receipt.path}\`)
- P4-05 value gate results: ${sourceStatus(sources.p405.value)} (\`${sources.p405.value.path}\`)
- P4-05 equivalence report: ${sourceStatus(sources.p405.equivalence)} (\`${sources.p405.equivalence.path}\`)
- P4-05 accepted receipt: ${sourceStatus(sources.p405.receipt)} (\`${sources.p405.receipt.path}\`)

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
      p404Receipt: sourceEvidence(sources.p404.receipt),
      p405Equivalence: sourceEvidence(sources.p405.equivalence),
      p405Value: sourceEvidence(sources.p405.value),
      p405Receipt: sourceEvidence(sources.p405.receipt),
    },
    acceptedReceiptDigests: {
      p404: decision.prerequisites.receiptDigests?.p404 ?? {},
      p405: decision.prerequisites.receiptDigests?.p405 ?? {},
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
  const decision = evaluateNativeTrigger({
    p404Evidence: prerequisites.p404,
    p405Evidence: prerequisites.p405,
    p404ImplementationCommit: prerequisites.p404.implementationCommit,
    p405ImplementationCommit: prerequisites.p405.implementationCommit,
    ticketAcceptance: {
      p404: prerequisites.p404.accepted,
      p405: prerequisites.p405.accepted,
    },
    specEvidence: prerequisites.spec,
  });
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
