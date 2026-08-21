import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { afterEach, test } from "node:test";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  renameSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";

import {
  buildArtifacts,
  loadRouteLab,
  validateRouteLab,
} from "../../benchmarks/sytui/route-lab.mjs";
import {
  conformanceVectorOutputHash,
  createNativeGateTestConformanceCorpus,
  evaluateNativeTrigger,
  evaluateNativeTriggerForTest,
  loadProductionEvaluationInput,
  loadControlledComparisonPacket,
  markdownNativeGates,
  nativeGateExitCode,
} from "../../benchmarks/sytui/native-gate.mjs";
import {
  createBootstrapReceipt,
  defaultCommand,
  focusedCommand,
  TicketRunnerError,
  runAction,
  validateBootstrapReceipt,
} from "./ticket-runner.mjs";

const roots = [];
const hash = (text) => createHash("sha256").update(text).digest("hex");
const baseCommit = "a".repeat(40);
const nativeCommit = "b".repeat(40);
const nativeP405Commit = "d".repeat(40);
const nativeArtifactHash = "d".repeat(64);
const nativeRouteHash = "e".repeat(64);
const nativeAuthority = {
  agentsSha256: "1".repeat(64),
  planSha256: "2".repeat(64),
  techSha256: "3".repeat(64),
};
const nativeSpecCommit = "a".repeat(40);
const nativeSpecArtifact = "spec/sytui/manifest.json";
const canonicalSpec = JSON.parse(
  readFileSync(new URL("../../spec/sytui/manifest.json", import.meta.url), "utf8"),
);
const trustedSourceCommit = "c".repeat(40);
const comparisonTestPrivateKey = createPrivateKey({
  key: Buffer.from(
    "302e020100300506032b6570042204209d61b19deffd5a60ba844af492ec2cc4" +
      "4449c5697b326919703bac031cae7f60",
    "hex",
  ),
  format: "der",
  type: "pkcs8",
});
const comparisonTestPublicKey = createPublicKey({
  key: Buffer.from(
    "302a300506032b6570032100d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
    "hex",
  ),
  format: "der",
  type: "spki",
}).export({ format: "pem", type: "spki" });
const comparisonTestKeyId = "sytui-comparison-test-01";
const revokedComparisonKeyId = "sytui-control-plane-root-00";
const nativeArtifactTargets = {
  "typescript-reference": ["linux-x64-node", "darwin-arm64-node", "win32-x64-node"],
  "rust-node-api": ["linux-x64-node", "darwin-arm64-node", "win32-x64-node"],
  "rust-wasm": ["linux-x64-wasm", "darwin-arm64-wasm", "win32-x64-wasm"],
};

function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value)
    .toSorted()
    .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
    .join(",")}}`;
}

function nativeEvidence(path, value, digest) {
  return { label: path, path, sha256: digest, status: "available", value };
}

function nativeJson(value) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
}

function nativePercentile(samples, ratio) {
  const ordered = samples.toSorted((left, right) => left - right);
  return ordered[Math.min(ordered.length - 1, Math.ceil(ordered.length * ratio) - 1)];
}

const nativeVariants = [
  ["W00", "empty-shell"],
  ["W01", "navbar-sidebar-panel-modal-focus-pointer"],
  ["W02", "5k-retained-tree-mutation-sweep"],
  ["W03", "100k-fixed-and-variable-virtualized-rows"],
  ["W04", "ascii-cjk-combining-emoji-zwj-indic-controls"],
  ["W05", "resize-storm-20-to-240-columns-200-events-per-second"],
  ["W06", "one-byte-and-high-rate-streaming-markdown"],
  ["W07", "overlays-transparency-clipping-scrolling-wide-spans-focus-trap"],
  ["W08", "no-op-one-cell-one-row-sparse-full-across-routes"],
  ["W09", "native-tsx-and-adapter-node-sizes"],
  ["W10", "short-write-failure-offsets-resize-reconnect"],
  ["W11", "idle-and-endurance-no-animation-bounded-logs"],
];
const nativeCases = {
  W00: [{ caseId: "cold-empty-shell", cardinality: 1 }],
  W01: [
    { caseId: "cold-100", cardinality: 100 },
    { caseId: "warm-1000", cardinality: 1_000 },
  ],
  W02: [
    { caseId: "mutation-0-percent", cardinality: 0 },
    { caseId: "mutation-1-percent", cardinality: 1 },
    { caseId: "mutation-10-percent", cardinality: 10 },
    { caseId: "mutation-100-percent", cardinality: 100 },
  ],
  W03: [
    { caseId: "fixed-height", cardinality: 100_000 },
    { caseId: "variable-height", cardinality: 100_000 },
  ],
  W04: [
    { caseId: "ascii", cardinality: 1 },
    { caseId: "cjk", cardinality: 1 },
    { caseId: "combining", cardinality: 1 },
    { caseId: "indic", cardinality: 1 },
    { caseId: "emoji-zwj", cardinality: 1 },
    { caseId: "mixed-bidi", cardinality: 1 },
    { caseId: "ambiguous-width", cardinality: 1 },
  ],
  W05: [
    { caseId: "20-columns", cardinality: 20 },
    { caseId: "240-columns", cardinality: 240 },
    { caseId: "200-events-per-second", cardinality: 200 },
  ],
  W06: [
    { caseId: "one-byte", cardinality: 1 },
    { caseId: "high-rate-markdown", cardinality: 1_000_000 },
  ],
  W07: [
    { caseId: "overlays", cardinality: 1 },
    { caseId: "transparency", cardinality: 1 },
    { caseId: "clipping", cardinality: 1 },
    { caseId: "scrolling", cardinality: 1 },
    { caseId: "wide-spans", cardinality: 1 },
    { caseId: "focus-traps", cardinality: 1 },
  ],
  W08: [
    { caseId: "no-op", cardinality: 0 },
    { caseId: "one-cell", cardinality: 1 },
    { caseId: "one-row", cardinality: 1 },
    { caseId: "sparse", cardinality: 1 },
    { caseId: "full", cardinality: 1 },
  ],
  W09: [
    { caseId: "tsx-100", cardinality: 100 },
    { caseId: "tsx-1000", cardinality: 1_000 },
    { caseId: "tsx-10000", cardinality: 10_000 },
    { caseId: "adapter-100", cardinality: 100 },
    { caseId: "adapter-1000", cardinality: 1_000 },
    { caseId: "adapter-10000", cardinality: 10_000 },
  ],
  W10: [
    { caseId: "short-write", cardinality: 1 },
    { caseId: "failure-at-every-offset", cardinality: 1 },
    { caseId: "resize-during-write", cardinality: 1 },
    { caseId: "reconnect", cardinality: 1 },
  ],
  W11: [
    { caseId: "idle", cardinality: 1 },
    { caseId: "endurance", cardinality: 1 },
  ],
};

function nativeContext() {
  const environment = {
    architecture: "x64",
    artifactHash: nativeArtifactHash,
    clock: "monotonic",
    compiler: "typescript",
    cpu: "dedicated",
    environmentId: "linux-x64-dedicated",
    memoryBytes: 1,
    os: "linux",
    powerPolicy: "fixed",
    runtime: "node",
    routeHash: nativeRouteHash,
    availability: "available",
    dedicatedHost: true,
    timingGate: true,
    allocator: "default",
    thermalPolicy: "fixed",
    route: { routeHash: nativeRouteHash, routeId: "direct", topology: "memory" },
    clockMetadata: {
      source: "monotonic",
      unit: "microseconds",
      wallClock: "excluded",
      resolutionMicros: null,
      traces: "enabled",
    },
    limitations: [],
    nextCommand: null,
  };
  const unsignedManifest = {
    schemaVersion: 1,
    ticket: "P4-04",
    benchmarkRevision: "0.1",
    traces: { enabled: false, timingGate: false, reason: "dedicated" },
    environments: [environment],
    windowsDiagnostics: {
      platform: "windows-x64",
      availability: "unavailable",
      correctness: "unavailable",
      performance: "unavailable",
      source: "fixture",
      limitations: ["fixture"],
      nextCommand: "fixture",
    },
  };
  const manifest = { ...unsignedManifest, manifestHash: hash(canonical(unsignedManifest)) };
  const spec = structuredClone(canonicalSpec);
  const p404ArtifactBytes = {
    "environment-manifest.json": nativeJson(manifest),
    "benchmark-repro.md": Buffer.from("repro\n"),
    "resource-counters.json": Buffer.from("resources\n"),
  };
  const p405ArtifactBytes = {
    "million-transition-report.md": Buffer.from("million transitions\n"),
  };
  const p404ArtifactDigests = Object.fromEntries(
    Object.entries(p404ArtifactBytes).map(([name, bytes]) => [name, hash(bytes)]),
  );
  const p405ArtifactDigests = Object.fromEntries(
    Object.entries(p405ArtifactBytes).map(([name, bytes]) => [name, hash(bytes)]),
  );
  const p404Receipt = {
    artifactDigests: p404ArtifactDigests,
    focused: {},
    status: "passed",
    ticket: "P4-04",
  };
  const p405Receipt = {
    artifactDigests: p405ArtifactDigests,
    focused: {},
    status: "passed",
    ticket: "P4-05",
  };
  const p404Entry = {
    authority: nativeAuthority,
    baseCommit,
    branch: "fixture",
    packetArtifacts: Object.keys(p404ArtifactDigests),
    ticket: "P4-04",
    worktree: "fixture",
  };
  const p405Entry = {
    authority: nativeAuthority,
    baseCommit,
    branch: "fixture",
    packetArtifacts: Object.keys(p405ArtifactDigests),
    ticket: "P4-05",
    worktree: "fixture",
  };
  const p404 = {
    benchmarkRevision: "0.1",
    correctnessHash: "8".repeat(64),
    dedicatedHost: true,
    environmentId: environment.environmentId,
    limitations: [],
    manifestHash: manifest.manifestHash,
    records: [],
    reruns: [],
    rollback: { status: "not-needed", baselineHash: null },
    schemaVersion: 1,
    status: "available",
    ticket: "P4-04",
    timingGate: true,
    tracesEnabled: false,
  };
  p404.records = nativeVariants.map(([workloadId, variant], index) => {
    const samplesMicros = Array.from({ length: 30 }, (_, sample) => 1_000 + index + sample);
    const result = {
      allocations: index + 1,
      artifactHash: hash(`artifact:${workloadId}`),
      benchmarkRevision: "0.1",
      bytes: 100 + index,
      changedCells: index + 2,
      correctnessHash: null,
      cpuMicros: 10_000 + index,
      environmentId: environment.environmentId,
      maxMicros: Math.max(...samplesMicros),
      p50Micros: nativePercentile(samplesMicros, 0.5),
      p95Micros: nativePercentile(samplesMicros, 0.95),
      p99Micros: nativePercentile(samplesMicros, 0.99),
      queuePeak: index + 3,
      rssBytes: 20_000 + index,
      samples: samplesMicros.length,
      status: "available",
      variant,
      workloadId,
      writeCalls: index + 4,
    };
    const caseResults = nativeCases[workloadId].map((caseEntry) => {
      const caseSamples = [...samplesMicros];
      return {
        caseId: caseEntry.caseId,
        cardinality: caseEntry.cardinality,
        correctnessHash: hash(`correctness:${workloadId}:${caseEntry.caseId}`),
        samplesMicros: caseSamples,
        p50Micros: nativePercentile(caseSamples, 0.5),
        p95Micros: nativePercentile(caseSamples, 0.95),
        p99Micros: nativePercentile(caseSamples, 0.99),
        maxMicros: Math.max(...caseSamples),
        phases: {
          adapter: 0,
          admission: 0,
          composition: 0,
          interaction: 0,
          layout: 0,
          unicode: 0,
        },
        counters: {
          allocations: result.allocations,
          bytes: result.bytes,
          cellsScanned: index + 5,
          changedCells: result.changedCells,
          nodesVisited: index + 6,
          queuePeak: result.queuePeak,
          writeCalls: result.writeCalls,
        },
        cpuMicros: result.cpuMicros,
        rssBytes: result.rssBytes,
        eventLoopUtilizationMicros: 0,
        coalescedWork: 0,
        status: "available",
        timing: { claimed: true, source: "dedicated-monotonic-clock", status: "enabled" },
      };
    });
    result.correctnessHash = hash(
      canonical(
        caseResults.map((caseResult) => ({
          caseId: caseResult.caseId,
          cardinality: caseResult.cardinality,
          correctnessHash: caseResult.correctnessHash,
        })),
      ),
    );
    return {
      counters: {
        allocations: result.allocations,
        bytes: result.bytes,
        cellsScanned: index + 5,
        changedCells: result.changedCells,
        nodesVisited: index + 6,
        queuePeak: result.queuePeak,
        writeCalls: result.writeCalls,
      },
      cases: nativeCases[workloadId],
      caseResults,
      phases: {
        adapter: 0,
        admission: 0,
        composition: 0,
        interaction: 0,
        layout: 0,
        unicode: 0,
      },
      result,
      samplesMicros,
      timing: { claimed: true, source: "dedicated-monotonic-clock", status: "enabled" },
      variant,
      workloadId,
    };
  });
  p404.correctnessHash = hash(
    canonical(
      p404.records.map((record) => ({
        correctnessHash: record.result.correctnessHash,
        workloadId: record.workloadId,
      })),
    ),
  );
  const p404Resources = {
    benchmarkRevision: "0.1",
    environmentId: environment.environmentId,
    manifestHash: manifest.manifestHash,
    records: p404.records.map((record) => ({
      allocations: record.result.allocations,
      bytes: record.result.bytes,
      cellsScanned: record.counters.cellsScanned,
      changedCells: record.result.changedCells,
      coalescedWork: 0,
      cpuMicros: record.result.cpuMicros,
      cases: record.cases,
      caseResources: record.caseResults.map((caseResult) => ({
        allocations: caseResult.counters.allocations,
        bytes: caseResult.counters.bytes,
        cellsScanned: caseResult.counters.cellsScanned,
        caseId: caseResult.caseId,
        cardinality: caseResult.cardinality,
        changedCells: caseResult.counters.changedCells,
        nodesVisited: caseResult.counters.nodesVisited,
        coalescedWork: caseResult.coalescedWork,
        cpuMicros: caseResult.cpuMicros,
        eventLoopUtilizationMicros: caseResult.eventLoopUtilizationMicros,
        phaseMicros: caseResult.phases,
        queuePeak: caseResult.counters.queuePeak,
        rssBytes: caseResult.rssBytes,
        writeCalls: caseResult.counters.writeCalls,
      })),
      eventLoopUtilizationMicros: 0,
      nodesVisited: record.counters.nodesVisited,
      phaseMicros: record.phases,
      queuePeak: record.result.queuePeak,
      rssBytes: record.result.rssBytes,
      workloadId: record.workloadId,
      writeCalls: record.result.writeCalls,
    })),
    schemaVersion: 1,
    ticket: "P4-04",
    timingGate: true,
    tracesEnabled: false,
  };
  p404ArtifactBytes["resource-counters.json"] = nativeJson(p404Resources);
  p404ArtifactDigests["resource-counters.json"] = hash(p404ArtifactBytes["resource-counters.json"]);
  p404ArtifactBytes["W00-W11-results.json"] = nativeJson(p404);
  p404ArtifactDigests["W00-W11-results.json"] = hash(p404ArtifactBytes["W00-W11-results.json"]);
  p404Receipt.artifactDigests = { ...p404ArtifactDigests };
  const p405Equivalence = {
    artifactHash: nativeArtifactHash,
    benchmarkRevision: "0.1",
    corpus: {
      cleanHash: "a118a1f605d00d6f85136290c3ea7445b61378c5594abb450be4943895b4a155",
      dirtyHash: "a118a1f605d00d6f85136290c3ea7445b61378c5594abb450be4943895b4a155",
      mismatches: 0,
      transitions: 16,
    },
    generated: {
      cleanHash: "83de47fb901a6aae39e6154c278f076d969b61224bad7f2ec99f1de3dac27f1d",
      dirtyHash: "83de47fb901a6aae39e6154c278f076d969b61224bad7f2ec99f1de3dac27f1d",
      mismatches: 0,
      transitions: 1_000_000,
    },
    implementation: {
      implementationId: "fixture",
      implementationHash: "f".repeat(64),
      artifactHash: nativeArtifactHash,
      semanticHash: canonicalSpec.semanticHash,
      semanticInputsHash: hash("fixture-semantic-inputs"),
      profileId: "p4-05-fixture-profile",
      routeHash: nativeRouteHash,
      sourcePaths: ["packages/sytui-testing/src/dirty-equivalence.ts"],
      candidatePaths: ["layout"],
    },
    implementationCommit: nativeP405Commit,
    implementationBound: true,
    implementationStatus: "bound",
    semanticHash: canonicalSpec.semanticHash,
    semanticInputsHash: hash("fixture-semantic-inputs"),
    profileId: "p4-05-fixture-profile",
    routeHash: nativeRouteHash,
    candidatePaths: ["fixture"],
    unavailablePaths: [],
    schemaVersion: 1,
    seed: 1,
    status: "passed",
    ticket: "P4-05",
    transitionCount: 1_000_000,
  };
  const p405 = {
    admitDirtyWork: true,
    artifactHash: nativeArtifactHash,
    availability: "available",
    benchmarkRevision: "0.1",
    common: [
      {
        admitted: true,
        cpuWinPercent: 0,
        memoryRegressionPercent: 0,
        p95RegressionPercent: 0,
        p95WinPercent: 0,
        workloadId: "W01",
      },
    ],
    cpuWinPercent: 30,
    diagnostics: [],
    equivalenceHash: p405ArtifactDigests["dirty-equivalence-report.json"],
    implementationBound: true,
    implementationCommit: nativeP405Commit,
    implementationHash: "f".repeat(64),
    maxMemoryRegressionPercent: 0,
    maxP95RegressionPercent: 0,
    runtime: {
      availability: "available",
      dedicatedHost: true,
      disableCommand: "disable",
      enabled: true,
      reason: "fixture",
      rebuildCommand: "rebuild",
      timingGate: true,
    },
    semanticHash: canonicalSpec.semanticHash,
    semanticInputsHash: hash("fixture-semantic-inputs"),
    profileId: "p4-05-fixture-profile",
    routeHash: nativeRouteHash,
    schemaVersion: 1,
    sparse: [
      {
        admitted: true,
        cpuWinPercent: 30,
        memoryRegressionPercent: 0,
        p95RegressionPercent: -30,
        p95WinPercent: 30,
        workloadId: "W03",
      },
      {
        admitted: true,
        cpuWinPercent: 31,
        memoryRegressionPercent: 0,
        p95RegressionPercent: -31,
        p95WinPercent: 31,
        workloadId: "W04",
      },
    ],
    sparseWinPercent: 30,
    status: "passed",
    thresholds: { maxRegressionPercent: 10, sparseWinPercent: 25 },
    corpusSize: 16,
    ticket: "P4-05",
  };
  p404ArtifactBytes["W00-W11-results.json"] = nativeJson(p404);
  p404ArtifactDigests["W00-W11-results.json"] = hash(p404ArtifactBytes["W00-W11-results.json"]);
  p405ArtifactBytes["dirty-equivalence-report.json"] = nativeJson(p405Equivalence);
  p405ArtifactDigests["dirty-equivalence-report.json"] = hash(
    p405ArtifactBytes["dirty-equivalence-report.json"],
  );
  p405.equivalenceHash = p405ArtifactDigests["dirty-equivalence-report.json"];
  p405ArtifactBytes["value-gate-results.json"] = nativeJson(p405);
  p405ArtifactDigests["value-gate-results.json"] = hash(
    p405ArtifactBytes["value-gate-results.json"],
  );
  p405Receipt.artifactDigests = { ...p405ArtifactDigests };
  p404Entry.packetArtifacts = Object.keys(p404ArtifactDigests);
  p405Entry.packetArtifacts = Object.keys(p405ArtifactDigests);
  const p404Ticket = {
    baseCommit,
    gate: "passed",
    implementationCommit: nativeCommit,
    state: "accepted",
    ticket: "P4-04",
  };
  const p405Ticket = {
    baseCommit,
    gate: "passed",
    implementationCommit: nativeP405Commit,
    state: "accepted",
    ticket: "P4-05",
  };
  const specTicket = {
    baseCommit,
    gate: "passed",
    implementationCommit: nativeSpecCommit,
    state: "accepted",
    ticket: "P0-02",
  };
  const specEntry = {
    authority: nativeAuthority,
    baseCommit,
    branch: "fixture",
    packetArtifacts: [nativeSpecArtifact],
    ticket: "P0-02",
    worktree: "fixture",
  };
  const sourceBytes = new Map();
  const specVectorBytes = readFileSync(
    new URL("../../spec/sytui/revision-vectors.json", import.meta.url),
  );
  sourceBytes.set(`${nativeSpecCommit}:spec/sytui/revision-vectors.json`, specVectorBytes);
  const addSource = (commit, ticket, name, bytes) => {
    const path = `orchestration/${ticket}/${name}`;
    sourceBytes.set(`${commit}:${path}`, bytes);
    return { commit, path };
  };
  const p404SourceArtifacts = Object.fromEntries(
    Object.entries({
      ...p404ArtifactBytes,
      "entry.json": nativeJson(p404Entry),
      "result.json": nativeJson(p404Receipt),
      "commands.txt": Buffer.from("p4-04 command\n"),
      "handoff.md": Buffer.from("handoff\n"),
      "diff.txt": Buffer.from("diff\n"),
    }).map(([name, bytes]) => [name, addSource(nativeCommit, "P4-04", name, bytes)]),
  );
  const p405SourceArtifacts = Object.fromEntries(
    Object.entries({
      ...p405ArtifactBytes,
      "entry.json": nativeJson(p405Entry),
      "result.json": nativeJson(p405Receipt),
      "commands.txt": Buffer.from("p4-05 command\n"),
      "handoff.md": Buffer.from("handoff\n"),
      "diff.txt": Buffer.from("diff\n"),
    }).map(([name, bytes]) => [name, addSource(nativeP405Commit, "P4-05", name, bytes)]),
  );
  const acceptanceBytes = nativeJson({ tickets: [specTicket, p404Ticket, p405Ticket] });
  const authorityBytes = nativeJson(nativeAuthority);
  const acceptanceSource = addSource(nativeCommit, "acceptance", "tickets.json", acceptanceBytes);
  const authoritySource = addSource(nativeCommit, "acceptance", "authority.json", authorityBytes);
  const p404ImmutableSources = {
    artifacts: p404SourceArtifacts,
    acceptance: acceptanceSource,
    authority: authoritySource,
    receiptSha256: hash(nativeJson(p404Receipt)),
    ticket: "P4-04",
  };
  const p405ImmutableSources = {
    artifacts: p405SourceArtifacts,
    acceptance: acceptanceSource,
    authority: authoritySource,
    receiptSha256: hash(nativeJson(p405Receipt)),
    ticket: "P4-05",
  };
  const specBytes = nativeJson(spec);
  const specReceipt = {
    artifactDigests: { [nativeSpecArtifact]: hash(specBytes) },
    focused: {},
    status: "passed",
    ticket: "P0-02",
  };
  const specSourceArtifacts = Object.fromEntries(
    Object.entries({
      [nativeSpecArtifact]: specBytes,
      "entry.json": nativeJson(specEntry),
      "result.json": nativeJson(specReceipt),
      "commands.txt": Buffer.from("p0-02 command\n"),
      "handoff.md": Buffer.from("handoff\n"),
      "diff.txt": Buffer.from("diff\n"),
    }).map(([name, bytes]) => [name, addSource(nativeSpecCommit, "P0-02", name, bytes)]),
  );
  const specImmutableSources = {
    artifacts: specSourceArtifacts,
    acceptance: acceptanceSource,
    authority: authoritySource,
    receiptSha256: hash(nativeJson(specReceipt)),
    ticket: "P0-02",
  };
  const p404Evidence = {
    manifest: nativeEvidence(
      "artifacts/P4-04/environment-manifest.json",
      manifest,
      p404ArtifactDigests["environment-manifest.json"],
    ),
    results: nativeEvidence(
      "artifacts/P4-04/W00-W11-results.json",
      p404,
      p404ArtifactDigests["W00-W11-results.json"],
    ),
    reproduction: nativeEvidence(
      "artifacts/P4-04/benchmark-repro.md",
      null,
      p404ArtifactDigests["benchmark-repro.md"],
    ),
    resources: nativeEvidence(
      "artifacts/P4-04/resource-counters.json",
      p404Resources,
      p404ArtifactDigests["resource-counters.json"],
    ),
    receipt: nativeEvidence(
      "artifacts/P4-04/result.json",
      p404Receipt,
      hash(nativeJson(p404Receipt)),
    ),
    entry: nativeEvidence("artifacts/P4-04/entry.json", p404Entry, hash(nativeJson(p404Entry))),
    immutableSources: nativeEvidence(
      "artifacts/P4-04/immutable-sources.json",
      p404ImmutableSources,
      hash(nativeJson(p404ImmutableSources)),
    ),
  };
  const p405Evidence = {
    equivalence: nativeEvidence(
      "artifacts/P4-05/dirty-equivalence-report.json",
      p405Equivalence,
      p405ArtifactDigests["dirty-equivalence-report.json"],
    ),
    reproduction: nativeEvidence(
      "artifacts/P4-05/million-transition-report.md",
      null,
      p405ArtifactDigests["million-transition-report.md"],
    ),
    value: nativeEvidence(
      "artifacts/P4-05/value-gate-results.json",
      p405,
      p405ArtifactDigests["value-gate-results.json"],
    ),
    receipt: nativeEvidence(
      "artifacts/P4-05/result.json",
      p405Receipt,
      hash(nativeJson(p405Receipt)),
    ),
    entry: nativeEvidence("artifacts/P4-05/entry.json", p405Entry, hash(nativeJson(p405Entry))),
    immutableSources: nativeEvidence(
      "artifacts/P4-05/immutable-sources.json",
      p405ImmutableSources,
      hash(nativeJson(p405ImmutableSources)),
    ),
  };
  return {
    p404,
    p405,
    p405Equivalence,
    p404Evidence,
    p405Evidence,
    p404ImplementationCommit: nativeCommit,
    p405ImplementationCommit: nativeP405Commit,
    p404Ticket,
    p405Ticket,
    specEntry: nativeEvidence("artifacts/P0-02/entry.json", specEntry, hash(nativeJson(specEntry))),
    specTicket,
    ticketAcceptance: { p002: true, p404: true, p405: true },
    authority: nativeAuthority,
    specEvidence: nativeEvidence("spec/sytui/manifest.json", spec, hash(specBytes)),
    specReceipt: nativeEvidence(
      "artifacts/P0-02/result.json",
      specReceipt,
      hash(nativeJson(specReceipt)),
    ),
    specImmutableSources: nativeEvidence(
      "artifacts/P0-02/immutable-sources.json",
      specImmutableSources,
      hash(nativeJson(specImmutableSources)),
    ),
    specImplementationCommit: nativeSpecCommit,
    trustedSourceCommit,
    isCommitReachable: (commit, ref) =>
      ref === trustedSourceCommit &&
      [nativeCommit, nativeP405Commit, nativeSpecCommit, trustedSourceCommit].includes(commit),
    readImmutableArtifact: (commit, path) => sourceBytes.get(`${commit}:${path}`) ?? null,
    environment,
    spec,
    specVectorBytes,
  };
}

function nativeTriggerRun(runId, p95Micros, stableBulkCpuPercent, context = nativeContext()) {
  const observedP95Micros = p95Micros * 160;
  const totalCpuMicros = observedP95Micros;
  const eligibleCpuMicros = (observedP95Micros * stableBulkCpuPercent) / 100;
  const eligibleElapsedMicros = (observedP95Micros * stableBulkCpuPercent) / 100;
  const run = {
    availability: "available",
    dedicatedHost: true,
    environmentId: context.environment.environmentId,
    manifestHash: context.p404.manifestHash,
    provenance: {
      artifactHash: context.environment.artifactHash,
      benchmarkRevision: "0.1",
      commit: context.p404ImplementationCommit,
      implementationHash: context.p405Equivalence.implementation.implementationHash,
      p405ImplementationCommit: context.p405ImplementationCommit,
      p405ArtifactHash: context.p405Equivalence.artifactHash,
      profileId: context.p405Equivalence.profileId,
      routeHash: context.environment.routeHash,
      semanticHash: context.p405Equivalence.semanticHash,
      semanticInputsHash: context.p405Equivalence.semanticInputsHash,
      specHash: context.spec.manifestDigest,
      specRevision: "0.2",
      workloadId: "W03",
    },
    records: [
      {
        cpuMicros: totalCpuMicros,
        eligiblePhaseCpuMicros: eligibleCpuMicros,
        eligiblePhaseTimingMicros: observedP95Micros,
        hardBudgetMicros: 16_000,
        metric: "p95",
        p95Micros: observedP95Micros,
        phases: { interaction: observedP95Micros },
        phaseSamples: Array.from({ length: 30 }, () => ({
          cpuMicros: totalCpuMicros,
          elapsedMicros: observedP95Micros,
          phases: { interaction: eligibleElapsedMicros },
          phaseCpuMicros: {
            adapter: 0,
            admission: 0,
            composition: 0,
            interaction: eligibleCpuMicros,
            layout: 0,
            unicode: 0,
          },
          source: "frame-kernel",
        })),
        samplesMicros: Array.from({ length: 30 }, () => observedP95Micros),
        timing: { claimed: true, source: "dedicated-monotonic-clock", status: "enabled" },
        variant: "100k-fixed-and-variable-virtualized-rows",
        workloadId: "W03",
      },
    ],
    runId,
    status: "available",
    timingGate: true,
  };
  return refreshNativeRunDigests(run);
}

function refreshNativeRunDigests(run) {
  const contentPayload = { ...run };
  delete contentPayload.contentDigest;
  delete contentPayload.executionDigest;
  delete contentPayload.runId;
  run.contentDigest = hash(canonical(contentPayload));
  const executionPayload = { ...run };
  delete executionPayload.contentDigest;
  delete executionPayload.executionDigest;
  delete executionPayload.runId;
  run.executionDigest = hash(canonical(executionPayload));
  return run;
}

function nativeSamples(value) {
  return Array.from({ length: 30 }, () => value);
}

function nativeFlatten(entries, key) {
  return entries.flatMap((entry) => entry[key]);
}

function nativeComparisonPacketFor(
  context,
  candidateViolatingMicros = 500,
  packetSourceCommit = nativeCommit,
) {
  const conformanceCorpus = createNativeGateTestConformanceCorpus(
    context.spec,
    context.specVectorBytes,
  );
  const comparisonCases = nativeVariants.flatMap(([workloadId]) =>
    nativeCases[workloadId].map((entry) => ({ workloadId, ...entry })),
  );
  const p404CaseOracle = new Map(
    context.p404.records.flatMap((record) =>
      record.caseResults.map((caseResult) => [
        `${record.workloadId}:${caseResult.caseId}`,
        caseResult.correctnessHash,
      ]),
    ),
  );
  const p405ArtifactDigests = Object.fromEntries(
    [
      "dirty-equivalence-report.json",
      "million-transition-report.md",
      "value-gate-results.json",
    ].map((name) => [
      name,
      Object.values(context.p405Evidence).find((entry) => entry.path.endsWith(`/${name}`))?.sha256,
    ]),
  );
  const p405ArtifactSetDigest = hash(canonical(p405ArtifactDigests));
  const conformanceVectorSets = {
    semantic: ["semantic-keyed-reorder", "semantic-invalid-input"],
    cellFrame: ["cell-frame-diff", "cell-frame-wide-glyph"],
    transaction: ["transaction-atomic", "transaction-short-write"],
    parser: ["parser-split-sequence", "parser-malformed-sequence"],
    unicode: ["unicode-grapheme", "unicode-width"],
    accessibility: ["accessibility-focus", "accessibility-pointer"],
    adapter: ["adapter-mount", "adapter-keyed-update"],
    recovery: ["recovery-reconnect", "recovery-stale-route"],
    failure: ["failure-revision", "failure-backpressure"],
  };
  const metricsFor = (records) => {
    const byWorkload = new Map();
    for (const record of records) {
      const entries = byWorkload.get(record.workloadId) ?? [];
      entries.push(record);
      byWorkload.set(record.workloadId, entries);
    }
    const workloadMeans = nativeVariants.map(([workloadId]) => {
      const values = byWorkload
        .get(workloadId)
        .map((record) => nativePercentile(record.bridgeInclusiveMicros, 0.95));
      return Math.exp(values.reduce((total, value) => total + Math.log(value), 0) / values.length);
    });
    const violating = records.filter((record) => record.workloadId === "W03");
    const common = records.filter((record) => record.workloadId !== "W03");
    return {
      artifactMatrixPercent: 100,
      bridgeMicros: nativePercentile(nativeFlatten(records, "bridgeMicros"), 0.95),
      coldStartP95Micros: nativePercentile(
        nativeFlatten(byWorkload.get("W00"), "coldStartMicros"),
        0.95,
      ),
      commonP95Micros: nativePercentile(nativeFlatten(common, "bridgeInclusiveMicros"), 0.95),
      commonCaseP95Micros: common.map((record) => ({
        caseId: record.caseId,
        p95Micros: nativePercentile(record.bridgeInclusiveMicros, 0.95),
        workloadId: record.workloadId,
      })),
      eligibleGeometricMeanMicros: Math.exp(
        workloadMeans.reduce((total, value) => total + Math.log(value), 0) / workloadMeans.length,
      ),
      rssBytes: nativePercentile(
        nativeFlatten(records, "resourceSamples").map((sample) => sample.rssBytes),
        0.95,
      ),
      sampleCount: nativeFlatten(violating, "bridgeInclusiveMicros").length,
      violatingP95Micros: nativePercentile(nativeFlatten(violating, "bridgeInclusiveMicros"), 0.95),
      violatingP99Micros: nativePercentile(nativeFlatten(violating, "bridgeInclusiveMicros"), 0.99),
    };
  };
  const engine = (id, role, violatingMicros) => {
    const artifactDigests = Object.fromEntries(
      nativeArtifactTargets[id].map((target) => [target, hash(`binary:${id}:${target}`)]),
    );
    const artifactHash = hash(canonical(artifactDigests));
    const records = comparisonCases.map((entry) => {
      const elapsed = role === "candidate" ? violatingMicros : 1_000;
      const phaseSamples = nativeSamples(elapsed).map((sample) => ({
        cpuMicros: 100,
        elapsedMicros: sample,
        phaseCpuMicros: {
          adapter: 0,
          admission: 0,
          composition: 0,
          interaction: 50,
          layout: 0,
          unicode: 0,
        },
        phases: {
          adapter: 0,
          admission: 0,
          composition: 0,
          interaction: sample,
          layout: 0,
          unicode: 0,
        },
      }));
      const artifactCoverage = nativeArtifactTargets[id].map((target) => {
        const receipt = {
          artifactHash: artifactDigests[target],
          inputDigest: null,
          status: "loaded",
          target,
        };
        return {
          ...receipt,
          receiptDigest: hash(canonical(receipt)),
        };
      });
      return {
        artifactCoverage,
        artifactHash,
        bridgeMicros: nativeSamples(id === "typescript-reference" ? 10 : 5),
        bridgeInclusiveMicros: nativeSamples(elapsed + (id === "typescript-reference" ? 10 : 5)),
        cardinality: entry.cardinality,
        caseId: entry.caseId,
        coldStartMicros: nativeSamples(1_000),
        correctnessHash: p404CaseOracle.get(`${entry.workloadId}:${entry.caseId}`),
        matrixId: "p4-06-canonical-w00-w11",
        profileId: context.p405Equivalence.profileId,
        capabilityDigest: null,
        phaseSamples,
        routeHash: context.p405Equivalence.routeHash,
        resourceSamples: nativeSamples(1).map(() => ({
          allocations: 1,
          bytes: 1,
          cellsScanned: 1,
          changedCells: 1,
          coalescedWork: 1,
          eventLoopUtilizationMicros: 1,
          nodesVisited: 1,
          queuePeak: 1,
          rssBytes: 100_000,
          writeCalls: 1,
        })),
        samplesMicros: nativeSamples(elapsed),
        workloadId: entry.workloadId,
      };
    });
    for (const record of records) {
      record.resourceSamples = nativeSamples(record.samplesMicros.length).map(() => ({
        allocations: 1,
        bytes: 1,
        cellsScanned: 1,
        changedCells: 1,
        coalescedWork: 1,
        eventLoopUtilizationMicros: 1,
        nodesVisited: 1,
        queuePeak: 1,
        rssBytes: 100_000,
        writeCalls: 1,
      }));
      record.counters = {
        allocations: record.resourceSamples.reduce(
          (total, sample) => total + sample.allocations,
          0,
        ),
        bytes: record.resourceSamples.reduce((total, sample) => total + sample.bytes, 0),
        cellsScanned: record.resourceSamples.reduce(
          (total, sample) => total + sample.cellsScanned,
          0,
        ),
        changedCells: record.resourceSamples.reduce(
          (total, sample) => total + sample.changedCells,
          0,
        ),
        coalescedWork: record.resourceSamples.reduce(
          (total, sample) => total + sample.coalescedWork,
          0,
        ),
        eventLoopUtilizationMicros: record.resourceSamples.reduce(
          (total, sample) => total + sample.eventLoopUtilizationMicros,
          0,
        ),
        nodesVisited: record.resourceSamples.reduce(
          (total, sample) => total + sample.nodesVisited,
          0,
        ),
        queuePeak: record.resourceSamples.reduce((total, sample) => total + sample.queuePeak, 0),
        writeCalls: record.resourceSamples.reduce((total, sample) => total + sample.writeCalls, 0),
      };
    }
    const output = {
      vectorCount: Object.values(conformanceVectorSets).flat().length,
      vectors: Object.values(conformanceVectorSets)
        .flat()
        .map((vectorId) => ({
          outputHash: conformanceCorpus.outputHashes[vectorId],
          vectorId,
        })),
    };
    const receipt = {
      artifactHash,
      correctnessHash: null,
      engineId: id,
      implementationArtifactHash:
        id === "typescript-reference"
          ? context.p405Equivalence.artifactHash
          : hash(canonical(artifactDigests)),
      inputDigest: null,
      p405ArtifactSetDigest,
      outputHash: hash(canonical(output.vectors)),
      recordsDigest: null,
      runnerId: "sytui-p4-06-native-gate",
      status: "passed",
      ticket: "P4-06",
    };
    return {
      artifactDigests,
      implementationArtifactHash: receipt.implementationArtifactHash,
      id,
      inputDigest: null,
      metrics: null,
      output,
      platformBurden: { material: id === "rust-node-api", reason: "fixture" },
      records,
      receipt,
      role,
      status: "passed",
    };
  };
  const engines = [
    engine("typescript-reference", "reference", 1_000),
    engine("rust-node-api", "candidate", candidateViolatingMicros),
    engine("rust-wasm", "candidate", candidateViolatingMicros),
  ];
  const capabilities = { input: "fixture", terminal: "memory", unicode: "fixture" };
  const identicalArtifactDigests = Object.fromEntries(
    Object.values(nativeArtifactTargets)
      .flat()
      .map((target) => [target, hash(`fixture-artifact:${target}`)]),
  );
  const identicalInputs = {
    artifactDigests: identicalArtifactDigests,
    capabilities,
    capabilityDigest: hash(canonical(capabilities)),
    eligibleWorkloads: nativeVariants.map(([workloadId]) => workloadId),
    manifestHash: context.p404.manifestHash,
    matrixId: "p4-06-canonical-w00-w11",
    p404CorrectnessHash: context.p404.correctnessHash,
    p405ArtifactDigests,
    p405ArtifactSetDigest,
    profileId: context.p405Equivalence.profileId,
    referenceArtifactHash: context.p405Equivalence.artifactHash,
    routeHash: context.p405Equivalence.routeHash,
    semanticHash: context.p405Equivalence.semanticHash,
    semanticInputsHash: context.p405Equivalence.semanticInputsHash,
    specVectorSetDigest: context.spec.vectorSetDigest,
  };
  const inputDigest = hash(canonical(identicalInputs));
  for (const engineValue of engines) {
    for (const record of engineValue.records) {
      record.capabilityDigest = identicalInputs.capabilityDigest;
      record.artifactCoverage = record.artifactCoverage.map((receipt) => {
        const unsigned = { ...receipt, inputDigest };
        delete unsigned.receiptDigest;
        return { ...unsigned, receiptDigest: hash(canonical(unsigned)) };
      });
    }
    engineValue.metrics = metricsFor(engineValue.records);
    engineValue.inputDigest = inputDigest;
    engineValue.receipt.inputDigest = inputDigest;
    engineValue.receipt.recordsDigest = hash(canonical(engineValue.records));
    engineValue.receipt.correctnessHash = hash(
      canonical(
        engineValue.records.map((record) => ({
          cardinality: record.cardinality,
          caseId: record.caseId,
          correctnessHash: record.correctnessHash,
          workloadId: record.workloadId,
        })),
      ),
    );
    const unsignedReceipt = { ...engineValue.receipt };
    delete unsignedReceipt.executionDigest;
    engineValue.receipt.executionDigest = hash(canonical(unsignedReceipt));
    if (engineValue.role === "candidate") {
      const faultReceipt = (kind) => {
        const candidate = {
          artifactHash: engineValue.receipt.artifactHash,
          engineId: engineValue.id,
          executionDigest: null,
          failureCode: kind,
          inputDigest,
          observation: {
            artifactHash: engineValue.receipt.artifactHash,
            digest: null,
            engineId: engineValue.id,
            event:
              kind === "panic-safe" ? "candidate-execution-failed" : "candidate-execution-refused",
            failureCode: kind,
            inputDigest,
            source: "native-host",
            status: kind === "panic-safe" ? "failed" : "refused",
          },
          outputHash: null,
          status: kind === "panic-safe" ? "failed" : "refused",
        };
        const unsignedObservation = { ...candidate.observation };
        delete unsignedObservation.digest;
        candidate.observation.digest = hash(canonical(unsignedObservation));
        delete candidate.executionDigest;
        candidate.executionDigest = hash(canonical(candidate));
        const fallback = {
          engineId: "typescript-reference",
          executionDigest: null,
          inputDigest,
          outputHash: engines[0].receipt.outputHash,
          retainedPath: "packages/sytui-core/src/frame.ts",
          runnerId: engineValue.receipt.runnerId,
          status: "passed",
        };
        delete fallback.executionDigest;
        fallback.executionDigest = hash(canonical(fallback));
        const receipt = {
          candidate,
          fallback,
          faultId: `${engineValue.id}:${kind}`,
          hostDecision: {
            action: "typescript-fallback",
            observedCandidateExecutionDigest: candidate.executionDigest,
            reason: "candidate fault observed by host",
            selectedEngineId: "typescript-reference",
            selectedExecutionDigest: fallback.executionDigest,
            selectedOutputHash: fallback.outputHash,
          },
          kind,
          receiptDigest: null,
          status: "fallback-complete",
        };
        const safetyUnsignedReceipt = { ...receipt };
        delete safetyUnsignedReceipt.receiptDigest;
        receipt.receiptDigest = hash(canonical(safetyUnsignedReceipt));
        return receipt;
      };
      engineValue.safetyReceipts = {
        panic: faultReceipt("panic-safe"),
        revision: faultReceipt("revision-refused"),
      };
    }
  }
  const vectorResults = Object.entries(conformanceVectorSets).flatMap(([category, vectorIds]) =>
    vectorIds.map((vectorId) => ({
      category,
      engineHashes: {
        "rust-node-api": conformanceCorpus.outputHashes[vectorId],
        "rust-wasm": conformanceCorpus.outputHashes[vectorId],
      },
      referenceHash: conformanceCorpus.outputHashes[vectorId],
      vectorId,
    })),
  );
  const conformance = {
    accessibilityMismatches: 0,
    adapterMismatches: 0,
    artifactHash: hash(canonical(vectorResults)),
    cellFrameMismatches: 0,
    failureMismatches: 0,
    inputDigest,
    vectorSetDigest: context.spec.vectorSetDigest,
    mismatches: 0,
    parserMismatches: 0,
    recoveryMismatches: 0,
    semanticMismatches: 0,
    status: "passed",
    transactionMismatches: 0,
    unicodeMismatches: 0,
    vectorResults,
  };
  const sourceReceipts = {
    p404: {
      artifactDigests: Object.fromEntries(
        [
          "environment-manifest.json",
          "W00-W11-results.json",
          "benchmark-repro.md",
          "resource-counters.json",
        ].map((name) => [
          name,
          Object.values(context.p404Evidence).find((entry) => entry.path.endsWith(`/${name}`))
            ?.sha256,
        ]),
      ),
      receiptSha256: context.p404Evidence.receipt.sha256,
    },
    p405: {
      artifactDigests: Object.fromEntries(
        [
          "dirty-equivalence-report.json",
          "million-transition-report.md",
          "value-gate-results.json",
        ].map((name) => [
          name,
          Object.values(context.p405Evidence).find((entry) => entry.path.endsWith(`/${name}`))
            ?.sha256,
        ]),
      ),
      receiptSha256: context.p405Evidence.receipt.sha256,
    },
  };
  const payload = {
    authorizedRunner: {
      authorizationDigest: hash(
        canonical({
          runnerCommit: context.trustedSourceCommit,
          runnerId: "sytui-p4-06-native-gate",
          ticket: "P4-06",
        }),
      ),
      runnerCommit: context.trustedSourceCommit,
      runnerId: "sytui-p4-06-native-gate",
      ticket: "P4-06",
    },
    comparisonPerformed: true,
    conformance,
    engines,
    fallback: {
      inputDigest,
      retainedPath: "packages/sytui-core/src/frame.ts",
      referenceEngineId: "typescript-reference",
      referenceExecutionDigest: engines[0].receipt.executionDigest,
      referenceOutputHash: engines[0].receipt.outputHash,
      executionReceipt: {
        engineId: "typescript-reference",
        inputDigest,
        outputHash: engines[0].receipt.outputHash,
        executionDigest: engines[0].receipt.executionDigest,
        retainedPath: "packages/sytui-core/src/frame.ts",
        receiptDigest: null,
        runnerId: "sytui-p4-06-native-gate",
        status: "passed",
      },
      runnerId: "sytui-p4-06-native-gate",
      status: "passed",
      ticket: "P4-06",
    },
    identicalInputs,
    implementation: {
      artifactHash: context.p405Equivalence.artifactHash,
      implementationCommit: context.p405ImplementationCommit,
      implementationHash: context.p405Equivalence.implementation.implementationHash,
      profileId: context.p405Equivalence.profileId,
      routeHash: context.p405Equivalence.routeHash,
      semanticHash: context.p405Equivalence.semanticHash,
      semanticInputsHash: context.p405Equivalence.semanticInputsHash,
    },
    sourceReceipts,
    schemaVersion: 1,
    status: "passed",
    ticket: "P4-06",
    thresholds: {
      artifactMatrixPercent: 100,
      bridgeCostPercent: 10,
      coldStartIncreaseMicros: 25_000,
      conformanceMismatches: 0,
      eligibleGeometricMeanImprovementPercent: 20,
      minimumSamples: 30,
      residentMemoryIncreaseBytes: 16 * 1024 * 1024,
      violatingP95ImprovementPercent: 40,
      violatingP99ImprovementPercent: 30,
      commonRegressionPercent: 10,
    },
  };
  const fallbackReceipt = payload.fallback.executionReceipt;
  const unsignedFallbackReceipt = { ...fallbackReceipt };
  delete unsignedFallbackReceipt.receiptDigest;
  fallbackReceipt.receiptDigest = hash(canonical(unsignedFallbackReceipt));
  const signature = {
    algorithm: "ed25519",
    keyId: comparisonTestKeyId,
    payloadHash: hash(canonical(payload)),
    signature: sign(null, Buffer.from(canonical(payload)), comparisonTestPrivateKey).toString(
      "base64url",
    ),
  };
  const signedPayload = { ...payload, signature };
  const sourcePayloadBytes = Buffer.from(`${JSON.stringify(signedPayload)}\n`);
  const packetSource = {
    commit: packetSourceCommit,
    path: "orchestration/P4-06/engine-comparison-payload.json",
    payloadHash: hash(canonical(signedPayload)),
    sha256: hash(sourcePayloadBytes),
  };
  const packet = { ...signedPayload, packetSource };
  return {
    packet,
    sourceBytes: sourcePayloadBytes,
    sourcePath: packetSource.path,
    verificationKey: comparisonTestPublicKey,
    verificationKeyId: comparisonTestKeyId,
  };
}

function resignComparisonPacket(packet) {
  return resignComparisonPacketWithKey(packet, comparisonTestKeyId);
}

function resignComparisonPacketWithKey(packet, keyId) {
  const { packet: original } = packet;
  const packetSource = original.packetSource;
  const payload = { ...original };
  delete payload.packetSource;
  delete payload.signature;
  const signedPayload = {
    ...payload,
    signature: {
      algorithm: "ed25519",
      keyId,
      payloadHash: hash(canonical(payload)),
      signature: sign(null, Buffer.from(canonical(payload)), comparisonTestPrivateKey).toString(
        "base64url",
      ),
    },
  };
  const sourceBytes = Buffer.from(`${JSON.stringify(signedPayload)}\n`);
  packet.packet = {
    ...signedPayload,
    packetSource: {
      ...packetSource,
      payloadHash: hash(canonical(signedPayload)),
      sha256: hash(sourceBytes),
    },
  };
  packet.sourceBytes = sourceBytes;
  packet.verificationKeyId = keyId;
  return packet;
}

function refreshComparisonEngineReceipt(engine) {
  engine.receipt.recordsDigest = hash(canonical(engine.records));
  engine.receipt.correctnessHash = hash(
    canonical(
      engine.records.map((record) => ({
        cardinality: record.cardinality,
        caseId: record.caseId,
        correctnessHash: record.correctnessHash,
        workloadId: record.workloadId,
      })),
    ),
  );
  engine.receipt.outputHash = hash(canonical(engine.output.vectors));
  const unsignedReceipt = { ...engine.receipt };
  delete unsignedReceipt.executionDigest;
  engine.receipt.executionDigest = hash(canonical(unsignedReceipt));
}

function nativeDecision(reruns, mutate = () => {}, extraOptions = {}) {
  const context = nativeContext();
  const testCorpus =
    extraOptions.conformanceCorpus === undefined
      ? createNativeGateTestConformanceCorpus(context.spec, context.specVectorBytes)
      : extraOptions.conformanceCorpus;
  context.p404.reruns = reruns;
  mutate(context);
  const resultsBytes = nativeJson(context.p404);
  context.p404Evidence.results.value = context.p404;
  context.p404Evidence.results.sha256 = hash(resultsBytes);
  const initialReader = context.readImmutableArtifact;
  context.readImmutableArtifact = (commit, path) => {
    if (commit === nativeCommit && path === "orchestration/P4-04/W00-W11-results.json") {
      return resultsBytes;
    }
    return initialReader(commit, path);
  };
  const receipt = context.p404Evidence.receipt.value;
  receipt.artifactDigests["W00-W11-results.json"] = hash(resultsBytes);
  const receiptBytes = nativeJson(receipt);
  context.p404Evidence.receipt.sha256 = hash(receiptBytes);
  context.p404Evidence.immutableSources.value.receiptSha256 = hash(receiptBytes);
  const sourceReader = context.readImmutableArtifact;
  context.readImmutableArtifact = (commit, path) => {
    if (commit === nativeCommit && path === "orchestration/P4-04/result.json") return receiptBytes;
    return sourceReader(commit, path);
  };
  const comparisonPacketFactory = extraOptions.comparisonPacketFactory;
  const packet =
    typeof comparisonPacketFactory === "function" ? comparisonPacketFactory(context) : undefined;
  if (packet?.verificationKey !== undefined) {
    context.comparisonVerificationKey = packet.verificationKey;
  }
  if (packet?.verificationKeyId !== undefined) {
    context.comparisonVerificationKeyId = packet.verificationKeyId;
  }
  const evaluateOptions = { ...extraOptions };
  delete evaluateOptions.comparisonPacketFactory;
  evaluateOptions.conformanceCorpus = testCorpus;
  return evaluateNativeTriggerForTest({
    ...context,
    ...evaluateOptions,
    ...(packet === undefined ? {} : { engineComparison: packet.packet }),
  });
}

function productionNativeFixture() {
  const root = mkdtempSync(join(tmpdir(), "sytui-p4-06-production-positive-"));
  roots.push(root);
  const controlRoot = join(root, "control");
  const repoRoot = join(root, "repo");
  mkdirSync(controlRoot, { recursive: true });
  mkdirSync(repoRoot, { recursive: true });
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "--quiet");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "user.name", "SyTUI fixture");
  const context = nativeContext();
  const writeRepo = (path, bytes) => {
    const file = join(repoRoot, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  };
  writeRepo("spec/sytui/manifest.json", nativeJson(context.spec));
  writeRepo("spec/sytui/revision-vectors.json", context.specVectorBytes);
  git("add", "spec");
  git("commit", "--quiet", "-m", "fixture source");
  const sourceCommit = git("rev-parse", "HEAD");
  const setImplementationCommit = (ticket) => {
    ticket.baseCommit = sourceCommit;
    ticket.implementationCommit = sourceCommit;
  };
  setImplementationCommit(context.p404Ticket);
  setImplementationCommit(context.p405Ticket);
  setImplementationCommit(context.specTicket);
  context.p404ImplementationCommit = sourceCommit;
  context.p405ImplementationCommit = sourceCommit;
  context.specImplementationCommit = sourceCommit;
  context.trustedSourceCommit = sourceCommit;
  context.p405Equivalence.implementationCommit = sourceCommit;
  context.p405.implementationCommit = sourceCommit;
  context.p404.reruns = [
    nativeTriggerRun("production-first", 121, 50, context),
    nativeTriggerRun("production-second", 122, 50, context),
  ];
  const writeArtifactSet = (ticket, evidence, names) => {
    const artifactBytes = {};
    if (ticket === "P4-05") {
      evidence.equivalence.sha256 = hash(nativeJson(evidence.equivalence.value));
      evidence.value.value.equivalenceHash = evidence.equivalence.sha256;
    }
    for (const name of names) {
      const candidate = Object.values(evidence).find((entry) => entry.path.endsWith(`/${name}`));
      if (candidate === undefined)
        throw new Error(`missing fixture evidence for ${ticket}/${name}`);
      artifactBytes[name] =
        name.endsWith(".json") && candidate.value !== null
          ? nativeJson(candidate.value)
          : name === "benchmark-repro.md" || name === "million-transition-report.md"
            ? Buffer.from(name === "benchmark-repro.md" ? "repro\n" : "million transitions\n")
            : Buffer.from(name === "commands.txt" ? "command\n" : "handoff\n");
      const digest = hash(artifactBytes[name]);
      candidate.sha256 = digest;
      const receipt = evidence.receipt.value;
      receipt.artifactDigests[name] = digest;
    }
    for (const name of ["entry.json", "result.json", "commands.txt", "handoff.md", "diff.txt"]) {
      const value =
        name === "entry.json"
          ? evidence.entry.value
          : name === "result.json"
            ? evidence.receipt.value
            : undefined;
      artifactBytes[name] =
        value === undefined
          ? Buffer.from(
              name === "commands.txt"
                ? "command\n"
                : name === "handoff.md"
                  ? "handoff\n"
                  : "diff\n",
            )
          : nativeJson(value);
    }
    const receiptBytes = nativeJson(evidence.receipt.value);
    evidence.receipt.sha256 = hash(receiptBytes);
    evidence.immutableSources.value.receiptSha256 = evidence.receipt.sha256;
    return artifactBytes;
  };
  const p404Bytes = writeArtifactSet("P4-04", context.p404Evidence, [
    "environment-manifest.json",
    "W00-W11-results.json",
    "benchmark-repro.md",
    "resource-counters.json",
  ]);
  const p405Bytes = writeArtifactSet("P4-05", context.p405Evidence, [
    "dirty-equivalence-report.json",
    "million-transition-report.md",
    "value-gate-results.json",
  ]);
  const specReceiptBytes = nativeJson(context.specReceipt.value);
  context.specReceipt.sha256 = hash(specReceiptBytes);
  context.specImmutableSources.value.receiptSha256 = context.specReceipt.sha256;
  context.p404Evidence.entry.value.baseCommit = sourceCommit;
  context.p405Evidence.entry.value.baseCommit = sourceCommit;
  context.specEntry.value.baseCommit = sourceCommit;
  const tickets = { tickets: [context.specTicket, context.p404Ticket, context.p405Ticket] };
  const authority = context.authority;
  const writeControl = (ticket, evidence, bytes) => {
    const directory = join(controlRoot, "artifacts", ticket);
    mkdirSync(directory, { recursive: true });
    const values = {
      ...bytes,
      "entry.json": nativeJson(evidence.entry.value),
      "result.json": nativeJson(evidence.receipt.value),
      "immutable-sources.json": nativeJson(evidence.immutableSources.value),
    };
    for (const [name, value] of Object.entries(values)) writeFileSync(join(directory, name), value);
  };
  writeControl("P4-04", context.p404Evidence, p404Bytes);
  writeControl("P4-05", context.p405Evidence, p405Bytes);
  const p002Directory = join(controlRoot, "artifacts", "P0-02");
  mkdirSync(p002Directory, { recursive: true });
  writeFileSync(join(p002Directory, "entry.json"), nativeJson(context.specEntry.value));
  writeFileSync(join(p002Directory, "result.json"), specReceiptBytes);
  writeFileSync(
    join(p002Directory, "immutable-sources.json"),
    nativeJson(context.specImmutableSources.value),
  );
  writeJson(join(controlRoot, "authority.json"), authority);
  writeJson(join(controlRoot, "tickets.json"), tickets);
  const sourceFiles = {
    ...Object.fromEntries(
      Object.entries(p404Bytes).map(([name, bytes]) => [`orchestration/P4-04/${name}`, bytes]),
    ),
    ...Object.fromEntries(
      Object.entries(p405Bytes).map(([name, bytes]) => [`orchestration/P4-05/${name}`, bytes]),
    ),
    "orchestration/P4-04/entry.json": nativeJson(context.p404Evidence.entry.value),
    "orchestration/P4-04/result.json": nativeJson(context.p404Evidence.receipt.value),
    "orchestration/P4-04/commands.txt": Buffer.from("command\n"),
    "orchestration/P4-04/handoff.md": Buffer.from("handoff\n"),
    "orchestration/P4-04/diff.txt": Buffer.from("diff\n"),
    "orchestration/P4-05/entry.json": nativeJson(context.p405Evidence.entry.value),
    "orchestration/P4-05/result.json": nativeJson(context.p405Evidence.receipt.value),
    "orchestration/P4-05/commands.txt": Buffer.from("command\n"),
    "orchestration/P4-05/handoff.md": Buffer.from("handoff\n"),
    "orchestration/P4-05/diff.txt": Buffer.from("diff\n"),
    "orchestration/P0-02/entry.json": nativeJson(context.specEntry.value),
    "orchestration/P0-02/result.json": specReceiptBytes,
    "spec/sytui/manifest.json": nativeJson(context.spec),
    "orchestration/acceptance/tickets.json": nativeJson(tickets),
    "orchestration/acceptance/authority.json": nativeJson(authority),
  };
  for (const [path, bytes] of Object.entries(sourceFiles)) writeRepo(path, bytes);
  git("add", ".");
  git("commit", "--quiet", "-m", "fixture immutable evidence");
  const artifactCommit = git("rev-parse", "HEAD");
  const bindSources = (evidence, ticket, names) => {
    const artifacts = Object.fromEntries(
      [...names, "entry.json", "result.json", "commands.txt", "handoff.md", "diff.txt"].map(
        (name) => [name, { commit: artifactCommit, path: `orchestration/${ticket}/${name}` }],
      ),
    );
    evidence.immutableSources.value.artifacts = artifacts;
    evidence.immutableSources.value.acceptance = {
      commit: artifactCommit,
      path: "orchestration/acceptance/tickets.json",
    };
    evidence.immutableSources.value.authority = {
      commit: artifactCommit,
      path: "orchestration/acceptance/authority.json",
    };
    writeControl(ticket, evidence, ticket === "P4-04" ? p404Bytes : p405Bytes);
  };
  bindSources(context.p404Evidence, "P4-04", [
    "environment-manifest.json",
    "W00-W11-results.json",
    "benchmark-repro.md",
    "resource-counters.json",
  ]);
  bindSources(context.p405Evidence, "P4-05", [
    "dirty-equivalence-report.json",
    "million-transition-report.md",
    "value-gate-results.json",
  ]);
  context.specImmutableSources.value.artifacts[nativeSpecArtifact] = {
    commit: artifactCommit,
    path: nativeSpecArtifact,
  };
  context.specImmutableSources.value.artifacts["entry.json"] = {
    commit: artifactCommit,
    path: "orchestration/P0-02/entry.json",
  };
  context.specImmutableSources.value.artifacts["result.json"] = {
    commit: artifactCommit,
    path: "orchestration/P0-02/result.json",
  };
  context.specImmutableSources.value.artifacts["commands.txt"] = {
    commit: artifactCommit,
    path: "orchestration/P0-02/commands.txt",
  };
  context.specImmutableSources.value.artifacts["handoff.md"] = {
    commit: artifactCommit,
    path: "orchestration/P0-02/handoff.md",
  };
  context.specImmutableSources.value.artifacts["diff.txt"] = {
    commit: artifactCommit,
    path: "orchestration/P0-02/diff.txt",
  };
  context.specImmutableSources.value.acceptance = {
    commit: artifactCommit,
    path: "orchestration/acceptance/tickets.json",
  };
  context.specImmutableSources.value.authority = {
    commit: artifactCommit,
    path: "orchestration/acceptance/authority.json",
  };
  writeRepo("orchestration/P0-02/commands.txt", Buffer.from("command\n"));
  writeRepo("orchestration/P0-02/handoff.md", Buffer.from("handoff\n"));
  writeRepo("orchestration/P0-02/diff.txt", Buffer.from("diff\n"));
  git("add", ".");
  git("commit", "--quiet", "-m", "fixture spec receipts");
  const receiptCommit = git("rev-parse", "HEAD");
  for (const source of Object.values(context.specImmutableSources.value.artifacts)) {
    source.commit = receiptCommit;
  }
  writeJson(join(p002Directory, "immutable-sources.json"), context.specImmutableSources.value);
  const packet = nativeComparisonPacketFor(context, 500, "placeholder");
  resignComparisonPacketWithKey(packet, "sytui-control-plane-root-01");
  writeRepo(packet.sourcePath, packet.sourceBytes);
  git("add", packet.sourcePath);
  git("commit", "--quiet", "-m", "fixture comparison payload");
  packet.packet.packetSource.commit = git("rev-parse", "HEAD");
  const packetPath = join(controlRoot, "engine-comparison-packet.json");
  writeFileSync(packetPath, `${JSON.stringify(packet.packet)}\n`, { mode: 0o600 });
  return { controlRoot, packetPath, repoRoot, trustedSourceCommit: git("rev-parse", "HEAD") };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

void test("registers the P3-02 Solid focused gate", () => {
  assert.deepEqual(focusedCommand("P3-02"), [
    process.execPath,
    "packages/sytui-solid/test/focused.mjs",
  ]);
});

void test("registers the P4-03 security and provenance focused gate", () => {
  assert.deepEqual(focusedCommand("P4-03"), [process.execPath, "scripts/sytui/p4-03-focused.mjs"]);
});

void test("registers the P4-01 route profile focused gate", () => {
  assert.deepEqual(focusedCommand("P4-01"), [process.execPath, "scripts/sytui/p4-01-focused.mjs"]);
});

void test("registers the P4-02 Tier B-D release lab focused gate", () => {
  assert.deepEqual(focusedCommand("P4-02"), [process.execPath, "scripts/sytui/p4-02-focused.mjs"]);
});

void test("registers the P4-05 equivalence and value focused gate", () => {
  assert.deepEqual(focusedCommand("P4-05"), [process.execPath, "scripts/sytui/p4-05-focused.mjs"]);
});

void test("registers the P4-06 native trigger focused gate", () => {
  assert.deepEqual(focusedCommand("P4-06"), [process.execPath, "benchmarks/sytui/native-gate.mjs"]);
});

void test("applies the P4-06 native trigger boundaries exactly", () => {
  assert.equal(
    nativeDecision([nativeTriggerRun("first", 120, 50), nativeTriggerRun("second", 120, 50)])
      .triggered,
    false,
  );
  assert.equal(
    nativeDecision([nativeTriggerRun("first", 121, 49.99), nativeTriggerRun("second", 121, 49.99)])
      .triggered,
    false,
  );
  const qualifying = nativeDecision([
    nativeTriggerRun("first", 121, 50),
    nativeTriggerRun("second", 122, 50),
  ]);
  assert.equal(qualifying.evidenceTriggered, true);
  assert.equal(qualifying.triggered, true);
  assert.equal(qualifying.triggerEvidence.status, "met");
  assert.equal(qualifying.promotion.status, "blocked");
  assert.equal(qualifying.status, "blocked");
  assert.equal(nativeGateExitCode(qualifying), 1);
});

void test("blocks missing or invalid trigger evidence instead of treating it as not-met", () => {
  const absent = nativeDecision([]);
  assert.equal(absent.triggerEvidence.status, "blocked");
  assert.equal(absent.status, "blocked");
  assert.equal(nativeGateExitCode(absent), 1);

  const malformed = nativeTriggerRun("malformed", 100, 50);
  delete malformed.records[0].samplesMicros;
  refreshNativeRunDigests(malformed);
  const invalid = nativeDecision([malformed, nativeTriggerRun("second", 100, 50)]);
  assert.equal(invalid.triggerEvidence.status, "blocked");
  assert.equal(invalid.status, "blocked");
  assert.equal(nativeGateExitCode(invalid), 1);
});

void test("returns zero for valid numeric evidence that does not miss the budget", () => {
  const decision = nativeDecision([
    nativeTriggerRun("first", 100, 50),
    nativeTriggerRun("second", 101, 50),
  ]);
  assert.equal(decision.triggerEvidence.status, "not-met");
  assert.equal(decision.status, "not-triggered");
  assert.equal(nativeGateExitCode(decision), 0);
});

void test("parks a qualifying trigger when P4-06 comparison evidence is absent", () => {
  const decision = nativeDecision([
    nativeTriggerRun("first", 121, 50),
    nativeTriggerRun("second", 122, 50),
  ]);
  assert.equal(decision.evidenceTriggered, true);
  assert.equal(decision.engineComparison.valid, false);
  assert.equal(decision.status, "blocked");
  assert.equal(nativeGateExitCode(decision), 1);
});

void test("parks an unsigned native comparison before candidate decisions", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    () => {},
    {
      comparisonPacketFactory: (context) => {
        const packet = nativeComparisonPacketFor(context, 900);
        delete packet.packet.signature;
        const reader = context.readImmutableArtifact;
        context.readImmutableArtifact = (commit, path) =>
          commit === nativeCommit && path === packet.sourcePath
            ? packet.sourceBytes
            : reader(commit, path);
        return packet;
      },
    },
  );
  assert.equal(decision.evidenceTriggered, true);
  assert.equal(decision.engineComparison.complete, false);
  assert.match(decision.engineComparison.reason, /comparison packet|signature|immutable/u);
  assert.equal(decision.status, "blocked");
  assert.equal(decision.triggered, true);
  assert.equal(nativeGateExitCode(decision), 1);
});

void test("does not accept an unsigned packet with favorable candidate timings", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    () => {},
    {
      comparisonPacketFactory: (context) => {
        const packet = nativeComparisonPacketFor(context, 500);
        delete packet.packet.signature;
        const reader = context.readImmutableArtifact;
        context.readImmutableArtifact = (commit, path) =>
          commit === nativeCommit && path === packet.sourcePath
            ? packet.sourceBytes
            : reader(commit, path);
        return packet;
      },
    },
  );
  assert.equal(decision.evidenceTriggered, true);
  assert.equal(decision.engineComparison.complete, false);
  assert.match(decision.engineComparison.reason, /comparison packet|signature|immutable/u);
  assert.equal(decision.status, "blocked");
  assert.equal(decision.triggered, true);
  assert.equal(nativeGateExitCode(decision), 1);
});

void test("parks a signed comparison packet until the domain corpus exists", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    () => {},
    {
      conformanceCorpus: null,
      comparisonPacketFactory: (context) => {
        const packet = nativeComparisonPacketFor(context, 500);
        const reader = context.readImmutableArtifact;
        context.readImmutableArtifact = (commit, path) =>
          commit === nativeCommit && path === packet.sourcePath
            ? packet.sourceBytes
            : reader(commit, path);
        return packet;
      },
    },
  );
  assert.equal(decision.triggerEvidence.status, "met");
  assert.equal(decision.comparison.status, "blocked");
  assert.equal(decision.engineComparison.complete, false);
  assert.equal(decision.engineComparison.valid, false);
  assert.match(
    decision.engineComparison.reason,
    /domain-specific conformance corpus is unavailable/u,
  );
  assert.equal(decision.promotion.status, "blocked");
  assert.equal(decision.promotion.candidateAccepted, false);
  assert.equal(decision.triggered, true);
  assert.equal(nativeGateExitCode(decision), 1);
});

void test("rejects a revoked comparison root key even in the test-only evaluator", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    () => {},
    {
      comparisonPacketFactory: (context) => {
        const packet = nativeComparisonPacketFor(context, 500);
        resignComparisonPacketWithKey(packet, revokedComparisonKeyId);
        const reader = context.readImmutableArtifact;
        context.readImmutableArtifact = (commit, path) =>
          commit === nativeCommit && path === packet.sourcePath
            ? packet.sourceBytes
            : reader(commit, path);
        return packet;
      },
    },
  );
  assert.equal(decision.engineComparison.complete, false);
  assert.equal(decision.engineComparison.valid, false);
  assert.match(decision.engineComparison.reason, /comparison packet|signature|immutable/u);
  assert.equal(decision.status, "blocked");
  assert.equal(nativeGateExitCode(decision), 1);
});

void test("retains TypeScript while the domain corpus is unavailable", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    () => {},
    {
      conformanceCorpus: null,
      comparisonPacketFactory: (context) => {
        const packet = nativeComparisonPacketFor(context, 900);
        const reader = context.readImmutableArtifact;
        context.readImmutableArtifact = (commit, path) =>
          commit === nativeCommit && path === packet.sourcePath
            ? packet.sourceBytes
            : reader(commit, path);
        return packet;
      },
    },
  );
  assert.equal(decision.triggerEvidence.status, "met");
  assert.equal(decision.comparison.status, "blocked");
  assert.equal(decision.engineComparison.complete, false);
  assert.equal(decision.engineComparison.valid, false);
  assert.match(
    decision.engineComparison.reason,
    /domain-specific conformance corpus is unavailable/u,
  );
  assert.equal(decision.promotion.status, "blocked");
  assert.equal(decision.promotion.candidateAccepted, false);
  assert.equal(decision.triggered, true);
  assert.equal(nativeGateExitCode(decision), 1);
});

void test("evaluates a complete comparison through the immutable oracle and safety fallback", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    () => {},
    {
      comparisonPacketFactory: (context) => {
        const packet = nativeComparisonPacketFor(context, 500);
        const reader = context.readImmutableArtifact;
        context.readImmutableArtifact = (commit, path) =>
          commit === nativeCommit && path === packet.sourcePath
            ? packet.sourceBytes
            : reader(commit, path);
        return packet;
      },
    },
  );
  assert.equal(decision.engineComparison.complete, true);
  assert.equal(decision.engineComparison.valid, true);
  assert.equal(decision.comparison.status, "passed");
  assert.equal(decision.promotion.status, "accepted-for-disposable-follow-up");
});

void test("rejects conformance output that is not equal to the immutable oracle", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    () => {},
    {
      comparisonPacketFactory: (context) => {
        const packet = nativeComparisonPacketFor(context, 500);
        packet.packet.conformance.vectorResults[0].referenceHash = hash("wrong-oracle-output");
        resignComparisonPacket(packet);
        const reader = context.readImmutableArtifact;
        context.readImmutableArtifact = (commit, path) =>
          commit === nativeCommit && path === packet.sourcePath
            ? packet.sourceBytes
            : reader(commit, path);
        return packet;
      },
    },
  );
  assert.equal(decision.engineComparison.complete, false);
  assert.equal(decision.engineComparison.valid, false);
  assert.match(decision.engineComparison.reason, /conformance evidence is incomplete/u);
});

void test("does not substitute revision vectors for any required domain corpus", () => {
  const domains = {
    semantic: ["semantic-keyed-reorder", "semantic-invalid-input"],
    cellFrame: ["cell-frame-diff", "cell-frame-wide-glyph"],
    transaction: ["transaction-atomic", "transaction-short-write"],
    parser: ["parser-split-sequence", "parser-malformed-sequence"],
    unicode: ["unicode-grapheme", "unicode-width"],
    accessibility: ["accessibility-focus", "accessibility-pointer"],
    adapter: ["adapter-mount", "adapter-keyed-update"],
    recovery: ["recovery-reconnect", "recovery-stale-route"],
    failure: ["failure-revision", "failure-backpressure"],
  };
  for (const [domain, vectorIds] of Object.entries(domains)) {
    for (const vectorId of vectorIds) {
      assert.equal(
        conformanceVectorOutputHash(
          canonicalSpec,
          vectorId,
          nativeJson({ cases: [{ expected: "accepted", id: vectorId }] }),
        ),
        null,
        `${domain}/${vectorId} must remain unavailable without an immutable domain corpus`,
      );
    }
  }
});

void test("parks a candidate correctness mutation before any promotion", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    () => {},
    {
      comparisonPacketFactory: (context) => {
        const packet = nativeComparisonPacketFor(context, 500);
        packet.packet.engines[1].records[0].correctnessHash = hash("mutated-output");
        refreshComparisonEngineReceipt(packet.packet.engines[1]);
        resignComparisonPacket(packet);
        const reader = context.readImmutableArtifact;
        context.readImmutableArtifact = (commit, path) =>
          commit === nativeCommit && path === packet.sourcePath
            ? packet.sourceBytes
            : reader(commit, path);
        return packet;
      },
    },
  );
  assert.equal(decision.evidenceTriggered, true);
  assert.equal(decision.engineComparison.complete, false);
  assert.match(decision.engineComparison.reason, /candidate per-case correctness tuples/u);
  assert.equal(decision.triggered, true);
  assert.equal(nativeGateExitCode(decision), 1);
});

void test("rejects a recomputed P4-05 artifact alias", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    () => {},
    {
      comparisonPacketFactory: (context) => {
        const packet = nativeComparisonPacketFor(context, 500);
        packet.packet.identicalInputs.p405ArtifactDigests["dirty-equivalence-report.json"] =
          hash("alias-artifact");
        packet.packet.identicalInputs.p405ArtifactSetDigest = hash(
          canonical(packet.packet.identicalInputs.p405ArtifactDigests),
        );
        resignComparisonPacket(packet);
        const reader = context.readImmutableArtifact;
        context.readImmutableArtifact = (commit, path) =>
          commit === nativeCommit && path === packet.sourcePath
            ? packet.sourceBytes
            : reader(commit, path);
        return packet;
      },
    },
  );
  assert.equal(decision.engineComparison.complete, false);
  assert.equal(decision.engineComparison.valid, false);
  assert.match(
    decision.engineComparison.reason,
    /comparison packet is incomplete or not immutably bound/u,
  );
  assert.equal(nativeGateExitCode(decision), 1);
});

void test("rejects a semantically wrong output against immutable conformance vectors", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    () => {},
    {
      comparisonPacketFactory: (context) => {
        const packet = nativeComparisonPacketFor(context, 500);
        packet.packet.engines[1].output.vectors[0].outputHash = hash("wrong-vector-output");
        refreshComparisonEngineReceipt(packet.packet.engines[1]);
        resignComparisonPacket(packet);
        const reader = context.readImmutableArtifact;
        context.readImmutableArtifact = (commit, path) =>
          commit === nativeCommit && path === packet.sourcePath
            ? packet.sourceBytes
            : reader(commit, path);
        return packet;
      },
    },
  );
  assert.equal(decision.engineComparison.complete, false);
  assert.equal(decision.engineComparison.valid, false);
  assert.match(
    decision.engineComparison.reason,
    /candidate output vectors do not equal the TypeScript reference/u,
  );
  assert.equal(nativeGateExitCode(decision), 1);
});

void test("rejects a safety receipt that reuses normal candidate execution", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    () => {},
    {
      comparisonPacketFactory: (context) => {
        const packet = nativeComparisonPacketFor(context, 500);
        packet.packet.engines[1].safetyReceipts.panic.candidate.executionDigest =
          packet.packet.engines[1].receipt.executionDigest;
        resignComparisonPacket(packet);
        const reader = context.readImmutableArtifact;
        context.readImmutableArtifact = (commit, path) =>
          commit === nativeCommit && path === packet.sourcePath
            ? packet.sourceBytes
            : reader(commit, path);
        return packet;
      },
    },
  );
  assert.equal(decision.engineComparison.complete, false);
  assert.equal(decision.engineComparison.valid, false);
  assert.match(
    decision.engineComparison.reason,
    /causal fault, fallback, and TypeScript output receipt/u,
  );
  assert.equal(nativeGateExitCode(decision), 1);
});

void test("marks evaluated gates passed after a complete candidate failure", () => {
  const markdown = markdownNativeGates({
    comparison: {
      candidateResults: [
        { engineId: "rust-node-api", failedGates: ["violating-p95"], passed: false },
      ],
      complete: true,
      status: "failed",
    },
    promotion: { status: "retain-typescript" },
    triggerEvidence: { status: "met" },
  });
  const rows = markdown.split("\n").filter((line) => line.startsWith("| rust-node-api |"));
  assert.equal(rows.length, 10);
  assert.equal(rows.filter((row) => row.includes("| failed |")).length, 1);
  assert.equal(rows.filter((row) => row.includes("| passed |")).length, 9);
});

void test("acceptance remains unavailable without the external comparison signature", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    () => {},
    {
      comparisonPacketFactory: (context) => {
        const packet = nativeComparisonPacketFor(context, 500);
        delete packet.packet.signature;
        const reader = context.readImmutableArtifact;
        context.readImmutableArtifact = (commit, path) =>
          commit === nativeCommit && path === packet.sourcePath
            ? packet.sourceBytes
            : reader(commit, path);
        return packet;
      },
    },
  );
  assert.equal(decision.engineComparison.complete, false);
  assert.equal(decision.engineComparison.valid, false);
  assert.equal(decision.status, "blocked");
  assert.equal(decision.triggered, true);
  assert.equal(nativeGateExitCode(decision), 1);
});

void test("rejects aggregate-only engine metrics even when gate booleans look good", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    () => {},
    {
      comparisonPacketFactory: (context) => {
        const packet = nativeComparisonPacketFor(context, 500);
        delete packet.packet.engines[1].records;
        resignComparisonPacket(packet);
        const reader = context.readImmutableArtifact;
        context.readImmutableArtifact = (commit, path) =>
          commit === nativeCommit && path === packet.sourcePath
            ? packet.sourceBytes
            : reader(commit, path);
        return packet;
      },
    },
  );
  assert.equal(decision.evidenceTriggered, true);
  assert.equal(decision.engineComparison.complete, false);
  assert.match(decision.engineComparison.reason, /lacks immutable records/u);
  assert.equal(decision.triggered, true);
  assert.equal(nativeGateExitCode(decision), 1);
});

void test("does not let packet callers inject production trust or artifact readers", () => {
  const root = mkdtempSync(join(tmpdir(), "sytui-p4-06-packet-"));
  roots.push(root);
  const packetPath = join(root, "packet.json");
  writeFileSync(
    packetPath,
    `${JSON.stringify({
      packetSource: {
        commit: "a".repeat(40),
        path: "orchestration/P4-06/payload.json",
        payloadHash: hash("{}"),
        sha256: hash("{}"),
      },
    })}\n`,
    { mode: 0o600 },
  );
  assert.equal(
    loadControlledComparisonPacket(packetPath, {
      isCommitReachable: () => true,
      readImmutableArtifact: () => Buffer.from("{}"),
      repoRoot: root,
    }),
    null,
  );
});

void test("authoritative native evaluation rejects caller-shaped trust inputs", () => {
  const context = nativeContext();
  const decision = evaluateNativeTrigger({
    ...context,
    trustedSourceCommit,
    isCommitReachable: context.isCommitReachable,
    readImmutableArtifact: context.readImmutableArtifact,
    engineComparison: { status: "passed", comparisonPerformed: true },
  });
  assert.equal(decision.status, "blocked");
  assert.equal(decision.triggered, false);
  assert.match(decision.reasons[0], /production prerequisite loader/u);
  assert.equal(nativeGateExitCode(decision), 1);
});

void test("production loader returns an opaque decision context and rejects a rotated anchor", () => {
  const controlRoot = mkdtempSync(join(tmpdir(), "sytui-p4-06-production-"));
  const repoRoot = mkdtempSync(join(tmpdir(), "sytui-p4-06-repo-"));
  roots.push(controlRoot, repoRoot);
  const previousAnchor = process.env.SYTUI_TRUSTED_SOURCE_COMMIT;
  process.env.SYTUI_TRUSTED_SOURCE_COMMIT = "0".repeat(40);
  try {
    const input = loadProductionEvaluationInput({ controlRoot, repoRoot });
    assert.ok(input);
    const decision = evaluateNativeTrigger(input);
    assert.equal(decision.status, "blocked");
    assert.equal(nativeGateExitCode(decision), 1);
    assert.equal(decision.prerequisites.immutableAuthorization.verified, false);
  } finally {
    if (previousAnchor === undefined) delete process.env.SYTUI_TRUSTED_SOURCE_COMMIT;
    else process.env.SYTUI_TRUSTED_SOURCE_COMMIT = previousAnchor;
  }
});

void test("production loader rejects a test-signed packet without changing root trust", () => {
  const productionFixture = productionNativeFixture();
  const previousAnchor = process.env.SYTUI_TRUSTED_SOURCE_COMMIT;
  process.env.SYTUI_TRUSTED_SOURCE_COMMIT = productionFixture.trustedSourceCommit;
  try {
    const input = loadProductionEvaluationInput({
      comparisonPacketPath: productionFixture.packetPath,
      controlRoot: productionFixture.controlRoot,
      repoRoot: productionFixture.repoRoot,
    });
    assert.ok(input);
    const decision = evaluateNativeTrigger(input);
    assert.equal(decision.triggerEvidence.status, "met");
    assert.equal(decision.comparison.status, "blocked");
    assert.equal(decision.engineComparison.complete, false);
    assert.match(decision.engineComparison.reason, /source is unavailable|signature|immutable/u);
    assert.equal(decision.promotion.candidateAccepted, false);
    assert.equal(nativeGateExitCode(decision), 1);
  } finally {
    if (previousAnchor === undefined) delete process.env.SYTUI_TRUSTED_SOURCE_COMMIT;
    else process.env.SYTUI_TRUSTED_SOURCE_COMMIT = previousAnchor;
  }
});

void test("rejects a shape-only engine packet with caller-supplied hashes", () => {
  const context = nativeContext();
  const packet = {
    schemaVersion: 1,
    ticket: "P4-06",
    status: "passed",
    comparisonPerformed: true,
    identicalInputs: {
      semanticHash: context.p405Equivalence.semanticHash,
      semanticInputsHash: context.p405Equivalence.semanticInputsHash,
      profileId: context.p405Equivalence.profileId,
      routeHash: context.p405Equivalence.routeHash,
    },
    engines: [
      {
        id: "typescript-reference",
        role: "reference",
        status: "passed",
        semanticHash: context.p405Equivalence.semanticHash,
        semanticInputsHash: context.p405Equivalence.semanticInputsHash,
        profileId: context.p405Equivalence.profileId,
        routeHash: context.p405Equivalence.routeHash,
        outputHash: "1".repeat(64),
      },
      {
        id: "rust-node-api",
        role: "candidate",
        status: "passed",
        semanticHash: context.p405Equivalence.semanticHash,
        semanticInputsHash: context.p405Equivalence.semanticInputsHash,
        profileId: context.p405Equivalence.profileId,
        routeHash: context.p405Equivalence.routeHash,
        outputHash: "2".repeat(64),
      },
      {
        id: "rust-wasm",
        role: "candidate",
        status: "passed",
        semanticHash: context.p405Equivalence.semanticHash,
        semanticInputsHash: context.p405Equivalence.semanticInputsHash,
        profileId: context.p405Equivalence.profileId,
        routeHash: context.p405Equivalence.routeHash,
        outputHash: "3".repeat(64),
      },
    ],
    fallback: { status: "passed", artifactHash: "4".repeat(64), retainedPath: "typescript" },
    conformance: { status: "passed", artifactHash: "5".repeat(64), mismatches: 0, vectors: 1 },
  };
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50, context), nativeTriggerRun("second", 122, 50, context)],
    () => {},
    { engineComparison: packet },
  );
  assert.equal(decision.evidenceTriggered, true);
  assert.equal(decision.engineComparison.valid, false);
  assert.equal(decision.triggered, true);
  assert.match(decision.engineComparison.reason, /immutably bound/u);
});

void test("requires closed P4-04 resource counters", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    (context) => {
      context.p404Evidence.resources.value = null;
    },
  );
  assert.equal(decision.prerequisites.p404Resources, false);
  assert.equal(decision.triggered, false);
});

void test("requires event-loop and coalesced-work resource counters", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    (context) => {
      delete context.p404Evidence.resources.value.records[0].eventLoopUtilizationMicros;
    },
  );
  assert.equal(decision.prerequisites.p404Resources, false);
  assert.equal(decision.triggered, false);
});

void test("rejects a one-sample P4-04 trigger record", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    (context) => {
      context.p404.records[3].samplesMicros = [1_000];
      context.p404.records[3].result.samples = 1;
      context.p404.records[3].result.p50Micros = 1_000;
      context.p404.records[3].result.p95Micros = 1_000;
      context.p404.records[3].result.p99Micros = 1_000;
      context.p404.records[3].result.maxMicros = 1_000;
    },
  );
  assert.equal(decision.prerequisites.p404Manifest, false);
  assert.equal(decision.triggered, false);
});

void test("rejects P4-04 reruns whose P4-05 identity changed", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    (context) => {
      context.p404.reruns[0].provenance.semanticInputsHash = "f".repeat(64);
    },
  );
  assert.equal(decision.runs[0].provenance.valid, false);
  assert.equal(decision.triggered, false);
});

void test("binds reruns to separate accepted P4-04 and P4-05 commits", () => {
  const context = nativeContext();
  assert.notEqual(context.p404ImplementationCommit, context.p405ImplementationCommit);
  const first = nativeTriggerRun("first", 121, 50, context);
  first.provenance.p405ImplementationCommit = context.p404ImplementationCommit;
  refreshNativeRunDigests(first);
  const decision = nativeDecision([first, nativeTriggerRun("second", 122, 50, context)], () => {});
  assert.equal(decision.runs[0].provenance.valid, false);
  assert.equal(decision.runs[1].provenance.valid, true);
  assert.equal(decision.triggered, false);
});

void test("rejects reruns that omit the accepted P4-05 implementation commit", () => {
  const context = nativeContext();
  const first = nativeTriggerRun("first", 121, 50, context);
  delete first.provenance.p405ImplementationCommit;
  refreshNativeRunDigests(first);
  const decision = nativeDecision([first, nativeTriggerRun("second", 122, 50, context)]);
  assert.equal(decision.runs[0].schemaValid, false);
  assert.equal(decision.triggered, false);
});

void test("rejects reruns that claim a dedicated gate absent from the manifest", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    (context) => {
      context.p404Evidence.manifest.value.environments[0].dedicatedHost = false;
    },
  );
  assert.equal(decision.runs[0].environmentFlagsMatch, false);
  assert.equal(decision.runs[0].pinnedEnvironment, false);
  assert.equal(decision.triggered, false);
});

void test("rejects symbolic trust refs without a 40-hex source anchor", () => {
  const context = nativeContext();
  context.trustedSourceCommit = null;
  context.trustedSourceRef = "symbolic-ref-must-not-authorize";
  context.p404.reruns = [
    nativeTriggerRun("first", 121, 50, context),
    nativeTriggerRun("second", 122, 50, context),
  ];
  const decision = evaluateNativeTriggerForTest(context);
  assert.equal(decision.prerequisites.immutableAuthorization.verified, false);
  assert.equal(decision.triggered, false);
});

void test("rejects bulk CPU from a non-violating mixed workload", () => {
  const context = nativeContext();
  const mixedRun = (runId) => ({
    ...nativeTriggerRun(runId, 121, 90, context),
    records: [
      {
        ...nativeTriggerRun(`${runId}-non-violating`, 120, 90, context).records[0],
      },
      {
        ...nativeTriggerRun(`${runId}-violating`, 121, 90, context).records[0],
        eligiblePhaseCpuMicros: undefined,
      },
    ],
  });
  const decision = nativeDecision([mixedRun("first"), mixedRun("second")]);
  assert.equal(decision.triggered, false);
  assert.equal(decision.runs[0].violatingWorkloadId, "W03");
  assert.equal(decision.runs[0].stableBulkCpuQualified, false);
});

void test("rejects run-level CPU when the violating workload has no CPU evidence", () => {
  const context = nativeContext();
  const run = (runId) => ({
    ...nativeTriggerRun(runId, 121, 90, context),
    records: [
      {
        hardBudgetMicros: 100,
        p95Micros: 121,
        workloadId: "W01",
      },
    ],
  });
  const decision = nativeDecision([
    { ...run("first"), stableBulkCpu: true, stableBulkCpuPercent: 90 },
    { ...run("second"), stableBulkCpu: true, stableBulkCpuPercent: 90 },
  ]);
  assert.equal(decision.triggered, false);
  assert.equal(decision.runs[0].stableBulkCpuPercent, null);
  assert.equal(decision.runs[1].stableBulkCpuQualified, false);
});

void test("requires both reruns to share the pinned environment identity", () => {
  const first = nativeTriggerRun("first", 121, 50);
  const second = {
    ...nativeTriggerRun("second", 121, 50),
    environmentId: "linux-x64-other-dedicated",
  };
  const decision = nativeDecision([first, second]);
  assert.equal(decision.triggered, false);
  assert.match(decision.reasons.join("\n"), /same pinned environment identity/u);
});

void test("rejects forged reruns with a non-digest manifest hash", () => {
  const context = nativeContext();
  context.p404.manifestHash = "invented";
  context.p404Evidence.results.value = context.p404;
  const decision = evaluateNativeTriggerForTest({ ...context, p404: context.p404 });
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.p404Manifest, false);
});

void test("rejects a forged artifact and replacement receipt over immutable sources", () => {
  const context = nativeContext();
  context.p404.reruns = [
    nativeTriggerRun("first", 121, 50, context),
    nativeTriggerRun("second", 122, 50, context),
  ];
  context.p404Evidence.results.value = context.p404;
  context.p404Evidence.results.sha256 = hash(nativeJson(context.p404));
  const replacement = { ...context.p404Evidence.receipt.value };
  replacement.artifactDigests = {
    ...replacement.artifactDigests,
    "W00-W11-results.json": "f".repeat(64),
  };
  context.p404Evidence.receipt.value = replacement;
  context.p404Evidence.receipt.sha256 = hash(nativeJson(replacement));
  const decision = evaluateNativeTriggerForTest(context);
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.receiptChecks.p404Immutable, false);
});

void test("rejects cloned measurements with a new run ID", () => {
  const first = nativeTriggerRun("first", 121, 50);
  const clone = { ...first, runId: "second" };
  const decision = nativeDecision([first, clone]);
  assert.equal(decision.triggered, false);
  assert.match(decision.reasons.join("\n"), /execution identity|content identity/u);
});

void test("requires the exact pinned manifest hash on every rerun", () => {
  const first = nativeTriggerRun("first", 121, 50);
  const second = { ...nativeTriggerRun("second", 122, 50), manifestHash: "f".repeat(64) };
  const decision = nativeDecision([first, second]);
  assert.equal(decision.triggered, false);
  assert.match(decision.reasons.join("\n"), /immutable provenance|pinned environment/u);
});

void test("recomputes budget misses instead of accepting an explicit override", () => {
  const run = nativeTriggerRun("first", 121, 50);
  run.records[0].hardBudgetMissPercent = 90;
  const decision = nativeDecision([run, nativeTriggerRun("second", 122, 50)]);
  assert.equal(decision.triggered, false);
  assert.match(decision.reasons.join("\n"), /immutable provenance|pinned environment/u);
});

void test("rejects a rerun that forges the canonical hard budget", () => {
  const first = nativeTriggerRun("first", 121, 50);
  first.records[0].hardBudgetMicros = 1;
  const decision = nativeDecision([first, nativeTriggerRun("second", 121, 50)]);
  assert.equal(decision.triggered, false);
  assert.equal(decision.runs[0].hardBudgetMissPercent, null);
});

void test("rejects mixed-budget reruns instead of selecting a caller budget", () => {
  const second = nativeTriggerRun("second", 121, 50);
  second.records[0].hardBudgetMicros = 17_000;
  const decision = nativeDecision([nativeTriggerRun("first", 121, 50), second]);
  assert.equal(decision.triggered, false);
  assert.match(decision.reasons.join("\n"), /same pinned environment identity|hard-budget/u);
});

void test("rejects direct stable-CPU assertions without raw eligible phase evidence", () => {
  const run = nativeTriggerRun("first", 121, 50);
  run.records[0] = {
    hardBudgetMicros: 16_000,
    metric: "p95",
    p95Micros: 19_360,
    stableBulkCpu: true,
    stableBulkCpuPercent: 99,
    variant: "100k-fixed-and-variable-virtualized-rows",
    workloadId: "W03",
  };
  const decision = nativeDecision([run, nativeTriggerRun("second", 121, 50)]);
  assert.equal(decision.triggered, false);
  assert.equal(decision.runs[0].stableBulkCpuPercent, null);
});

void test("rejects waiting-heavy violating p95 despite high eligible elapsed time", () => {
  const first = nativeTriggerRun("first", 121, 50);
  const second = nativeTriggerRun("second", 122, 50);
  for (const run of [first, second]) {
    run.records[0].eligiblePhaseTimingMicros = run.records[0].p95Micros;
    run.records[0].phaseSamples = run.records[0].phaseSamples.map((sample) => ({
      ...sample,
      phases: { interaction: sample.elapsedMicros * 0.9 },
      phaseCpuMicros: {
        adapter: 0,
        admission: 0,
        composition: 0,
        interaction: sample.cpuMicros * 0.1,
        layout: 0,
        unicode: 0,
      },
    }));
    refreshNativeRunDigests(run);
  }
  const decision = nativeDecision([first, second]);
  assert.equal(decision.runs[0].stableBulkCpuPercent, 10);
  assert.equal(decision.runs[0].violations[0].rawEligiblePhaseCpuMicros, 1_936);
  assert.equal(decision.runs[0].stableBulkCpuQualified, false);
  assert.equal(decision.triggered, false);
});

void test("uses end-to-end p95 as the stable CPU denominator", () => {
  const reruns = [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)];
  for (const run of reruns) {
    run.records[0].phaseSamples = run.records[0].phaseSamples.map((sample) => ({
      ...sample,
      cpuMicros: 1_000,
      phases: { interaction: sample.elapsedMicros * 0.9 },
      phaseCpuMicros: {
        adapter: 0,
        admission: 0,
        composition: 0,
        interaction: 1_000,
        layout: 0,
        unicode: 0,
      },
    }));
    refreshNativeRunDigests(run);
  }
  const decision = nativeDecision(reruns);
  assert.ok(decision.runs[0].stableBulkCpuPercent < 10);
  assert.equal(decision.runs[0].stableBulkCpuQualified, false);
  assert.equal(decision.triggered, false);
});

void test("rejects per-phase CPU attribution above frame-kernel CPU", () => {
  const context = nativeContext();
  const reruns = [
    nativeTriggerRun("first", 121, 50, context),
    nativeTriggerRun("second", 122, 50, context),
  ];
  for (const run of reruns) {
    run.records[0].phaseSamples = run.records[0].phaseSamples.map((sample) => ({
      ...sample,
      phaseCpuMicros: { ...sample.phaseCpuMicros, interaction: sample.cpuMicros + 1 },
    }));
    refreshNativeRunDigests(run);
  }
  const decision = nativeDecision(reruns);
  assert.equal(decision.runs[0].schemaValid, true);
  assert.equal(decision.runs[0].stableBulkCpuPercent, null);
  assert.equal(decision.triggered, false);
});

void test("requires stable bulk CPU across reruns within the declared bound", () => {
  const first = nativeTriggerRun("first", 121, 50);
  const second = nativeTriggerRun("second", 122, 60);
  const decision = nativeDecision([first, second]);
  assert.equal(decision.runs[0].stableBulkCpuQualified, true);
  assert.equal(decision.runs[1].stableBulkCpuQualified, true);
  assert.equal(decision.triggered, false);
  assert.match(decision.reasons.join("\n"), /varies by more than 5 percentage points/u);
});

void test("rejects stale P4-05 value evidence even when reruns qualify", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 121, 50)],
    (context) => {
      context.p405.admitDirtyWork = false;
    },
  );
  assert.equal(decision.triggered, false);
  assert.match(decision.reasons.join("\n"), /ordinary-optimization evidence/u);
});

void test("requires exactly one million generated equivalence transitions", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    (context) => {
      context.p405Evidence.equivalence.value.generated.transitions = 999_999;
    },
  );
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.receiptChecks.p405Equivalence, false);
});

void test("requires typed common and sparse workload evidence", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    (context) => {
      context.p405.common = [];
      context.p405.sparse = [{ workloadId: "W03" }];
    },
  );
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.receiptChecks.p405Value, false);
});

void test("recomputes P4-05 aggregate wins and regressions", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    (context) => {
      context.p405.sparseWinPercent = 99;
    },
  );
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.receiptChecks.p405Value, false);
});

void test("requires admitted sparse workloads, not merely threshold-shaped values", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    (context) => {
      context.p405.sparse[0].admitted = false;
    },
  );
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.receiptChecks.p405Value, false);
});

void test("rejects common p95 or memory regressions above ten percent", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    (context) => {
      context.p405.common[0].p95RegressionPercent = 11;
      context.p405.common[0].memoryRegressionPercent = 11;
      context.p405.maxP95RegressionPercent = 11;
      context.p405.maxMemoryRegressionPercent = 11;
    },
  );
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.receiptChecks.p405Value, false);
});

void test("rejects common evidence outside the declared benchmark workload set", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    (context) => {
      context.p405.common[0].workloadId = "common-forged";
    },
  );
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.receiptChecks.p405Value, false);
});

void test("requires the fixed corpus identity and clean-versus-dirty hashes", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    (context) => {
      context.p405Evidence.equivalence.value.corpus.transitions = 15;
      context.p405Evidence.equivalence.value.corpus.cleanHash = "f".repeat(64);
      context.p405Evidence.equivalence.value.corpus.dirtyHash = "f".repeat(64);
    },
  );
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.receiptChecks.p405Equivalence, false);
});

void test("rejects a self-declared corrupted spec manifest digest", () => {
  const context = nativeContext();
  context.specEvidence.value.manifestDigest = "f".repeat(64);
  const decision = evaluateNativeTriggerForTest(context);
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.spec, false);
});

void test("rejects a self-consistent but untrusted closed spec revision", () => {
  const context = nativeContext();
  const forged = { ...context.specEvidence.value, semanticHash: "f".repeat(64) };
  const unsigned = { ...forged };
  delete unsigned.manifestDigest;
  forged.manifestDigest = hash(canonical(unsigned));
  context.specEvidence.value = forged;
  const decision = evaluateNativeTriggerForTest(context);
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.spec, false);
});

void test("rejects P0-02 when its accepted ticket is not on the immutable chain", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    (context) => {
      context.specTicket.implementationCommit = "f".repeat(40);
    },
  );
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.receiptChecks.p002Immutable, false);
});

void test("rejects source commits that are unreachable from the pinned trust anchor", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 122, 50)],
    (context) => {
      context.isCommitReachable = () => false;
    },
  );
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.receiptChecks.p404Immutable, false);
  assert.equal(decision.prerequisites.receiptChecks.p002Immutable, false);
});

void test("rejects duplicate rerun IDs and provenance mismatches", () => {
  const first = nativeTriggerRun("same", 121, 50);
  const second = nativeTriggerRun("same", 121, 50);
  const decision = nativeDecision([first, second]);
  assert.equal(decision.triggered, false);
  assert.match(decision.reasons.join("\n"), /unique immutable run IDs/u);
});

void test("rejects a stale accepted artifact digest", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 121, 50)],
    (context) => {
      context.p405Evidence.equivalence.sha256 = "f".repeat(64);
    },
  );
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.p405Receipt, false);
});

void test("rejects a P4-05 implementation commit that is not in its accepted ticket", () => {
  const decision = nativeDecision(
    [nativeTriggerRun("first", 121, 50), nativeTriggerRun("second", 121, 50)],
    (context) => {
      context.p405Evidence.equivalence.value.implementationCommit = "f".repeat(40);
    },
  );
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.p405Optimization, false);
});

void test("requires explicit accepted receipt authorization", () => {
  const context = nativeContext();
  context.p404.reruns = [
    nativeTriggerRun("first", 121, 50, context),
    nativeTriggerRun("second", 121, 50, context),
  ];
  context.p404Evidence.results.value = context.p404;
  delete context.ticketAcceptance;
  const decision = evaluateNativeTriggerForTest(context);
  assert.equal(decision.triggered, false);
  assert.equal(decision.prerequisites.p404Receipt, false);
});

void test("registers the P3-09 author and adapter kit focused gate", () => {
  assert.deepEqual(focusedCommand("P3-09"), [
    "npm",
    "--prefix",
    "packages/sytui-testing",
    "run",
    "ticket:p3-09",
  ]);
});

void test("registers the P4-04 dedicated benchmark focused gate", () => {
  assert.deepEqual(focusedCommand("P4-04"), [
    process.execPath,
    "node_modules/vitest/vitest.mjs",
    "run",
    "--root",
    "packages/sytui-testing",
    "--config",
    "vitest.config.ts",
    "test/dedicated-benchmark.test.ts",
  ]);
});

void test("builds a complete deterministic P4-01 route artifact set", () => {
  const lab = loadRouteLab();
  const validated = validateRouteLab(lab);
  const first = buildArtifacts(lab);
  const second = buildArtifacts(lab);
  assert.deepEqual(second, first);

  const matrix = JSON.parse(first["route-profile-matrix.json"]);
  assert.equal(matrix.summary.totalCells, 24);
  assert.equal(matrix.summary.unsupportedCells, 23);
  assert.equal(matrix.summary.supportedCells, 1);
  assert.equal(matrix.summary.physicalRouteClaims, 0);
  assert.equal(matrix.cells.length, validated.cells.length);
  for (const cell of matrix.cells) {
    assert.equal(typeof cell.evidence.source, "string");
    assert.equal(typeof cell.nextCommand, "string");
    if (cell.status === "unsupported") {
      assert.equal(cell.evidence.routeObserved, false);
      assert.equal(typeof cell.reason, "string");
    }
  }

  assert.match(first["terminal-version-inventory.md"], /## Other hosts/);
  assert.match(first["terminal-version-inventory.md"], /## Runtime/);
  assert.match(first["unsupported-cells.md"], /evidence source/);
});

void test("rejects inventory PTY claims without route evidence", () => {
  const lab = loadRouteLab();
  lab.inventory.host.ptyObserved = true;
  assert.throws(() => validateRouteLab(lab), /PTY evidence requires route evidence/);
});

void test("requires provenance when an unsupported cell supplies evidence", () => {
  const lab = loadRouteLab();
  const cell = lab.cases.cells.find((candidate) => candidate.id === "direct-kitty");
  assert.ok(cell);
  cell.evidence = { routeObserved: false };
  assert.throws(() => validateRouteLab(lab), /evidence kind/);
});

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function fixture({
  malformed = false,
  stale = false,
  worktree,
  branch = "agent/test",
  includeP002 = false,
  includeP003 = false,
  includeP004 = false,
  includeP005 = false,
  includeP006 = false,
  includeP007 = false,
  includeP008 = false,
  includeP101 = false,
  includeP102 = false,
  includeP103 = false,
  includeP104 = false,
  includeP105 = false,
  includeP106 = false,
  includeP402 = false,
  p002Artifact = "spec/sytui/manifest.json",
  p003ArtifactRoot,
} = {}) {
  const root = mkdtempSync(join(tmpdir(), "sytui-ticket-runner-"));
  roots.push(root);
  const repository = worktree ?? join(root, "repo");
  const controlRoot = join(root, "control");
  const docs = join(root, "docs");
  mkdirSync(repository, { recursive: true });
  mkdirSync(controlRoot, { recursive: true });
  mkdirSync(docs, { recursive: true });
  const tech = "tech\n";
  const agents = "agents\n";
  const plan = `#### P0-00 - Bootstrap\n\n- \`source\`: \`scripts/sytui/**\`\n- \`artifacts\`: \`bootstrap.json\`\n\n#### P0-01 - Runner\n\n- \`source\`: root workspace manifests/scripts; \`scripts/sytui/**\`\n- \`artifacts\`: \`runner-contract.json\`\n\n#### P0-02 - Spec\n\n- \`source\`: \`spec/sytui/**\`; \`packages/sytui-spec/**\`\n- \`artifacts\`: \`${p002Artifact}\`\n\n#### P0-03 - Schemas\n\n- \`source\`: \`packages/sytui-spec/**\`; schema and vector fixtures\n- \`artifacts\`: \`closed-schema-report.json\`\n\n#### P0-04 - Admission\n\n- \`source\`: \`packages/sytui-spec/**\`; \`packages/sytui-core/**\`\n- \`artifacts\`: \`validator-matrix.json\`\n\n#### P0-05 - Scenario runner\n\n- \`source\`: \`packages/sytui-testing/**\`\n- \`artifacts\`: \`scenario-format.json\`; \`runner-report.md\`; \`golden-diffs/\`\n\n#### P0-06 - Memory host\n\n- \`source\`: \`packages/sytui-core/**\`; memory-host and fault-writer tests\n- \`artifacts\`: \`memory-host-traces.json\`; \`fault-injection-matrix.md\`; \`recovery-vectors.json\`\n\n#### P0-07 - Localization\n\n- \`source\`: \`packages/sytui-testing/**\`; \`scripts/sytui/**\`; \`benchmarks/sytui/**\`\n- \`artifacts\`: \`localization-matrix.json\`; \`defect-register.md\`; \`thirty-defect-report.md\`\n\n#### P0-08 - Quality\n\n- \`source\`: package manifests, nested lint configs, notices, SBOM/check scripts, policy/error runners, and package tests\n- \`artifacts\`: \`attribution-report.json\`; \`package-check-report.md\`; \`offline-install-report.md\`; \`strict-gate-report.json\`; \`suppression-audit.md\`\n\n#### P1-01 - Scene admission\n\n- \`source\`: \`packages/sytui-spec/**\`; \`packages/sytui-core/**\`; admission tests\n- \`artifacts\`: \`admission-vectors.json\`; \`generation-rejection-report.md\`; \`value-boundary-report.md\`\n`;
  const planWithP102 = `${plan}\n\n#### P1-02 - Lifecycle\n\n- \`source\`: \`packages/sytui-core/**\`; lifecycle and scheduler tests\n- \`artifacts\`: \`lifecycle-traces.json\`; \`queue-policy-report.md\`; \`cancellation-vectors.json\`\n`;
  const planWithP103 = `${planWithP102}\n\n#### P1-03 - Layout\n\n- \`source\`: \`packages/sytui-core/**\`; layout vectors and solver tests\n- \`artifacts\`: \`layout-vectors.json\`; \`quantization-proof.md\`; \`narrow-width-report.md\`\n`;
  const planWithP104 = `${planWithP103}\n\n#### P1-04 - Unicode\n\n- \`source\`: \`packages/sytui-core/**\`; pinned Unicode data and Unicode fixtures\n- \`artifacts\`: \`unicode-profile.json\`; \`width-vectors.json\`; \`span-ownership-report.md\`\n`;
  const planWithP105 = `${planWithP104}\n\n#### P1-05 - CellFrame\n\n- \`source\`: \`packages/sytui-core/**\`; frame and composition tests\n- \`artifacts\`: \`cellframe-schema.json\`; \`composition-vectors.json\`; \`frame-hash-report.md\`\n`;
  const planWithP106 = `${planWithP105}\n\n#### P1-06 - StyleIR\n\n- \`source\`: \`packages/sytui-core/**\`; \`packages/sytui-jsx/**\`; style and theme tests\n- \`artifacts\`: \`style-ir-schema.json\`; \`utility-grammar.md\`; \`theme-vectors.json\`\n`;
  const planWithP402 = `${planWithP106}\n\n#### P4-02 - Tier B-D release lab\n\n- \`source\`: \`scripts/sytui/**\`; \`benchmarks/sytui/**\`\n- \`artifacts\`: \`tier-bcd-report.json\`; \`witness-lock.json\`; \`release-lab-matrix.md\`; \`scheduled-failure-log.json\`\n`;
  writeFileSync(join(docs, "TECH.md"), tech);
  writeFileSync(join(docs, "AGENTS.md"), agents);
  const planDocument = includeP402 ? planWithP402 : planWithP106;
  writeFileSync(join(docs, "PLAN.md"), planDocument);
  const document = (file, content, changed = false) => ({
    path: join(docs, file),
    sha256: changed ? hash(`${content}stale`) : hash(content),
  });
  const authority = {
    documents: {
      plan: document("PLAN.md", planDocument),
      sytuiAgents: document("AGENTS.md", agents),
      tech: document("TECH.md", tech, stale),
    },
  };
  writeJson(join(controlRoot, "authority.json"), authority);
  writeJson(join(controlRoot, "baseline.json"), { schemaVersion: 1 });
  const participantSchema = {
    additionalProperties: false,
    properties: {
      effort: { type: "string" },
      model: { type: "string" },
      owner: { type: "string" },
    },
    type: "object",
  };
  const ticketAuthoritySchema = {
    additionalProperties: false,
    properties: {
      agentsSha256: { type: "string" },
      branch: { type: "string" },
      planSha256: { type: "string" },
      reason: { type: "string" },
      repairCommit: { type: "string" },
      repairOf: { type: "string" },
      task: { type: "string" },
      techSha256: { type: "string" },
    },
    type: "object",
  };
  const ticketSchema = {
    additionalProperties: false,
    properties: {
      allowedScopes: { items: { type: "string" }, minItems: 1, type: "array" },
      authority: ticketAuthoritySchema,
      backup: { ...participantSchema, type: ["object", "null"] },
      baseCommit: { type: ["string", "null"] },
      branch: { type: "string" },
      coordinatorPrerequisiteCommits: { items: { type: "string" }, type: "array" },
      gate: {
        enum: [
          "accepted",
          "blocked",
          "failed",
          "in-progress",
          "in_progress",
          "not-run",
          "passed",
          "pending",
          "reserved",
          "review",
          "reverted",
          "running",
        ],
        type: "string",
      },
      handoff: { type: ["string", "null"] },
      implementationCommit: { type: "string" },
      leaseUntil: { type: ["string", "null"] },
      nextAction: { type: "string" },
      owner: { type: ["string", "null"] },
      phase: { pattern: "^P[0-5]$", type: "string" },
      prerequisiteArtifacts: { items: { type: "string" }, type: "array" },
      priorAcceptance: {
        additionalProperties: false,
        properties: { gate: { type: "string" }, reason: { type: "string" } },
        type: "object",
      },
      priorBlocker: {
        additionalProperties: false,
        properties: {
          gate: { type: "string" },
          implementationCommit: { type: "string" },
          nextCommand: { type: "string" },
          reason: { type: "string" },
          state: { type: "string" },
        },
        type: "object",
      },
      priorImplementationCommit: { type: "string" },
      primary: { ...participantSchema, type: ["object", "null"] },
      publication: { type: "string" },
      reason: { type: "string" },
      repositoryArtifactRoot: { minLength: 1, type: "string" },
      reviewer: { ...participantSchema, type: ["object", "null"] },
      runnerRepairPaths: { items: { type: "string" }, type: "array" },
      state: {
        enum: ["accepted", "blocked", "in_progress", "planned", "reserved", "reverted", "review"],
        type: "string",
      },
      ticket: { pattern: "^P[0-5]-[0-9]{2}$", type: "string" },
      title: { minLength: 1, type: "string" },
      worktree: { type: ["string", "null"] },
    },
    required: [
      "ticket",
      "state",
      "phase",
      "title",
      "owner",
      "primary",
      "backup",
      "reviewer",
      "baseCommit",
      "worktree",
      "leaseUntil",
      "authority",
      "prerequisiteArtifacts",
      "allowedScopes",
      "gate",
      "handoff",
    ],
    type: "object",
  };
  writeJson(join(controlRoot, "register-schema.json"), {
    $id: "https://sytui.local/test/register.schema.json",
    $schema: "https://json-schema.org/draft/2020-12/schema",
    additionalProperties: false,
    properties: {
      authority: { minLength: 1, type: "string" },
      baseline: { minLength: 1, type: "string" },
      controlId: { minLength: 1, type: "string" },
      registerSchema: { minLength: 1, type: "string" },
      schemaVersion: { const: 1 },
      tickets: { items: ticketSchema, minItems: 1, type: "array" },
    },
    required: ["schemaVersion", "controlId", "authority", "baseline", "registerSchema", "tickets"],
    type: "object",
  });
  const common = {
    allowedScopes: ["B"],
    authority: {
      agentsSha256: authority.documents.sytuiAgents.sha256,
      branch,
      planSha256: authority.documents.plan.sha256,
      techSha256: authority.documents.tech.sha256,
    },
    backup: null,
    baseCommit,
    gate: "accepted",
    handoff: null,
    implementationCommit: baseCommit,
    leaseUntil: "2030-01-01T00:00:00Z",
    owner: "worker",
    phase: "P0",
    primary: null,
    prerequisiteArtifacts: [],
    reviewer: null,
    state: "accepted",
    title: "Bootstrap",
    worktree: repository,
  };
  const p000 = { ...common, ticket: "P0-00" };
  const hasP103 = includeP103 || includeP104 || includeP105 || includeP106;
  const hasP104 = includeP104 || includeP105 || includeP106;
  const hasP106 = includeP106;
  const hasP105 = includeP105 || includeP106;
  const hasP102 = includeP102 || hasP103;
  const hasP101 = includeP101 || hasP102;
  const hasP004 = includeP004 || includeP005 || hasP101;
  const hasP003 = includeP003 || hasP004;
  const hasP002 = includeP002 || hasP003;
  const hasP007 = includeP007 || includeP008 || hasP101;
  const hasP006 = includeP006 || hasP007;
  const p001 = {
    ...common,
    authority: { ...common.authority, branch },
    gate: hasP002 ? "accepted" : "in_progress",
    handoff: hasP002 ? "P0-02" : null,
    prerequisiteArtifacts: ["P0-00"],
    state: hasP002 ? "accepted" : "in_progress",
    ticket: "P0-01",
    title: "Runner",
  };
  const p002 = {
    ...common,
    authority: { ...common.authority, branch },
    gate: hasP003 ? "accepted" : "in_progress",
    handoff: hasP003 ? "P0-03" : null,
    prerequisiteArtifacts: ["P0-01"],
    state: hasP003 ? "accepted" : "in_progress",
    ticket: "P0-02",
    title: "Spec",
  };
  const p003 = {
    ...common,
    allowedScopes: ["C", "K"],
    authority: { ...common.authority, branch },
    gate: hasP004 ? "accepted" : "in_progress",
    handoff: hasP004 ? "P0-04" : null,
    prerequisiteArtifacts: ["P0-02"],
    state: hasP004 ? "accepted" : "in_progress",
    ticket: "P0-03",
    title: "Schemas",
    ...(p003ArtifactRoot === undefined ? {} : { repositoryArtifactRoot: p003ArtifactRoot }),
  };
  const p004 = {
    ...common,
    allowedScopes: ["C", "D"],
    authority: { ...common.authority, branch },
    gate: includeP005 || hasP101 ? "accepted" : "in_progress",
    handoff: includeP005 || hasP101 ? "P0-05" : null,
    prerequisiteArtifacts: ["P0-03"],
    state: includeP005 || hasP101 ? "accepted" : "in_progress",
    ticket: "P0-04",
    title: "Admission",
  };
  const p005 = {
    ...common,
    allowedScopes: ["C", "G"],
    authority: { ...common.authority, branch },
    gate: hasP006 ? "accepted" : "in_progress",
    handoff: hasP006 ? "P0-06" : null,
    prerequisiteArtifacts: ["P0-04"],
    state: hasP006 ? "accepted" : "in_progress",
    ticket: "P0-05",
    title: "Scenario runner",
  };
  const p006 = {
    ...common,
    allowedScopes: ["D", "G"],
    authority: { ...common.authority, branch },
    gate: hasP007 ? "accepted" : "in_progress",
    handoff: hasP007 ? "P0-07" : null,
    prerequisiteArtifacts: ["P0-05"],
    state: hasP007 ? "accepted" : "in_progress",
    ticket: "P0-06",
    title: "Memory host",
  };
  const p007 = {
    ...common,
    allowedScopes: ["G", "K"],
    authority: { ...common.authority, branch },
    gate: includeP008 || hasP101 ? "accepted" : "in_progress",
    handoff: includeP008 || hasP101 ? "P0-08" : null,
    prerequisiteArtifacts: ["P0-06"],
    state: includeP008 || hasP101 ? "accepted" : "in_progress",
    ticket: "P0-07",
    title: "Localization",
  };
  const p008 = {
    ...common,
    allowedScopes: ["B", "K", "L"],
    authority: { ...common.authority, branch },
    gate: hasP101 ? "accepted" : "in_progress",
    handoff: hasP101 ? "P1-01" : null,
    prerequisiteArtifacts: ["P0-07"],
    state: hasP101 ? "accepted" : "in_progress",
    ticket: "P0-08",
    title: "Quality",
  };
  const p101 = {
    ...common,
    allowedScopes: ["C", "D"],
    authority: { ...common.authority, branch },
    gate: hasP102 ? "accepted" : "in_progress",
    handoff: hasP102 ? "P1-02" : null,
    phase: "P1",
    prerequisiteArtifacts: ["P0-08"],
    state: hasP102 ? "accepted" : "in_progress",
    ticket: "P1-01",
    title: "Scene admission",
  };
  const p102 = {
    ...common,
    allowedScopes: ["D"],
    authority: { ...common.authority, branch },
    gate: hasP103 ? "accepted" : "in_progress",
    handoff: hasP103 ? "P1-03" : null,
    phase: "P1",
    prerequisiteArtifacts: ["P1-01"],
    state: hasP103 ? "accepted" : "in_progress",
    ticket: "P1-02",
    title: "Lifecycle",
  };
  const p103 = {
    ...common,
    allowedScopes: ["D", "G"],
    authority: { ...common.authority, branch },
    gate: hasP104 ? "accepted" : "in_progress",
    handoff: hasP104 ? "P1-04" : null,
    phase: "P1",
    prerequisiteArtifacts: ["P1-01", "P1-02"],
    state: hasP104 ? "accepted" : "in_progress",
    ticket: "P1-03",
    title: "Layout",
  };
  const p104 = {
    ...common,
    allowedScopes: ["D", "G"],
    authority: { ...common.authority, branch },
    gate: hasP105 ? "accepted" : "in_progress",
    handoff: hasP105 ? "P1-05" : null,
    phase: "P1",
    prerequisiteArtifacts: ["P1-03"],
    state: hasP105 ? "accepted" : "in_progress",
    ticket: "P1-04",
    title: "Unicode",
  };
  const p105 = {
    ...common,
    allowedScopes: ["D", "G"],
    authority: { ...common.authority, branch },
    gate: hasP106 ? "accepted" : "in_progress",
    handoff: hasP106 ? "P1-06" : null,
    phase: "P1",
    prerequisiteArtifacts: ["P1-02", "P1-03", "P1-04"],
    state: hasP106 ? "accepted" : "in_progress",
    ticket: "P1-05",
    title: "CellFrame",
  };
  const p106 = {
    ...common,
    allowedScopes: ["D", "E"],
    authority: { ...common.authority, branch },
    gate: "in_progress",
    handoff: null,
    phase: "P1",
    prerequisiteArtifacts: ["P1-01", "P1-03", "P1-05"],
    state: "in_progress",
    ticket: "P1-06",
    title: "StyleIR",
  };
  const p402 = {
    ...common,
    allowedScopes: ["F", "G", "K", "L"],
    authority: { ...common.authority, branch },
    gate: "passed",
    handoff: null,
    phase: "P4",
    state: "accepted",
    ticket: "P4-02",
    title: "Tier B-D release lab",
  };
  const register = {
    authority: "authority.json",
    baseline: "baseline.json",
    controlId: "fixture",
    registerSchema: "register-schema.json",
    schemaVersion: 1,
    tickets: malformed
      ? {}
      : [
          p000,
          p001,
          ...(hasP002 ? [p002] : []),
          ...(hasP003 ? [p003] : []),
          ...(hasP004 ? [p004] : []),
          ...(includeP005 || hasP101 ? [p005] : []),
          ...(hasP006 ? [p006] : []),
          ...(hasP007 ? [p007] : []),
          ...(includeP008 || hasP101 ? [p008] : []),
          ...(hasP101 ? [p101] : []),
          ...(hasP102 ? [p102] : []),
          ...(hasP103 ? [p103] : []),
          ...(includeP104 || includeP105 || includeP106 ? [p104] : []),
          ...(includeP105 || includeP106 ? [p105] : []),
          ...(includeP106 ? [p106] : []),
          ...(includeP402 ? [p402] : []),
        ],
  };
  if (Array.isArray(register.tickets)) {
    const registeredIds = new Set(register.tickets.map((ticket) => ticket.ticket));
    const filteredPlan = planDocument
      .split(/(?=^#### P[0-5]-[0-9]{2} - )/m)
      .filter((packet) => {
        const ticketId = /^#### (P[0-5]-[0-9]{2}) - /m.exec(packet)?.[1];
        return ticketId === undefined || registeredIds.has(ticketId);
      })
      .join("");
    writeFileSync(authority.documents.plan.path, filteredPlan);
    authority.documents.plan.sha256 = hash(filteredPlan);
    for (const ticket of register.tickets) {
      ticket.authority.planSha256 = authority.documents.plan.sha256;
    }
    writeJson(join(controlRoot, "authority.json"), authority);
  }
  writeJson(join(controlRoot, "tickets.json"), register);
  return { branch, controlRoot, root, worktree: repository };
}

function command({ binaryDiff = "", branch, changed = [], worktree }) {
  return (executable, args, cwd) => {
    assert.equal(executable, "git");
    assert.equal(cwd, worktree);
    if (args.join(" ") === "rev-parse --show-toplevel") return worktree;
    if (args.join(" ") === "rev-parse HEAD") return baseCommit;
    if (args.join(" ") === "branch --show-current") return branch;
    if (args.join(" ") === `merge-base HEAD ${baseCommit}`) return baseCommit;
    if (args.join(" ") === `diff --name-only ${baseCommit}`) return changed.join("\n");
    if (args.join(" ") === `diff --binary ${baseCommit}`) return binaryDiff;
    throw new Error(`unexpected git command: ${args.join(" ")}`);
  };
}

function writePassedArtifacts(controlRoot, ticket, artifacts, artifactSources = {}) {
  const directory = join(controlRoot, "artifacts", ticket);
  mkdirSync(directory, { recursive: true });
  const files = {
    "commands.txt": "command\n",
    "diff.txt": "no diff\n",
    "handoff.md": "handoff\n",
    ...artifacts,
  };
  const register = JSON.parse(readFileSync(join(controlRoot, "tickets.json"), "utf8"));
  const registeredTicket = register.tickets.find((candidate) => candidate.ticket === ticket);
  assert.ok(registeredTicket);
  const authority = JSON.parse(readFileSync(join(controlRoot, "authority.json"), "utf8"));
  const plan = readFileSync(authority.documents.plan.path, "utf8");
  const heading = new RegExp(`^#### ${ticket.replace("-", "\\-")} - .+$`, "m").exec(plan);
  assert.ok(heading);
  const packet = plan.slice(heading.index + heading[0].length);
  const artifactLine = /^- `artifacts`: (.+)$/m.exec(packet);
  assert.ok(artifactLine);
  const packetArtifacts = [...artifactLine[1].matchAll(/`([^`]+)`/g)].map((match) => match[1]);
  const entry = {
    authority: Object.fromEntries(
      Object.entries(authority.documents).map(([name, document]) => [
        name === "sytuiAgents" ? "agentsSha256" : `${name}Sha256`,
        document.sha256,
      ]),
    ),
    baseCommit: registeredTicket.baseCommit,
    branch: registeredTicket.authority.branch,
    implementationCommit: registeredTicket.implementationCommit,
    packetArtifacts,
    ticket,
    worktree: registeredTicket.worktree,
  };
  if (ticket === "P0-00") {
    files["bootstrap.json"] = JSON.stringify({
      authority: entry.authority,
      branch: entry.branch,
      head: baseCommit,
      repoRoot: realpathSync(registeredTicket.worktree),
      schemaVersion: 2,
      status: "passed",
      ticket,
    });
  }
  for (const [name, value] of Object.entries(files)) writeFileSync(join(directory, name), value);
  const entryBytes = `${JSON.stringify(entry, null, 2)}\n`;
  writeFileSync(join(directory, "entry.json"), entryBytes);
  const artifactDigests = Object.fromEntries(
    Object.entries({ ...files, "entry.json": entryBytes }).map(([name, value]) => [
      name,
      hash(value),
    ]),
  );
  const result = {
    artifactDigests,
    artifactSources,
    status: "passed",
    ticket,
  };
  if (ticket === "P0-00") {
    result.focused = {
      command: focusedCommand(ticket),
      output: files["bootstrap.json"],
    };
  }
  writeJson(join(directory, "result.json"), result);
}

function writeImmutableSources(controlRoot, ticket, artifacts) {
  const directory = join(controlRoot, "artifacts", ticket);
  const receipt = readFileSync(join(directory, "result.json"));
  const ticketsPath = join(controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const registeredTicket = register.tickets.find((candidate) => candidate.ticket === ticket);
  assert.ok(registeredTicket);
  registeredTicket.coordinatorPrerequisiteCommits = [
    ...new Set([
      ...(registeredTicket.coordinatorPrerequisiteCommits ?? []),
      ...Object.values(artifacts).map((source) => source.commit),
    ]),
  ];
  writeJson(ticketsPath, register);
  writeJson(join(directory, "immutable-sources.json"), {
    artifacts,
    receiptSha256: hash(receipt),
    ticket,
  });
}

function options(fixtureValue, changed = []) {
  return {
    command: command({ ...fixtureValue, changed }),
    controlRoot: fixtureValue.controlRoot,
    now: "2029-01-01T00:00:00Z",
    repoRoot: fixtureValue.worktree,
  };
}

function bootstrapOptions(fixtureValue, changed = []) {
  const authority = JSON.parse(
    readFileSync(join(fixtureValue.controlRoot, "authority.json"), "utf8"),
  );
  const fallback = command({ ...fixtureValue, changed });
  return {
    authorityDocuments: authority.documents,
    command: (executable, args, cwd) => {
      if (args.join(" ") === "rev-parse --show-toplevel") return fixtureValue.worktree;
      if (args.join(" ") === "rev-parse HEAD") return baseCommit;
      return fallback(executable, args, cwd);
    },
    repoRoot: fixtureValue.worktree,
  };
}

function reserveBootstrap(fixtureValue) {
  const ticketsPath = join(fixtureValue.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const bootstrap = register.tickets.find((ticket) => ticket.ticket === "P0-00");
  assert.ok(bootstrap);
  bootstrap.gate = "reserved";
  bootstrap.state = "reserved";
  const runner = register.tickets.find((ticket) => ticket.ticket === "P0-01");
  assert.ok(runner);
  runner.baseCommit = null;
  runner.gate = "not-run";
  runner.owner = null;
  runner.state = "planned";
  runner.worktree = null;
  runner.leaseUntil = null;
  writeJson(ticketsPath, register);
}

function prepareP002Prerequisite(value) {
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const manifest = "spec/sytui/manifest.json";
  const manifestText = "manifest\n";
  const manifestPath = join(value.worktree, manifest);
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, manifestText);
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash(manifestText);
  writeJson(resultPath, result);
}

void test("creates and validates a deterministic schema-v2 bootstrap receipt", () => {
  const value = fixture();
  const receipt = createBootstrapReceipt(bootstrapOptions(value));
  assert.equal(receipt.schemaVersion, 2);
  assert.equal(receipt.ticket, "P0-00");
  assert.equal(receipt.status, "passed");
  assert.equal(receipt.repoRoot, realpathSync(value.worktree));
  assert.equal(receipt.branch, value.branch);
  assert.equal(receipt.head, baseCommit);
  assert.deepEqual(
    receipt.authority,
    Object.fromEntries(
      Object.entries(
        JSON.parse(readFileSync(join(value.controlRoot, "authority.json"), "utf8")).documents,
      ).map(([name, document]) => [
        name === "sytuiAgents" ? "agentsSha256" : `${name}Sha256`,
        document.sha256,
      ]),
    ),
  );
  assert.deepEqual(validateBootstrapReceipt(receipt, bootstrapOptions(value)), receipt);
  assert.deepEqual(
    createBootstrapReceipt(bootstrapOptions(value)),
    createBootstrapReceipt(bootstrapOptions(value)),
  );
});

void test("rejects stale bootstrap proof fields and authority hashes", () => {
  const value = fixture();
  const proofOptions = bootstrapOptions(value);
  const receipt = createBootstrapReceipt(proofOptions);
  for (const [field, replacement] of [
    ["repoRoot", "/wrong"],
    ["branch", "wrong"],
    ["head", "b".repeat(40)],
  ]) {
    assert.throws(
      () => validateBootstrapReceipt({ ...receipt, [field]: replacement }, proofOptions),
      (error) => error instanceof TicketRunnerError && error.code === "GATE",
      field,
    );
  }
  assert.throws(
    () =>
      validateBootstrapReceipt(
        { ...receipt, authority: { ...receipt.authority, planSha256: "f".repeat(64) } },
        proofOptions,
      ),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
  assert.throws(
    () => validateBootstrapReceipt({ ...receipt, schemaVersion: 1 }, proofOptions),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
});

void test("keeps blocked bootstrap tickets out of the receipt path", () => {
  const value = fixture();
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const bootstrap = register.tickets.find((ticket) => ticket.ticket === "P0-00");
  assert.ok(bootstrap);
  bootstrap.gate = "blocked";
  bootstrap.state = "blocked";
  writeJson(ticketsPath, register);
  assert.throws(
    () => runAction("bootstrap", ["--ticket", "P0-00"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
});

void test("emits a schema-v2 P0-00 entry from the bootstrap focused proof", () => {
  const value = fixture();
  reserveBootstrap(value);
  runAction("test", ["--ticket", "P0-00"], {
    ...options(value),
    ...bootstrapOptions(value),
  });
  const directory = join(value.controlRoot, "artifacts", "P0-00");
  const entry = JSON.parse(readFileSync(join(directory, "entry.json"), "utf8"));
  const result = JSON.parse(readFileSync(join(directory, "result.json"), "utf8"));
  const bootstrap = readFileSync(join(directory, "bootstrap.json"), "utf8");
  assert.equal(entry.schemaVersion, 2);
  assert.equal(entry.ticket, "P0-00");
  assert.equal(result.status, "passed");
  assert.equal(bootstrap, result.focused.output);
  assert.equal(result.artifactDigests["bootstrap.json"], hash(bootstrap));
  assert.deepEqual(
    JSON.parse(result.focused.output),
    createBootstrapReceipt(bootstrapOptions(value)),
  );
});

void test("rejects arbitrary or stale P0-00 bootstrap evidence at artifact admission", () => {
  const value = fixture();
  reserveBootstrap(value);
  const proofOptions = { ...options(value), ...bootstrapOptions(value) };
  runAction("test", ["--ticket", "P0-00"], proofOptions);
  const directory = join(value.controlRoot, "artifacts", "P0-00");
  const bootstrapPath = join(directory, "bootstrap.json");
  writeFileSync(bootstrapPath, "arbitrary bootstrap\n");
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-00"], proofOptions),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );

  const receipt = createBootstrapReceipt(bootstrapOptions(value));
  receipt.head = "b".repeat(40);
  writeFileSync(bootstrapPath, JSON.stringify(receipt));
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-00"], proofOptions),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
});

void test("writes the standalone bootstrap proof to bootstrap.json", () => {
  const value = fixture();
  reserveBootstrap(value);
  const proofOptions = { ...options(value), ...bootstrapOptions(value) };
  const output = runAction("bootstrap", ["--ticket", "P0-00"], proofOptions);
  assert.equal(
    readFileSync(join(value.controlRoot, "artifacts", "P0-00", "bootstrap.json"), "utf8"),
    output,
  );
});

void test("accepts a valid entry with accepted prerequisite evidence", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  assert.match(
    runAction("entry", ["--ticket", "P0-01"], options(value, ["scripts/sytui/ticket-runner.mjs"])),
    /accepted/,
  );
});

void test("reuses validated authority bytes and hashes within one command", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const readMetrics = { fileReads: 0, hashMemoHits: 0, hashes: 0, memoHits: 0 };
  assert.match(
    runAction("entry", ["--ticket", "P0-01"], {
      ...options(value, ["scripts/sytui/ticket-runner.mjs"]),
      readMetrics,
    }),
    /accepted/,
  );
  const entry = JSON.parse(
    readFileSync(join(value.controlRoot, "artifacts", "P0-01", "entry.json"), "utf8"),
  );
  const authority = JSON.parse(readFileSync(join(value.controlRoot, "authority.json"), "utf8"));
  assert.deepEqual(
    entry.authority,
    Object.fromEntries(
      Object.entries(authority.documents).map(([name, document]) => [
        name === "sytuiAgents" ? "agentsSha256" : `${name}Sha256`,
        document.sha256,
      ]),
    ),
  );
  assert.ok(readMetrics.hashes > 0);
  assert.ok(readMetrics.hashMemoHits > 0);
  assert.ok(readMetrics.memoHits > 0);
});

void test("rejects a replaced path before reusing its memoized bytes", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  let replaced = false;
  const readMetrics = {
    beforeMemoHit(path) {
      if (replaced) return;
      replaced = true;
      const replacement = `${path}.replacement`;
      writeFileSync(replacement, readFileSync(path));
      renameSync(replacement, path);
    },
    fileReads: 0,
    hashMemoHits: 0,
    hashes: 0,
    memoHits: 0,
  };
  assert.throws(
    () =>
      runAction("entry", ["--ticket", "P0-01"], {
        ...options(value, ["scripts/sytui/ticket-runner.mjs"]),
        readMetrics,
      }),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
  assert.equal(replaced, true);
});

void test("rejects a same-inode mutation before reusing memoized authority bytes", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  let mutated = false;
  const readMetrics = {
    beforeMemoHit(path) {
      if (mutated) return;
      mutated = true;
      const before = lstatSync(path);
      const bytes = readFileSync(path);
      bytes[0] ^= 1;
      writeFileSync(path, bytes);
      const after = lstatSync(path);
      assert.equal(after.ino, before.ino);
      assert.equal(after.size, before.size);
    },
    fileReads: 0,
    hashMemoHits: 0,
    hashes: 0,
    memoHits: 0,
  };
  assert.throws(
    () =>
      runAction("entry", ["--ticket", "P0-01"], {
        ...options(value, ["scripts/sytui/ticket-runner.mjs"]),
        readMetrics,
      }),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
  assert.equal(mutated, true);
});

void test("writes a newline-terminated binary patch artifact", () => {
  const value = fixture();
  const diff =
    "diff --git a/example b/example\nindex 0000000..1111111 100644\n--- a/example\n+++ b/example";
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });

  runAction("entry", ["--ticket", "P0-01"], {
    ...options(value, ["scripts/sytui/ticket-runner.mjs"]),
    command: command({
      ...value,
      binaryDiff: diff,
      changed: ["scripts/sytui/ticket-runner.mjs"],
    }),
  });

  assert.equal(
    readFileSync(join(value.controlRoot, "artifacts", "P0-01", "diff.patch"), "utf8"),
    `${diff}\n`,
  );
});

void test("preserves Git stdout bytes before normalizing a patch terminator", () => {
  const value = fixture();
  const patch = "diff --git a/example b/example\n+x  \n";
  assert.equal(
    defaultCommand(
      process.execPath,
      ["-e", `process.stdout.write(${JSON.stringify(patch)})`],
      value.worktree,
    ),
    patch,
  );
});

void test("accepts an explicitly registered runner repair outside a package packet", () => {
  const value = fixture({ includeP002: true });
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const tickets = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const ticket = tickets.tickets.find((candidate) => candidate.ticket === "P0-02");
  ticket.runnerRepairPaths = ["scripts/sytui/ticket-runner.mjs"];
  writeJson(ticketsPath, tickets);

  assert.match(
    runAction("entry", ["--ticket", "P0-02"], {
      ...options(value, ["scripts/sytui/ticket-runner.mjs"]),
      command: command({ ...value, changed: ["scripts/sytui/ticket-runner.mjs"] }),
    }),
    /accepted/,
  );
});

void test("rejects stale authority", () => {
  const value = fixture({ stale: true });
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
});

void test("rejects a wrong branch or worktree", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], { ...options(value), repoRoot: "/wrong" }),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
  assert.throws(
    () =>
      runAction("entry", ["--ticket", "P0-01"], {
        ...options(value),
        command: command({ ...value, branch: "wrong" }),
      }),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
});

void test("rejects an artifact entry with stale authority metadata", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  const entryPath = join(value.controlRoot, "artifacts", "P0-01", "entry.json");
  const entry = JSON.parse(readFileSync(entryPath, "utf8"));
  entry.authority.planSha256 = "f".repeat(64);
  writeJson(entryPath, entry);

  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "GATE" &&
      error.message.includes("stale plan authority hash"),
  );
});

void test("accepts a migrated receipt with legacy authority aliases and v2 binding", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  const entryPath = join(directory, "entry.json");
  const entry = JSON.parse(readFileSync(entryPath, "utf8"));
  entry.authority = {
    tech: entry.authority.techSha256,
    plan: entry.authority.planSha256,
    sytuiAgents: entry.authority.agentsSha256,
  };
  entry.schemaVersion = 2;
  const entryBytes = `${JSON.stringify(entry, null, 2)}\n`;
  writeFileSync(entryPath, entryBytes);
  const resultPath = join(directory, "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests["entry.json"] = hash(entryBytes);
  writeJson(resultPath, result);

  assert.match(
    runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    /artifacts and digests verified/,
  );
});

void test("rejects an unbound version-one receipt before accepted evidence is consumed", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  const entryPath = join(directory, "entry.json");
  const entry = JSON.parse(readFileSync(entryPath, "utf8"));
  entry.authority = {
    tech: entry.authority.techSha256,
    plan: entry.authority.planSha256,
    sytuiAgents: entry.authority.agentsSha256,
  };
  delete entry.implementationCommit;
  delete entry.schemaVersion;
  const entryBytes = `${JSON.stringify(entry, null, 2)}\n`;
  writeFileSync(entryPath, entryBytes);
  const resultPath = join(directory, "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests["entry.json"] = hash(entryBytes);
  writeJson(resultPath, result);

  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "GATE" &&
      error.message.includes("no implementation commit binding"),
  );
});

void test("requires the implementation binding on version-two receipts", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  const entryPath = join(directory, "entry.json");
  const entry = JSON.parse(readFileSync(entryPath, "utf8"));
  entry.schemaVersion = 2;
  delete entry.implementationCommit;
  const entryBytes = `${JSON.stringify(entry, null, 2)}\n`;
  writeFileSync(entryPath, entryBytes);
  const resultPath = join(directory, "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests["entry.json"] = hash(entryBytes);
  writeJson(resultPath, result);

  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "GATE" &&
      error.message.includes("stale implementation commit"),
  );
});

void test("rejects an artifact entry with stale base, branch, or implementation", () => {
  for (const [field, valueForField, expectedMessage] of [
    ["baseCommit", "b".repeat(40), "stale base commit"],
    ["branch", "wrong", "bound to branch"],
    ["implementationCommit", "c".repeat(40), "stale implementation commit"],
  ]) {
    const value = fixture();
    writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
    writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
    const entryPath = join(value.controlRoot, "artifacts", "P0-01", "entry.json");
    const entry = JSON.parse(readFileSync(entryPath, "utf8"));
    entry[field] = valueForField;
    writeJson(entryPath, entry);

    assert.throws(
      () => runAction("artifacts", ["--ticket", "P0-01"], options(value)),
      (error) =>
        error instanceof TicketRunnerError &&
        error.code === "GATE" &&
        error.message.includes(expectedMessage),
      field,
    );
  }
});

void test("rejects a conditional P4-02 report and blocked schedule receipt", () => {
  const value = fixture({ includeP402: true });
  writePassedArtifacts(value.controlRoot, "P4-02", {
    "tier-bcd-report.json": '{"status":"conditional"}\n',
    "witness-lock.json": "witness\n",
    "release-lab-matrix.md": "matrix\n",
    "scheduled-failure-log.json": '{"status":"blocked"}\n',
  });

  assert.throws(
    () => runAction("phase", ["--phase", "P4"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "GATE" &&
      error.message.includes("conditional/blocked"),
  );
});

void test("accepts P4-02 only when every producer target and schedule is available", () => {
  const value = fixture({ includeP402: true });
  const targetIds = [
    "darwin-arm64-pty",
    "linux-x64-pty",
    "windows-x64-conpty",
    "darwin-arm64-tmux",
    "linux-x64-zellij",
    "linux-x64-screen",
  ];
  const scheduleIds = [
    "nightly-parser-fuzz",
    "nightly-adversarial",
    "weekly-parser-fuzz",
    "weekly-adversarial",
    "weekly-release-lab",
  ];
  const targets = targetIds.map((id) => ({
    attestationStatus: "verified",
    id,
    parser: "available",
    routeEvidence: "available",
    status: "available",
  }));
  const report = {
    claims: {
      conditionalJobs: 0,
      physicalRouteClaims: targets.length,
      supportedCells: targets.length,
    },
    release: {
      availableTargets: targets.length,
      conditionalTargets: 0,
      targets,
      totalTargets: targets.length,
    },
    status: "available",
  };
  const schedule = {
    failClosed: true,
    runs: scheduleIds.map((id) => ({
      blockers: [],
      capabilityDisables: [],
      failures: [],
      id,
      nextCommand: "none",
      status: "passed",
    })),
    status: "passed",
  };
  writePassedArtifacts(value.controlRoot, "P4-02", {
    "release-lab-matrix.md": "matrix\n",
    "scheduled-failure-log.json": `${JSON.stringify(schedule)}\n`,
    "tier-bcd-report.json": `${JSON.stringify(report)}\n`,
    "witness-lock.json": "witness\n",
  });

  assert.match(runAction("phase", ["--phase", "P4"], options(value)), /P4 accepted/);
});

void test("rejects an available P4-02 report with incomplete target claims", () => {
  const value = fixture({ includeP402: true });
  const report = {
    claims: { conditionalJobs: 0, physicalRouteClaims: 1, supportedCells: 1 },
    release: {
      availableTargets: 1,
      conditionalTargets: 0,
      targets: [
        {
          attestationStatus: "verified",
          id: "darwin-arm64-pty",
          parser: "available",
          routeEvidence: "available",
          status: "available",
        },
      ],
      totalTargets: 1,
    },
    status: "available",
  };
  const schedule = {
    failClosed: true,
    runs: [],
    status: "passed",
  };
  writePassedArtifacts(value.controlRoot, "P4-02", {
    "release-lab-matrix.md": "matrix\n",
    "scheduled-failure-log.json": `${JSON.stringify(schedule)}\n`,
    "tier-bcd-report.json": `${JSON.stringify(report)}\n`,
    "witness-lock.json": "witness\n",
  });

  assert.throws(
    () => runAction("phase", ["--phase", "P4"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "GATE" &&
      error.message.includes("exact available target coverage"),
  );
});

void test("rejects missing tickets and malformed control data", () => {
  const missing = fixture();
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-02"], options(missing)),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
  const malformed = fixture({ malformed: true });
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(malformed)),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
});

void test("applies the closed register schema before dispatch", () => {
  const value = fixture();
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  register.unregisteredMetadata = true;
  writeJson(ticketsPath, register);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("contains undeclared register field unregisteredMetadata"),
  );
});

void test("rejects an inconsistent lifecycle state at control load", () => {
  const value = fixture();
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const ticket = register.tickets.find((candidate) => candidate.ticket === "P0-00");
  assert.ok(ticket);
  ticket.state = "reserved";
  ticket.gate = "accepted";
  writeJson(ticketsPath, register);

  assert.throws(
    () => runAction("phase", ["--phase", "P0"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("state reserved is inconsistent with gate accepted"),
  );
});

void test("rejects unknown prerequisite and handoff references", () => {
  const value = fixture();
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const ticket = register.tickets.find((candidate) => candidate.ticket === "P0-00");
  assert.ok(ticket);
  ticket.prerequisiteArtifacts = ["P5-99"];
  ticket.handoff = "P5-98";
  writeJson(ticketsPath, register);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("references unknown prerequisite P5-99"),
  );
});

void test("requires active tickets to carry exclusive live leases", () => {
  const value = fixture();
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const ticket = register.tickets.find((candidate) => candidate.ticket === "P0-01");
  assert.ok(ticket);
  ticket.leaseUntil = null;
  writeJson(ticketsPath, register);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("leaseUntil"),
  );
});

void test("rejects owner, worktree, and active-scope collisions", () => {
  for (const collision of ["owner", "worktree", "scope"]) {
    const value = fixture({ includeP402: true });
    const ticketsPath = join(value.controlRoot, "tickets.json");
    const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
    const first = register.tickets.find((candidate) => candidate.ticket === "P0-01");
    const second = register.tickets.find((candidate) => candidate.ticket === "P4-02");
    assert.ok(first);
    assert.ok(second);
    second.state = "in_progress";
    second.gate = "in_progress";
    if (collision === "owner") second.owner = first.owner;
    if (collision === "worktree") {
      second.owner = "release-worker";
      second.worktree = first.worktree;
    }
    if (collision === "scope") {
      second.owner = "release-worker";
      second.worktree = join(value.root, "release-worktree");
      second.allowedScopes = [...first.allowedScopes];
    }
    writeJson(ticketsPath, register);

    assert.throws(
      () => runAction("entry", ["--ticket", "P0-01"], options(value)),
      (error) =>
        error instanceof TicketRunnerError &&
        error.code === "AUTH" &&
        (error.message.includes("owner") ||
          error.message.includes("worktree") ||
          error.message.includes("scope")),
      collision,
    );
  }
});

void test("requires the exact PLAN ticket roster and canonical titles", () => {
  const missing = fixture();
  const missingPath = join(missing.controlRoot, "tickets.json");
  const missingRegister = JSON.parse(readFileSync(missingPath, "utf8"));
  missingRegister.tickets = missingRegister.tickets.filter((ticket) => ticket.ticket !== "P0-01");
  writeJson(missingPath, missingRegister);
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-00"], options(missing)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("missing P0-01"),
  );

  const replaced = fixture();
  const replacedPath = join(replaced.controlRoot, "tickets.json");
  const replacedRegister = JSON.parse(readFileSync(replacedPath, "utf8"));
  const replacedTicket = replacedRegister.tickets.find((ticket) => ticket.ticket === "P0-01");
  assert.ok(replacedTicket);
  replacedTicket.ticket = "P0-09";
  writeJson(replacedPath, replacedRegister);
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-00"], options(replaced)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("unplanned P0-09"),
  );

  const renamed = fixture();
  const renamedPath = join(renamed.controlRoot, "tickets.json");
  const renamedRegister = JSON.parse(readFileSync(renamedPath, "utf8"));
  const renamedTicket = renamedRegister.tickets.find((ticket) => ticket.ticket === "P0-01");
  assert.ok(renamedTicket);
  renamedTicket.title = "Replacement";
  writeJson(renamedPath, renamedRegister);
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-00"], options(renamed)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("title does not match"),
  );
});

void test("rejects malformed ticket-like PLAN headings", () => {
  const value = fixture();
  const authorityPath = join(value.controlRoot, "authority.json");
  const authority = JSON.parse(readFileSync(authorityPath, "utf8"));
  const planPath = authority.documents.plan.path;
  const plan = `${readFileSync(planPath, "utf8")}\n#### P6-01 - Outside the registered phases\n`;
  writeFileSync(planPath, plan);
  authority.documents.plan.sha256 = hash(plan);
  writeJson(authorityPath, authority);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-00"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "CONTRACT" &&
      error.message.includes("invalid ticket heading P6-01"),
  );
});

void test("rejects ticket-like PLAN headings that omit the canonical title or ID width", () => {
  for (const malformedHeading of [
    "#### P0-01\n",
    "#### P0-1 - Narrow ID\n",
    "#### P0-01 - \n",
    "### P0-01 - Wrong heading level\n",
  ]) {
    const value = fixture();
    const authorityPath = join(value.controlRoot, "authority.json");
    const authority = JSON.parse(readFileSync(authorityPath, "utf8"));
    const planPath = authority.documents.plan.path;
    const plan = `${readFileSync(planPath, "utf8")}\n${malformedHeading}`;
    writeFileSync(planPath, plan);
    authority.documents.plan.sha256 = hash(plan);
    writeJson(authorityPath, authority);

    assert.throws(
      () => runAction("entry", ["--ticket", "P0-00"], options(value)),
      (error) => error instanceof TicketRunnerError && error.code === "CONTRACT",
      malformedHeading,
    );
  }
});

void test("fails closed for malformed and unsupported schema keywords", () => {
  const unsupported = fixture();
  const unsupportedPath = join(unsupported.controlRoot, "register-schema.json");
  const unsupportedSchema = JSON.parse(readFileSync(unsupportedPath, "utf8"));
  unsupportedSchema.unevaluatedProperties = false;
  writeJson(unsupportedPath, unsupportedSchema);
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-00"], options(unsupported)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("unsupported keyword"),
  );

  const malformed = fixture();
  const malformedPath = join(malformed.controlRoot, "register-schema.json");
  const malformedSchema = JSON.parse(readFileSync(malformedPath, "utf8"));
  malformedSchema.properties.tickets.minItems = -1;
  writeJson(malformedPath, malformedSchema);
  assert.throws(
    () => runAction("entry", ["--ticket", "P0-00"], options(malformed)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("minItems is invalid"),
  );
});

void test("rejects missing named artifacts", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-01", {});
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
  writeFileSync(join(value.controlRoot, "artifacts", "P0-01", "runner-contract.json"), "runner\n");
  assert.match(
    runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    /artifacts and digests verified/,
  );
});

void test("hashes repository artifacts and registers the P0-02 package test", () => {
  const value = fixture({ includeP002: true });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const artifact = "spec/sytui/manifest.json";
  const artifactPath = join(value.worktree, artifact);
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-02"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
  mkdirSync(dirname(artifactPath), { recursive: true });
  writeFileSync(artifactPath, "manifest\n");
  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P0-02"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "spec passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: ["--prefix", "packages/sytui-spec", "run", "test"],
      executable: "npm",
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
  assert.match(
    runAction("artifacts", ["--ticket", "P0-02"], options(value)),
    /artifacts and digests verified/,
  );
  const result = JSON.parse(
    readFileSync(join(value.controlRoot, "artifacts", "P0-02", "result.json"), "utf8"),
  );
  assert.equal(result.artifactDigests[artifact], hash("manifest\n"));
});

void test("registers the P0-03 package and artifact verification command", () => {
  const value = fixture({ includeP003: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const manifest = "spec/sytui/manifest.json";
  const manifestText = "manifest\n";
  const manifestPath = join(value.worktree, manifest);
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, manifestText);
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash(manifestText);
  writeJson(resultPath, result);

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P0-03"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "schema artifacts passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: ["--prefix", "packages/sytui-spec", "run", "ticket:p0-03"],
      executable: "npm",
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P0-04 core admission focused test", () => {
  const value = fixture({ includeP004: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  writePassedArtifacts(value.controlRoot, "P0-03", { "closed-schema-report.json": "report\n" });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P0-04"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "core admission passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P0-05 scenario runner focused test", () => {
  const value = fixture({ includeP005: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  writePassedArtifacts(value.controlRoot, "P0-03", { "closed-schema-report.json": "report\n" });
  writePassedArtifacts(value.controlRoot, "P0-04", {
    "validator-matrix.json": "matrix\n",
    "error-catalog.md": "catalog\n",
    "normalization-vectors.json": "vectors\n",
    "failure-matrix.json": "failure\n",
    "redaction-vectors.json": "redaction\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P0-05"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "scenario runner passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-testing",
        "--config",
        "vitest.config.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P0-06 memory host focused test", () => {
  const value = fixture({ includeP005: true, includeP006: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  writePassedArtifacts(value.controlRoot, "P0-03", { "closed-schema-report.json": "report\n" });
  writePassedArtifacts(value.controlRoot, "P0-04", {
    "validator-matrix.json": "matrix\n",
    "error-catalog.md": "catalog\n",
    "normalization-vectors.json": "vectors\n",
    "failure-matrix.json": "failure\n",
    "redaction-vectors.json": "redaction\n",
  });
  writePassedArtifacts(value.controlRoot, "P0-05", {
    "scenario-format.json": "scenario\n",
    "runner-report.md": "report\n",
  });
  mkdirSync(join(value.controlRoot, "artifacts", "P0-05", "golden-diffs"), { recursive: true });
  writeFileSync(
    join(value.controlRoot, "artifacts", "P0-05", "golden-diffs", "diff.md"),
    "golden\n",
  );
  writePassedArtifacts(value.controlRoot, "P0-06", {
    "memory-host-traces.json": "traces\n",
    "fault-injection-matrix.md": "faults\n",
    "recovery-vectors.json": "recovery\n",
  });
  const registerPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(registerPath, "utf8"));
  const p005 = register.tickets.find((ticket) => ticket.ticket === "P0-05");
  const p006 = register.tickets.find((ticket) => ticket.ticket === "P0-06");
  assert.ok(p006);
  p006.state = "planned";
  p006.gate = "not-run";
  p005.state = "in_progress";
  p005.gate = "in_progress";
  writeJson(registerPath, register);
  runAction("artifacts", ["--ticket", "P0-05"], options(value));
  p005.state = "accepted";
  p005.gate = "accepted";
  p006.state = "in_progress";
  p006.gate = "in_progress";
  writeJson(registerPath, register);

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P0-06"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "memory host passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P0-07 localization focused test", () => {
  const value = fixture({ includeP005: true, includeP007: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  writePassedArtifacts(value.controlRoot, "P0-03", { "closed-schema-report.json": "report\n" });
  writePassedArtifacts(value.controlRoot, "P0-04", {
    "validator-matrix.json": "matrix\n",
    "error-catalog.md": "catalog\n",
    "normalization-vectors.json": "vectors\n",
    "failure-matrix.json": "failure\n",
    "redaction-vectors.json": "redaction\n",
  });
  writePassedArtifacts(value.controlRoot, "P0-05", {
    "scenario-format.json": "scenario\n",
    "runner-report.md": "report\n",
  });
  mkdirSync(join(value.controlRoot, "artifacts", "P0-05", "golden-diffs"), { recursive: true });
  writeFileSync(
    join(value.controlRoot, "artifacts", "P0-05", "golden-diffs", "diff.md"),
    "golden\n",
  );
  writePassedArtifacts(value.controlRoot, "P0-06", {
    "memory-host-traces.json": "traces\n",
    "fault-injection-matrix.md": "faults\n",
    "recovery-vectors.json": "recovery\n",
  });
  const registerPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(registerPath, "utf8"));
  const p005 = register.tickets.find((ticket) => ticket.ticket === "P0-05");
  const p007 = register.tickets.find((ticket) => ticket.ticket === "P0-07");
  assert.ok(p007);
  p007.state = "planned";
  p007.gate = "not-run";
  p005.state = "in_progress";
  p005.gate = "in_progress";
  writeJson(registerPath, register);
  runAction("artifacts", ["--ticket", "P0-05"], options(value));
  p005.state = "accepted";
  p005.gate = "accepted";
  p007.state = "in_progress";
  p007.gate = "in_progress";
  writeJson(registerPath, register);

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P0-07"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "localization passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: ["--test", "scripts/sytui/localization.test.mjs"],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P0-08 quality focused test", () => {
  const value = fixture({ includeP005: true, includeP008: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  writePassedArtifacts(value.controlRoot, "P0-03", { "closed-schema-report.json": "report\n" });
  writePassedArtifacts(value.controlRoot, "P0-04", {
    "validator-matrix.json": "matrix\n",
    "error-catalog.md": "catalog\n",
    "normalization-vectors.json": "vectors\n",
    "failure-matrix.json": "failure\n",
    "redaction-vectors.json": "redaction\n",
  });
  writePassedArtifacts(value.controlRoot, "P0-05", {
    "scenario-format.json": "scenario\n",
    "runner-report.md": "report\n",
  });
  mkdirSync(join(value.controlRoot, "artifacts", "P0-05", "golden-diffs"), { recursive: true });
  writeFileSync(
    join(value.controlRoot, "artifacts", "P0-05", "golden-diffs", "diff.md"),
    "golden\n",
  );
  writePassedArtifacts(value.controlRoot, "P0-06", {
    "memory-host-traces.json": "traces\n",
    "fault-injection-matrix.md": "faults\n",
    "recovery-vectors.json": "recovery\n",
  });
  writePassedArtifacts(value.controlRoot, "P0-07", {
    "localization-matrix.json": "matrix\n",
    "defect-register.md": "register\n",
    "thirty-defect-report.md": "report\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P0-08"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "quality passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: ["scripts/sytui/check-quality.mjs", "--check"],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P1-01 scene admission focused test", () => {
  const value = fixture({ includeP101: true });
  writePassedArtifacts(value.controlRoot, "P0-08", {
    "attribution-report.json": "attribution\n",
    "package-check-report.md": "package\n",
    "offline-install-report.md": "offline\n",
    "strict-gate-report.json": "strict\n",
    "suppression-audit.md": "suppression\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P1-01"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "admission passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P1-02 lifecycle focused test", () => {
  const value = fixture({ includeP102: true });
  writePassedArtifacts(value.controlRoot, "P1-01", {
    "admission-vectors.json": "vectors\n",
    "generation-rejection-report.md": "generation\n",
    "value-boundary-report.md": "values\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P1-02"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "lifecycle passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
        "test/lifecycle.test.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P1-03 layout focused test", () => {
  const value = fixture({ includeP103: true });
  writePassedArtifacts(value.controlRoot, "P1-01", {
    "admission-vectors.json": "vectors\n",
    "generation-rejection-report.md": "generation\n",
    "value-boundary-report.md": "values\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-02", {
    "lifecycle-traces.json": "traces\n",
    "queue-policy-report.md": "queue\n",
    "cancellation-vectors.json": "cancellation\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P1-03"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "layout passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
        "test/layout.test.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P1-04 Unicode focused test", () => {
  const value = fixture({ includeP104: true });
  writePassedArtifacts(value.controlRoot, "P1-01", {
    "admission-vectors.json": "vectors\n",
    "generation-rejection-report.md": "generation\n",
    "value-boundary-report.md": "values\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-02", {
    "lifecycle-traces.json": "traces\n",
    "queue-policy-report.md": "queue\n",
    "cancellation-vectors.json": "cancellation\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-03", {
    "layout-vectors.json": "vectors\n",
    "quantization-proof.md": "proof\n",
    "narrow-width-report.md": "narrow\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P1-04"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "unicode passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
        "test/unicode.test.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P1-05 CellFrame focused test", () => {
  const value = fixture({ includeP105: true });
  writePassedArtifacts(value.controlRoot, "P1-01", {
    "admission-vectors.json": "vectors\n",
    "generation-rejection-report.md": "generation\n",
    "value-boundary-report.md": "values\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-02", {
    "lifecycle-traces.json": "traces\n",
    "queue-policy-report.md": "queue\n",
    "cancellation-vectors.json": "cancellation\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-03", {
    "layout-vectors.json": "vectors\n",
    "quantization-proof.md": "proof\n",
    "narrow-width-report.md": "narrow\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-04", {
    "unicode-profile.json": "profile\n",
    "width-vectors.json": "vectors\n",
    "span-ownership-report.md": "ownership\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P1-05"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "frame passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
        "test/frame.test.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("registers the P1-06 StyleIR focused test", () => {
  const value = fixture({ includeP106: true });
  writePassedArtifacts(value.controlRoot, "P1-01", {
    "admission-vectors.json": "vectors\n",
    "generation-rejection-report.md": "generation\n",
    "value-boundary-report.md": "values\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-02", {
    "lifecycle-traces.json": "traces\n",
    "queue-policy-report.md": "queue\n",
    "cancellation-vectors.json": "cancellation\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-03", {
    "layout-vectors.json": "vectors\n",
    "quantization-proof.md": "proof\n",
    "narrow-width-report.md": "narrow\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-04", {
    "unicode-profile.json": "profile\n",
    "width-vectors.json": "vectors\n",
    "span-ownership-report.md": "ownership\n",
  });
  writePassedArtifacts(value.controlRoot, "P1-05", {
    "cellframe-schema.json": "schema\n",
    "composition-vectors.json": "vectors\n",
    "frame-hash-report.md": "hash\n",
  });

  const calls = [];
  assert.match(
    runAction("test", ["--ticket", "P1-06"], {
      ...options(value),
      spawn: (executable, args, spawnOptions) => {
        calls.push({ args, executable, spawnOptions });
        return { status: 0, stderr: "", stdout: "style passed\n" };
      },
    }),
    /focused checks passed/,
  );
  assert.deepEqual(calls, [
    {
      args: [
        "node_modules/vitest/vitest.mjs",
        "run",
        "--root",
        "packages/sytui-core",
        "--config",
        "vitest.config.ts",
        "test/style.test.ts",
      ],
      executable: process.execPath,
      spawnOptions: { cwd: value.worktree, encoding: "utf8" },
    },
  ]);
});

void test("hashes a declared P0-05 directory artifact deterministically", () => {
  const value = fixture({ includeP005: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  writePassedArtifacts(value.controlRoot, "P0-03", { "closed-schema-report.json": "report\n" });
  writePassedArtifacts(value.controlRoot, "P0-04", {
    "validator-matrix.json": "matrix\n",
    "error-catalog.md": "catalog\n",
    "normalization-vectors.json": "vectors\n",
    "failure-matrix.json": "failure\n",
    "redaction-vectors.json": "redaction\n",
  });
  const optionsValue = options(value);
  runAction("test", ["--ticket", "P0-05"], {
    ...optionsValue,
    spawn: () => ({ status: 0, stderr: "", stdout: "scenario runner passed\n" }),
  });
  const directory = join(value.controlRoot, "artifacts", "P0-05", "golden-diffs");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(value.controlRoot, "artifacts", "P0-05", "scenario-format.json"), "format\n");
  writeFileSync(join(value.controlRoot, "artifacts", "P0-05", "runner-report.md"), "report\n");
  writeFileSync(join(directory, "replay.json"), "replay\n");

  assert.match(
    runAction("artifacts", ["--ticket", "P0-05"], optionsValue),
    /artifacts and digests verified/,
  );
  const result = JSON.parse(
    readFileSync(join(value.controlRoot, "artifacts", "P0-05", "result.json"), "utf8"),
  );
  assert.match(result.artifactDigests["golden-diffs/"], /^[0-9a-f]{64}$/u);
});

void test("hashes P0-03 artifacts from its declared repository root", () => {
  const value = fixture({ includeP003: true, p003ArtifactRoot: "spec/sytui" });
  prepareP002Prerequisite(value);
  const artifact = "closed-schema-report.json";
  const artifactPath = join(value.worktree, "spec", "sytui", artifact);
  mkdirSync(dirname(artifactPath), { recursive: true });
  writeFileSync(artifactPath, "report\n");

  assert.match(
    runAction("test", ["--ticket", "P0-03"], {
      ...options(value),
      spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
    }),
    /focused checks passed/,
  );
  assert.match(
    runAction("artifacts", ["--ticket", "P0-03"], options(value)),
    /artifacts and digests verified/,
  );
  const result = JSON.parse(
    readFileSync(join(value.controlRoot, "artifacts", "P0-03", "result.json"), "utf8"),
  );
  assert.equal(result.artifactDigests[artifact], hash("report\n"));
});

void test("rejects a missing P0-03 repository artifact", () => {
  const value = fixture({ includeP003: true, p003ArtifactRoot: "spec/sytui" });
  prepareP002Prerequisite(value);
  assert.match(
    runAction("test", ["--ticket", "P0-03"], {
      ...options(value),
      spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
    }),
    /focused checks passed/,
  );
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-03"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
});

void test("rejects an escaping P0-03 repository artifact root", () => {
  const value = fixture({ includeP003: true, p003ArtifactRoot: "../outside" });
  prepareP002Prerequisite(value);
  assert.match(
    runAction("test", ["--ticket", "P0-03"], {
      ...options(value),
      spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
    }),
    /focused checks passed/,
  );
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-03"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "CONTRACT",
  );
});

void test("rejects a P0-03 repository artifact symlink escape", () => {
  const value = fixture({ includeP003: true, p003ArtifactRoot: "spec/sytui" });
  prepareP002Prerequisite(value);
  const artifact = "closed-schema-report.json";
  const artifactPath = join(value.worktree, "spec", "sytui", artifact);
  const outside = join(value.root, "outside-report.json");
  mkdirSync(dirname(artifactPath), { recursive: true });
  writeFileSync(outside, "outside\n");
  symlinkSync(outside, artifactPath);
  assert.match(
    runAction("test", ["--ticket", "P0-03"], {
      ...options(value),
      spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
    }),
    /focused checks passed/,
  );
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-03"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
});

void test("rejects P0-03 when an accepted P0-02 receipt is stale", () => {
  const value = fixture({ includeP003: true });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const manifest = "spec/sytui/manifest.json";
  const manifestPath = join(value.worktree, manifest);
  mkdirSync(dirname(manifestPath), { recursive: true });
  const previousManifest = "manifest-v0.1\n";
  writeFileSync(manifestPath, previousManifest);
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash(previousManifest);
  writeJson(resultPath, result);
  writeFileSync(manifestPath, "manifest-v0.2\n");

  assert.throws(
    () => runAction("test", ["--ticket", "P0-03"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "DEP" &&
      error.message.includes(`stale for ${manifest}`),
  );
});

void test("validates accepted prerequisite artifacts from immutable Git sources", () => {
  const value = fixture({ includeP003: true });
  const manifest = "spec/sytui/manifest.json";
  const historicalManifest = "manifest-v0.1\n";
  const commit = "b".repeat(40);
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash(historicalManifest);
  writeJson(resultPath, result);
  writeImmutableSources(value.controlRoot, "P0-02", { [manifest]: { commit, path: manifest } });
  const manifestPath = join(value.worktree, manifest);
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, "manifest-v0.2\n");

  assert.match(
    runAction("test", ["--ticket", "P0-03"], {
      ...options(value),
      isCommitAncestor: (ancestor, descendant) => ancestor === commit && descendant === baseCommit,
      readImmutableArtifact: (sourceCommit, sourcePath) => {
        assert.equal(sourceCommit, commit);
        assert.equal(sourcePath, manifest);
        return Buffer.from(historicalManifest);
      },
      spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
    }),
    /focused checks passed/,
  );
});

void test("rejects an immutable prerequisite source whose bytes changed", () => {
  const value = fixture({ includeP003: true });
  const manifest = "spec/sytui/manifest.json";
  const commit = "c".repeat(40);
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash("manifest-v0.1\n");
  writeJson(resultPath, result);
  writeImmutableSources(value.controlRoot, "P0-02", { [manifest]: { commit, path: manifest } });
  const manifestPath = join(value.worktree, manifest);
  mkdirSync(dirname(manifestPath), { recursive: true });
  writeFileSync(manifestPath, "manifest-v0.2\n");

  assert.throws(
    () =>
      runAction("test", ["--ticket", "P0-03"], {
        ...options(value),
        isCommitAncestor: (ancestor, descendant) =>
          ancestor === commit && descendant === baseCommit,
        readImmutableArtifact: () => Buffer.from("tampered\n"),
        spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
      }),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "DEP" &&
      error.message.includes(`stale for ${manifest}`),
  );
});

void test("rejects an immutable source from an unrelated commit", () => {
  const value = fixture({ includeP003: true });
  const manifest = "spec/sytui/manifest.json";
  const authorizedCommit = "b".repeat(40);
  const unrelatedCommit = "d".repeat(40);
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash("manifest-v0.1\n");
  writeJson(resultPath, result);
  writeImmutableSources(value.controlRoot, "P0-02", {
    [manifest]: { commit: authorizedCommit, path: manifest },
  });
  const sourcesPath = join(value.controlRoot, "artifacts", "P0-02", "immutable-sources.json");
  const sources = JSON.parse(readFileSync(sourcesPath, "utf8"));
  sources.artifacts[manifest].commit = unrelatedCommit;
  writeJson(sourcesPath, sources);

  assert.throws(
    () =>
      runAction("test", ["--ticket", "P0-03"], {
        ...options(value),
        isCommitAncestor: (ancestor, descendant) =>
          ancestor === authorizedCommit && descendant === baseCommit,
        readImmutableArtifact: () => Buffer.from("manifest-v0.1\n"),
        spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
      }),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "DEP" &&
      error.message.includes("unrelated commit"),
  );
});

void test("rejects an immutable source from an unreachable authorized ancestor", () => {
  const value = fixture({ includeP003: true });
  const manifest = "spec/sytui/manifest.json";
  const commit = "b".repeat(40);
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash("manifest-v0.1\n");
  writeJson(resultPath, result);
  writeImmutableSources(value.controlRoot, "P0-02", { [manifest]: { commit, path: manifest } });

  assert.throws(
    () =>
      runAction("test", ["--ticket", "P0-03"], {
        ...options(value),
        isCommitAncestor: () => false,
        readImmutableArtifact: () => Buffer.from("manifest-v0.1\n"),
        spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
      }),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "DEP" &&
      error.message.includes("not an ancestor of implementationCommit"),
  );
});

void test("bounds the authorized immutable ancestry list", () => {
  const value = fixture({ includeP003: true });
  const manifest = "spec/sytui/manifest.json";
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash("manifest-v0.1\n");
  writeJson(resultPath, result);
  writeImmutableSources(value.controlRoot, "P0-02", {
    [manifest]: { commit: baseCommit, path: manifest },
  });
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const ticket = register.tickets.find((candidate) => candidate.ticket === "P0-02");
  assert.ok(ticket);
  ticket.coordinatorPrerequisiteCommits = Array.from({ length: 17 }, (_, index) =>
    index.toString(16).repeat(40).slice(0, 40),
  );
  writeJson(ticketsPath, register);

  assert.throws(
    () =>
      runAction("test", ["--ticket", "P0-03"], {
        ...options(value),
        readImmutableArtifact: () => Buffer.from("manifest-v0.1\n"),
        spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
      }),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "DEP" &&
      error.message.includes("too many authorized ancestry commits"),
  );
});

void test("verifies ancestry from the canonical repository without Git object overrides", () => {
  const repository = mkdtempSync(join(tmpdir(), "sytui-ticket-ancestry-repo-"));
  roots.push(repository);
  const value = fixture({ includeP003: true, worktree: repository });
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: repository,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  git("init", "--quiet");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "user.name", "SyTUI fixture");
  writeFileSync(join(repository, "ancestry.txt"), "ancestor\n");
  git("add", "ancestry.txt");
  git("commit", "--quiet", "-m", "ancestor");
  const ancestor = git("rev-parse", "HEAD");
  writeFileSync(join(repository, "ancestry.txt"), "implementation\n");
  git("commit", "--quiet", "-am", "implementation");
  const implementation = git("rev-parse", "HEAD");

  const manifest = "spec/sytui/manifest.json";
  const historicalManifest = "manifest-v0.1\n";
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const resultPath = join(value.controlRoot, "artifacts", "P0-02", "result.json");
  const result = JSON.parse(readFileSync(resultPath, "utf8"));
  result.artifactDigests[manifest] = hash(historicalManifest);
  writeJson(resultPath, result);
  writeImmutableSources(value.controlRoot, "P0-02", {
    [manifest]: { commit: ancestor, path: manifest },
  });
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const ticket = register.tickets.find((candidate) => candidate.ticket === "P0-02");
  assert.ok(ticket);
  ticket.implementationCommit = implementation;
  writeJson(ticketsPath, register);
  const directory = join(value.controlRoot, "artifacts", "P0-02");
  const entryPath = join(directory, "entry.json");
  const entry = JSON.parse(readFileSync(entryPath, "utf8"));
  entry.implementationCommit = implementation;
  const entryBytes = `${JSON.stringify(entry, null, 2)}\n`;
  writeFileSync(entryPath, entryBytes);
  result.artifactDigests["entry.json"] = hash(entryBytes);
  writeJson(resultPath, result);
  const sourcesPath = join(directory, "immutable-sources.json");
  const sources = JSON.parse(readFileSync(sourcesPath, "utf8"));
  sources.receiptSha256 = hash(readFileSync(resultPath));
  writeJson(sourcesPath, sources);

  const overriddenKeys = [
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_DIR",
    "GIT_INDEX_FILE",
    "GIT_NAMESPACE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_QUARANTINE_PATH",
    "GIT_REPLACE_REF_BASE",
    "GIT_WORK_TREE",
    "GIT_NO_REPLACE_OBJECTS",
  ];
  const previous = new Map(overriddenKeys.map((key) => [key, process.env[key]]));
  const invalidPath = join(value.root, "missing-git-state");
  try {
    for (const key of overriddenKeys) process.env[key] = invalidPath;
    process.env.GIT_NO_REPLACE_OBJECTS = "0";
    assert.match(
      runAction("test", ["--ticket", "P0-03"], {
        ...options(value),
        readImmutableArtifact: (sourceCommit, sourcePath) => {
          assert.equal(sourceCommit, ancestor);
          assert.equal(sourcePath, manifest);
          return Buffer.from(historicalManifest);
        },
        spawn: () => ({ status: 0, stderr: "", stdout: "schema artifacts passed\n" }),
      }),
      /focused checks passed/,
    );
  } finally {
    for (const [key, previousValue] of previous) {
      if (previousValue === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = previousValue;
    }
  }
});

void test("excludes the receipt from artifact digests after recording", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  assert.match(
    runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    /artifacts and digests verified/,
  );
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  const result = JSON.parse(readFileSync(join(directory, "result.json"), "utf8"));
  assert.equal(Object.hasOwn(result.artifactDigests, "result.json"), false);
  for (const [name, digest] of Object.entries(result.artifactDigests)) {
    assert.equal(digest, hash(readFileSync(join(directory, name), "utf8")));
  }
});

void test("rejects a repository artifact symlink that escapes the registered root", () => {
  const value = fixture({ includeP002: true });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  writePassedArtifacts(value.controlRoot, "P0-02", {});
  const artifactPath = join(value.worktree, "spec", "sytui", "manifest.json");
  const outside = join(value.root, "outside.json");
  mkdirSync(dirname(artifactPath), { recursive: true });
  writeFileSync(outside, "outside\n");
  symlinkSync(outside, artifactPath);
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-02"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
});

void test("rejects a control artifact directory symlink", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const artifacts = join(value.controlRoot, "artifacts");
  const outside = join(value.root, "outside-artifacts");
  mkdirSync(outside, { recursive: true });
  rmSync(artifacts, { force: true, recursive: true });
  symlinkSync(outside, artifacts);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError && (error.code === "GATE" || error.code === "DEP"),
  );
});

void test("rejects a control artifact final symlink on writes and reads", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  const outside = join(value.root, "outside-entry.json");
  mkdirSync(directory, { recursive: true });
  writeFileSync(outside, "outside\n");
  symlinkSync(outside, join(directory, "entry.json"));

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-01"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
});

void test("rejects a control artifact directory at the final write path", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  mkdirSync(join(directory, "entry.json"), { recursive: true });

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "GATE" &&
      error.message.includes("not a regular file"),
  );
});

void test("rejects a final symlink installed before an artifact rename", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  const target = join(directory, "entry.json");
  const outside = join(value.root, "outside-entry.json");
  writeFileSync(outside, "outside\n");
  let parentChecks = 0;

  assert.throws(
    () =>
      runAction("entry", ["--ticket", "P0-01"], {
        ...options(value),
        pathProbe: () => {
          parentChecks += 1;
          if (parentChecks === 3) symlinkSync(outside, target);
        },
      }),
    (error) => error instanceof TicketRunnerError && error.code === "GATE",
  );
  assert.equal(readFileSync(outside, "utf8"), "outside\n");
});

void test("writes through a canonical control-root parent alias", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const parent = dirname(value.controlRoot);
  const parentAlias = join(value.root, "control-parent-alias");
  symlinkSync(parent, parentAlias);

  assert.match(
    runAction("entry", ["--ticket", "P0-01"], {
      ...options(value),
      controlRoot: join(parentAlias, "control"),
    }),
    /accepted/,
  );
  assert.equal(existsSync(join(value.controlRoot, "artifacts", "P0-01", "entry.json")), true);
});

void test("rejects a control artifact parent replacement after validation", () => {
  const value = fixture();
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const directory = join(value.controlRoot, "artifacts", "P0-01");
  mkdirSync(directory, { recursive: true });
  const canonicalDirectory = realpathSync(directory);
  const moved = join(value.root, "moved-artifacts");
  const outside = join(value.root, "outside-artifacts");
  mkdirSync(outside, { recursive: true });
  let replaced = false;

  assert.throws(
    () =>
      runAction("entry", ["--ticket", "P0-01"], {
        ...options(value),
        pathProbe: ({ path }) => {
          if (replaced || path !== canonicalDirectory) return;
          replaced = true;
          renameSync(directory, moved);
          symlinkSync(outside, directory);
        },
      }),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "GATE" &&
      error.message.includes("path identity changed during the operation"),
  );
  assert.equal(replaced, true);
  assert.equal(existsSync(join(outside, "entry.json")), false);
});

void test("canonicalizes worktree aliases before active exclusivity", () => {
  const value = fixture({ includeP402: true });
  const alias = join(value.root, "repo-alias");
  symlinkSync(value.worktree, alias);
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const first = register.tickets.find((candidate) => candidate.ticket === "P0-01");
  const second = register.tickets.find((candidate) => candidate.ticket === "P4-02");
  assert.ok(first);
  assert.ok(second);
  first.worktree = alias;
  second.state = "in_progress";
  second.gate = "in_progress";
  second.owner = "release-worker";
  second.allowedScopes = ["release"];
  writeJson(ticketsPath, register);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("active worktree"),
  );
});

void test("binds receipt worktrees to the canonical directory", () => {
  const value = fixture();
  const alias = join(value.root, "repo-alias");
  symlinkSync(value.worktree, alias);
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const ticket = register.tickets.find((candidate) => candidate.ticket === "P0-01");
  assert.ok(ticket);
  ticket.worktree = alias;
  writeJson(ticketsPath, register);

  runAction("entry", ["--ticket", "P0-01"], {
    ...options(value, ["scripts/sytui/ticket-runner.mjs"]),
    command: command({
      ...value,
      changed: ["scripts/sytui/ticket-runner.mjs"],
    }),
  });
  const entry = JSON.parse(
    readFileSync(join(value.controlRoot, "artifacts", "P0-01", "entry.json"), "utf8"),
  );
  assert.equal(entry.worktree, realpathSync(value.worktree));
});

void test("rejects related active prerequisite records even with disjoint assignments", () => {
  const value = fixture({ includeP002: true });
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const otherWorktree = join(value.root, "other-worktree");
  mkdirSync(otherWorktree, { recursive: true });
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const first = register.tickets.find((candidate) => candidate.ticket === "P0-01");
  const second = register.tickets.find((candidate) => candidate.ticket === "P0-02");
  assert.ok(first);
  assert.ok(second);
  first.state = "in_progress";
  first.gate = "in_progress";
  second.owner = "spec-worker";
  second.worktree = otherWorktree;
  second.allowedScopes = ["spec"];
  writeJson(ticketsPath, register);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("related by prerequisite or handoff"),
  );
});

void test("does not exempt resource collisions for related active tickets", () => {
  const value = fixture({ includeP002: true });
  writePassedArtifacts(value.controlRoot, "P0-00", { "bootstrap.json": "bootstrap\n" });
  const otherWorktree = join(value.root, "other-worktree");
  mkdirSync(otherWorktree, { recursive: true });
  const ticketsPath = join(value.controlRoot, "tickets.json");
  const register = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const first = register.tickets.find((candidate) => candidate.ticket === "P0-01");
  const second = register.tickets.find((candidate) => candidate.ticket === "P0-02");
  assert.ok(first);
  assert.ok(second);
  first.state = "in_progress";
  first.gate = "in_progress";
  second.owner = first.owner;
  second.worktree = otherWorktree;
  second.allowedScopes = ["spec"];
  writeJson(ticketsPath, register);

  assert.throws(
    () => runAction("entry", ["--ticket", "P0-01"], options(value)),
    (error) =>
      error instanceof TicketRunnerError &&
      error.code === "AUTH" &&
      error.message.includes("active lease owner"),
  );
});

void test("rejects a packet artifact path that escapes its root", () => {
  const value = fixture({ includeP002: true, p002Artifact: "../escape.json" });
  writePassedArtifacts(value.controlRoot, "P0-01", { "runner-contract.json": "runner\n" });
  assert.throws(
    () => runAction("artifacts", ["--ticket", "P0-02"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "CONTRACT",
  );
});

void test("validates phase and ticket arguments", () => {
  const value = fixture();
  assert.throws(
    () => runAction("entry", ["--ticket", "bad"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
  assert.throws(
    () => runAction("phase", ["--phase", "P9"], options(value)),
    (error) => error instanceof TicketRunnerError && error.code === "AUTH",
  );
});
