#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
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
const REQUIRED_TRANSITIONS = 1_000_000;
const SPEC_ARTIFACT = "spec/sytui/manifest.json";
const TRUSTED_SOURCE_COMMIT = process.env.SYTUI_TRUSTED_SOURCE_COMMIT ?? null;
const TRUSTED_SPEC_MANIFEST_DIGEST =
  "b7e572a8b9dd346bffaaeb916015abfda0b09ee918fe58aabf0d5fafb9a0d4fe";
const CANONICAL_TRIGGER = Object.freeze({
  workloadId: "W03",
  variant: "100k-fixed-and-variable-virtualized-rows",
  metric: "p95",
  hardBudgetMicros: 16_000,
});
const CANONICAL_TRIGGER_BULK_PHASES = Object.freeze(["interaction"]);
const CANONICAL_CORPUS_TRANSITIONS = 16;
const CANONICAL_CORPUS_HASH = "a118a1f605d00d6f85136290c3ea7445b61378c5594abb450be4943895b4a155";
const CANONICAL_GENERATED_HASH = "83de47fb901a6aae39e6154c278f076d969b61224bad7f2ec99f1de3dac27f1d";
const SPEC_CONTRACT_IDS = Object.freeze([
  "sytui.core",
  "events",
  "CellFrame",
  "TerminalTransaction",
  "accessibility",
  "scenarios",
  "traces",
]);
const CANONICAL_BENCHMARK_WORKLOADS = new Set([
  "W00",
  "W01",
  "W02",
  "W03",
  "W04",
  "W05",
  "W06",
  "W07",
  "W08",
  "W09",
  "W10",
  "W11",
]);
const CANONICAL_BENCHMARK_VARIANTS = Object.freeze({
  W00: "empty-shell",
  W01: "navbar-sidebar-panel-modal-focus-pointer",
  W02: "5k-retained-tree-mutation-sweep",
  W03: "100k-fixed-and-variable-virtualized-rows",
  W04: "ascii-cjk-combining-emoji-zwj-indic-controls",
  W05: "resize-storm-20-to-240-columns-200-events-per-second",
  W06: "one-byte-and-high-rate-streaming-markdown",
  W07: "overlays-transparency-clipping-scrolling-wide-spans-focus-trap",
  W08: "no-op-one-cell-one-row-sparse-full-across-routes",
  W09: "native-tsx-and-adapter-node-sizes",
  W10: "short-write-failure-offsets-resize-reconnect",
  W11: "idle-and-endurance-no-animation-bounded-logs",
});
const CANONICAL_PHASES = Object.freeze([
  "adapter",
  "admission",
  "composition",
  "interaction",
  "layout",
  "unicode",
]);
const MIN_TIMING_SAMPLES = 30;
const CONTRACT_IDENTIFIER_PATTERN =
  /^(?:@[A-Za-z0-9][A-Za-z0-9._-]{0,62}\/)?[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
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
  stableBulkCpuCrossRerunPercent: 5,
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
const ENGINE_COMPARISON_THRESHOLDS = Object.freeze({
  violatingP95ImprovementPercent: 40,
  violatingP99ImprovementPercent: 30,
  eligibleGeometricMeanImprovementPercent: 20,
  commonRegressionPercent: 10,
  bridgeCostPercent: 10,
  coldStartIncreaseMicros: 25_000,
  residentMemoryIncreaseBytes: 16 * 1024 * 1024,
  artifactMatrixPercent: 100,
  conformanceMismatches: 0,
  minimumSamples: MIN_TIMING_SAMPLES,
});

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

function immutableBytes(source, options) {
  if (!isRecord(source) || !commitString(source.commit) || typeof source.path !== "string") {
    return null;
  }
  try {
    if (typeof options?.readImmutableArtifact === "function") {
      const value = options.readImmutableArtifact(source.commit, source.path);
      return Buffer.isBuffer(value) ? value : Buffer.from(value);
    }
    const result = spawnSync("git", ["show", `${source.commit}:${source.path}`], {
      cwd: resolve(options?.repoRoot ?? dirname(import.meta.filename)),
      encoding: null,
      env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" },
    });
    if (result.error !== undefined || result.status !== 0 || !Buffer.isBuffer(result.stdout)) {
      return null;
    }
    return result.stdout;
  } catch {
    return null;
  }
}

function commitReachable(commit, options) {
  if (!commitString(commit)) return false;
  const trustedCommit = options?.trustedSourceCommit ?? TRUSTED_SOURCE_COMMIT;
  if (!commitString(trustedCommit)) return false;
  if (typeof options?.isCommitReachable === "function") {
    try {
      return options.isCommitReachable(commit, trustedCommit) === true;
    } catch {
      return false;
    }
  }
  const result = spawnSync("git", ["merge-base", "--is-ancestor", commit, trustedCommit], {
    cwd: resolve(options?.repoRoot ?? dirname(import.meta.filename)),
    encoding: "utf8",
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" },
  });
  return result.error === undefined && result.status === 0;
}

function trustedSourceAuthorization(options, commits = []) {
  const anchor = options?.trustedSourceCommit ?? TRUSTED_SOURCE_COMMIT;
  const normalizedCommits = [...new Set(commits.filter((commit) => commitString(commit)))];
  const anchorValid = commitString(anchor) !== null;
  const verified =
    anchorValid &&
    normalizedCommits.length > 0 &&
    normalizedCommits.every((commit) => commitReachable(commit, options));
  return {
    anchor: commitString(anchor),
    commits: normalizedCommits,
    method:
      typeof options?.isCommitReachable === "function"
        ? "injected-ancestor-check"
        : "git-ancestor-check",
    verified,
  };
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
    immutableSources: readEvidence(
      join(controlRoot, "artifacts", "P4-04", "immutable-sources.json"),
      "P4-04 immutable artifact sources",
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
    immutableSources: readEvidence(
      join(controlRoot, "artifacts", "P4-05", "immutable-sources.json"),
      "P4-05 immutable artifact sources",
      controlRoot,
    ),
  };
  const spec = readEvidence(
    resolve(dirname(import.meta.filename), "../../spec/sytui/manifest.json"),
    "SyTUI spec manifest",
    controlRoot,
  );
  const specReceipt = readEvidence(
    join(controlRoot, "artifacts", "P0-02", "result.json"),
    "P0-02 spec receipt",
    controlRoot,
  );
  const specEntry = readEvidence(
    join(controlRoot, "artifacts", "P0-02", "entry.json"),
    "P0-02 spec entry receipt",
    controlRoot,
  );
  const specImmutableSources = readEvidence(
    join(controlRoot, "artifacts", "P0-02", "immutable-sources.json"),
    "P0-02 immutable artifact sources",
    controlRoot,
  );
  const authority = readEvidence(
    join(controlRoot, "authority.json"),
    "SyTUI authority",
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
  const ticketValue = (ticketId) => tickets?.find((candidate) => candidate?.ticket === ticketId);
  const accepted = (ticketId) => {
    const ticket = tickets?.find((candidate) => candidate?.ticket === ticketId);
    return ticket?.state === "accepted" && ticket?.gate === "passed";
  };
  const specificationCommit = () => {
    const ticket = tickets?.find((candidate) => candidate?.ticket === "P0-02");
    return commitString(ticket?.implementationCommit ?? ticket?.authority?.repairCommit);
  };
  return {
    p404: {
      ...p404,
      accepted: accepted("P4-04"),
      implementationCommit: implementationCommit("P4-04"),
      ticket: ticketValue("P4-04"),
    },
    p405: {
      ...p405,
      accepted: accepted("P4-05"),
      implementationCommit: implementationCommit("P4-05"),
      ticket: ticketValue("P4-05"),
    },
    spec,
    specReceipt,
    specEntry,
    specImmutableSources,
    specImplementationCommit: specificationCommit(),
    specTicket: ticketValue("P0-02"),
    authority,
    tickets: ticketsEvidence,
  };
}

function hasOnlyKeys(value, allowed) {
  return isRecord(value) && Object.keys(value).every((key) => allowed.has(key));
}

function validIdentifier(value) {
  return typeof value === "string" && /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(value);
}

function validContractIdentifier(value) {
  return (
    typeof value === "string" && value.length <= 128 && CONTRACT_IDENTIFIER_PATTERN.test(value)
  );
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

function validateEntry(value, ticket, expectedArtifacts, expectedTicket, authority) {
  return (
    hasOnlyKeys(
      value,
      new Set(["authority", "baseCommit", "branch", "packetArtifacts", "ticket", "worktree"]),
    ) &&
    value.ticket === ticket &&
    commitString(value.baseCommit) !== null &&
    (expectedTicket === undefined || value.baseCommit === expectedTicket.baseCommit) &&
    isRecord(value.authority) &&
    (authority === undefined || canonicalJson(value.authority) === canonicalJson(authority)) &&
    Array.isArray(value.packetArtifacts) &&
    expectedArtifacts.every((name) => value.packetArtifacts.includes(name)) &&
    new Set(value.packetArtifacts).size === value.packetArtifacts.length
  );
}

function sourceReference(value) {
  if (
    !isRecord(value) ||
    commitString(value.commit) === null ||
    typeof value.path !== "string" ||
    value.path.length === 0 ||
    value.path.startsWith("/") ||
    value.path.split(/[\\/]/u).includes("..") ||
    (value.sha256 !== undefined && !sha256String(value.sha256))
  )
    return null;
  return { commit: value.commit, path: value.path, sha256: value.sha256 ?? null };
}

function immutableSourceSet(value, ticket, expectedArtifacts, options) {
  if (
    !isRecord(value) ||
    value.ticket !== ticket ||
    !sha256String(value.receiptSha256) ||
    !isRecord(value.artifacts) ||
    !isRecord(value.acceptance) ||
    !isRecord(value.authority)
  )
    return null;
  const sourceNames = new Set([
    ...expectedArtifacts,
    "entry.json",
    "result.json",
    "commands.txt",
    "handoff.md",
  ]);
  if (value.artifacts["diff.patch"] !== undefined) sourceNames.add("diff.patch");
  else if (value.artifacts["diff.txt"] !== undefined) sourceNames.add("diff.txt");
  else return null;
  const artifacts = {};
  for (const name of sourceNames) {
    const source = sourceReference(value.artifacts[name]);
    if (source === null) return null;
    if (!commitReachable(source.commit, options)) return null;
    const bytes = immutableBytes(source, options);
    if (bytes === null) return null;
    source.sha256 = sha256(bytes);
    artifacts[name] = source;
  }
  const acceptance = sourceReference(value.acceptance);
  const authority = sourceReference(value.authority);
  if (acceptance === null || authority === null) return null;
  if (!commitReachable(acceptance.commit, options) || !commitReachable(authority.commit, options)) {
    return null;
  }
  const acceptanceBytes = immutableBytes(acceptance, options);
  const authorityBytes = immutableBytes(authority, options);
  if (acceptanceBytes === null || authorityBytes === null) return null;
  acceptance.sha256 = sha256(acceptanceBytes);
  authority.sha256 = sha256(authorityBytes);
  return { acceptance, artifacts, authority };
}

function immutablePrerequisite(
  evidence,
  ticket,
  expectedArtifacts,
  expectedTicket,
  authority,
  options,
) {
  const sources = evidence?.immutableSources?.value;
  const immutable = immutableSourceSet(sources, ticket, expectedArtifacts, options);
  if (immutable === null) return null;
  const resultSource = immutable.artifacts["result.json"];
  const entrySource = immutable.artifacts["entry.json"];
  const resultBytes = immutableBytes(resultSource, options);
  const entryBytes = immutableBytes(entrySource, options);
  let immutableResult = null;
  let immutableEntry = null;
  let immutableAcceptance = null;
  let immutableAuthority = null;
  try {
    immutableResult = JSON.parse(resultBytes?.toString("utf8") ?? "");
    immutableEntry = JSON.parse(entryBytes?.toString("utf8") ?? "");
    immutableAcceptance = JSON.parse(
      immutableBytes(immutable.acceptance, options)?.toString("utf8") ?? "",
    );
    immutableAuthority = JSON.parse(
      immutableBytes(immutable.authority, options)?.toString("utf8") ?? "",
    );
  } catch {
    return null;
  }
  if (
    resultBytes === null ||
    entryBytes === null ||
    evidence.receipt?.sha256 !== sha256(resultBytes) ||
    evidence.entry?.sha256 !== sha256(entryBytes) ||
    sources.receiptSha256 !== evidence.receipt.sha256 ||
    expectedTicket === undefined ||
    commitString(expectedTicket.baseCommit) === null ||
    commitString(expectedTicket.implementationCommit) === null ||
    expectedTicket.state !== "accepted" ||
    expectedTicket.gate !== "passed" ||
    canonicalJson(immutableResult) !== canonicalJson(evidenceValue(evidence.receipt)) ||
    canonicalJson(immutableEntry) !== canonicalJson(evidenceValue(evidence.entry)) ||
    canonicalJson(immutableAuthority) !== canonicalJson(authority) ||
    !isRecord(immutableAcceptance) ||
    !Array.isArray(immutableAcceptance.tickets)
  )
    return null;
  const acceptedTicket = immutableAcceptance.tickets.find(
    (candidate) => isRecord(candidate) && candidate.ticket === ticket,
  );
  if (canonicalJson(acceptedTicket) !== canonicalJson(expectedTicket)) return null;
  if (
    !commitString(expectedTicket.implementationCommit) ||
    Object.values(immutable.artifacts).some(
      (source) => source.commit !== expectedTicket.implementationCommit,
    )
  )
    return null;
  for (const name of expectedArtifacts) {
    if (immutableResult.artifactDigests?.[name] !== immutable.artifacts[name]?.sha256) return null;
    const current = Object.values(evidence).find(
      (candidate) =>
        isRecord(candidate) && (candidate.path === name || candidate.path?.endsWith(`/${name}`)),
    );
    if (current === undefined || current.sha256 !== immutable.artifacts[name]?.sha256) return null;
    if (current.value !== null && current.value !== undefined) {
      let immutableValue = null;
      try {
        immutableValue = JSON.parse(
          immutableBytes(immutable.artifacts[name], options)?.toString("utf8") ?? "",
        );
      } catch {
        return null;
      }
      if (canonicalJson(current.value) !== canonicalJson(immutableValue)) return null;
    }
  }
  const entry = evidenceValue(evidence.entry);
  if (!validateEntry(entry, ticket, expectedArtifacts, expectedTicket, authority)) return null;
  if (
    immutable.artifacts["result.json"].commit !== expectedTicket.implementationCommit ||
    immutable.artifacts["entry.json"].commit !== expectedTicket.implementationCommit ||
    immutable.artifacts[expectedArtifacts[0]].commit !== expectedTicket.implementationCommit
  )
    return null;
  return immutable;
}

function nonNegativeCounter(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function nonNegativeNumber(value) {
  return finiteNumber(value) !== null && value >= 0;
}

function validateP404Record(record, value, manifest, index) {
  const workloadId = [...CANONICAL_BENCHMARK_WORKLOADS][index];
  if (
    !isRecord(record) ||
    record.workloadId !== workloadId ||
    record.variant !== CANONICAL_BENCHMARK_VARIANTS[workloadId] ||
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
    record.result.variant !== record.variant ||
    record.result.environmentId !== value.environmentId ||
    record.result.benchmarkRevision !== manifest.benchmarkRevision ||
    !sha256String(record.result.artifactHash) ||
    !sha256String(record.result.correctnessHash) ||
    !["available", "failed", "unavailable"].includes(record.result.status) ||
    !isRecord(record.phases) ||
    !hasOnlyKeys(record.phases, new Set(CANONICAL_PHASES)) ||
    !CANONICAL_PHASES.every((phase) => nonNegativeNumber(record.phases[phase])) ||
    !isRecord(record.counters) ||
    !hasOnlyKeys(
      record.counters,
      new Set([
        "allocations",
        "bytes",
        "cellsScanned",
        "changedCells",
        "nodesVisited",
        "queuePeak",
        "writeCalls",
      ]),
    ) ||
    !Object.values(record.counters).every(nonNegativeCounter) ||
    !Array.isArray(record.samplesMicros) ||
    !record.samplesMicros.every((sample) => nonNegativeNumber(sample)) ||
    !isRecord(record.timing) ||
    !hasOnlyKeys(record.timing, new Set(["status", "claimed", "source"])) ||
    typeof record.timing.claimed !== "boolean" ||
    !nonEmptyString(record.timing.status) ||
    !nonEmptyString(record.timing.source)
  )
    return false;

  const numericResults = [
    "allocations",
    "bytes",
    "changedCells",
    "cpuMicros",
    "maxMicros",
    "p50Micros",
    "p95Micros",
    "p99Micros",
    "queuePeak",
    "rssBytes",
    "samples",
    "writeCalls",
  ];
  if (
    !numericResults.every((key) => nonNegativeNumber(record.result[key])) ||
    !nonNegativeCounter(record.result.samples) ||
    ![
      ["allocations", "allocations"],
      ["bytes", "bytes"],
      ["changedCells", "changedCells"],
      ["queuePeak", "queuePeak"],
      ["writeCalls", "writeCalls"],
    ].every(([resultKey, counterKey]) => record.result[resultKey] === record.counters[counterKey])
  )
    return false;

  const samples = record.samplesMicros;
  if (record.result.samples !== samples.length) return false;
  if (samples.length > 0) {
    if (
      record.result.p50Micros !== percentileMicros(samples, 0.5) ||
      record.result.p95Micros !== percentileMicros(samples, 0.95) ||
      record.result.p99Micros !== percentileMicros(samples, 0.99) ||
      record.result.maxMicros !== Math.max(...samples)
    )
      return false;
  } else if (
    record.result.p50Micros !== 0 ||
    record.result.p95Micros !== 0 ||
    record.result.p99Micros !== 0 ||
    record.result.maxMicros !== 0
  ) {
    return false;
  }

  if (value.timingGate === true) {
    if (
      record.result.status !== "available" ||
      record.timing.status !== "enabled" ||
      record.timing.claimed !== true ||
      !["dedicated-monotonic-clock", "monotonic"].includes(record.timing.source) ||
      samples.length < MIN_TIMING_SAMPLES
    )
      return false;
  } else if (record.result.status === "available" && samples.length < MIN_TIMING_SAMPLES) {
    return false;
  }
  return true;
}

function validateP404Resources(value, results, manifest) {
  if (
    !isRecord(value) ||
    !isRecord(results) ||
    !hasOnlyKeys(
      value,
      new Set([
        "benchmarkRevision",
        "environmentId",
        "manifestHash",
        "records",
        "schemaVersion",
        "ticket",
        "timingGate",
        "tracesEnabled",
      ]),
    ) ||
    value.schemaVersion !== 1 ||
    value.ticket !== "P4-04" ||
    value.benchmarkRevision !== manifest.benchmarkRevision ||
    value.environmentId !== results.environmentId ||
    value.manifestHash !== results.manifestHash ||
    value.timingGate !== results.timingGate ||
    value.tracesEnabled !== false ||
    !Array.isArray(value.records) ||
    value.records.length !== results.records.length
  )
    return false;
  const resourceKeys = new Set([
    "workloadId",
    "cpuMicros",
    "rssBytes",
    "allocations",
    "bytes",
    "queuePeak",
    "writeCalls",
    "changedCells",
    "phaseMicros",
    "eventLoopUtilizationMicros",
    "coalescedWork",
  ]);
  for (const [index, resource] of value.records.entries()) {
    const resultRecord = results.records[index];
    if (
      !isRecord(resource) ||
      !hasOnlyKeys(resource, resourceKeys) ||
      Object.keys(resource).length !== resourceKeys.size ||
      resource.workloadId !== resultRecord.workloadId ||
      !Object.entries(resource)
        .filter(([key]) => key !== "workloadId" && key !== "phaseMicros")
        .every(([, counter]) => nonNegativeCounter(counter)) ||
      !isRecord(resource.phaseMicros) ||
      !hasOnlyKeys(resource.phaseMicros, new Set(CANONICAL_PHASES)) ||
      !CANONICAL_PHASES.every((phase) => nonNegativeNumber(resource.phaseMicros[phase]))
    )
      return false;
    const result = resultRecord.result;
    if (
      resource.cpuMicros !== result.cpuMicros ||
      resource.rssBytes !== result.rssBytes ||
      resource.allocations !== result.allocations ||
      resource.bytes !== result.bytes ||
      resource.queuePeak !== result.queuePeak ||
      resource.writeCalls !== result.writeCalls ||
      resource.changedCells !== result.changedCells ||
      CANONICAL_PHASES.some((phase) => resource.phaseMicros[phase] !== resultRecord.phases[phase])
    )
      return false;
  }
  return true;
}

function validateP404Results(value, manifest, resources = null) {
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
    value.records.length !== CANONICAL_BENCHMARK_WORKLOADS.size ||
    (value.reruns !== undefined && !Array.isArray(value.reruns)) ||
    !["available", "conditional", "blocked"].includes(value.status) ||
    typeof value.dedicatedHost !== "boolean" ||
    typeof value.timingGate !== "boolean" ||
    (value.timingGate === true && (value.dedicatedHost !== true || value.status !== "available")) ||
    value.tracesEnabled !== false
  )
    return false;
  const environment = manifest.environments.find(
    (candidate) => candidate.environmentId === value.environmentId,
  );
  if (environment === undefined) return false;
  if (
    value.dedicatedHost !== environment.dedicatedHost ||
    value.timingGate !== environment.timingGate ||
    !value.records.every((record, index) => validateP404Record(record, value, manifest, index))
  )
    return false;
  return resources !== null && validateP404Resources(resources, value, manifest);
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
        "semanticHash",
        "semanticInputsHash",
        "profileId",
        "routeHash",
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
        "semanticHash",
        "semanticInputsHash",
        "profileId",
        "routeHash",
      ]),
    ) &&
    nonEmptyString(value.implementation.implementationId) !== null &&
    sha256String(value.implementation.implementationHash) &&
    sha256String(value.implementation.artifactHash) &&
    sha256String(value.semanticHash) &&
    sha256String(value.semanticInputsHash) &&
    nonEmptyString(value.profileId) &&
    sha256String(value.routeHash) &&
    value.implementation.semanticHash === value.semanticHash &&
    value.implementation.semanticInputsHash === value.semanticInputsHash &&
    value.implementation.profileId === value.profileId &&
    value.implementation.routeHash === value.routeHash &&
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
    Number.isSafeInteger(value.corpus.transitions) &&
    value.corpus.transitions === CANONICAL_CORPUS_TRANSITIONS &&
    sha256String(value.corpus.cleanHash) &&
    sha256String(value.corpus.dirtyHash) &&
    value.corpus.cleanHash === value.corpus.dirtyHash &&
    value.corpus.cleanHash === CANONICAL_CORPUS_HASH &&
    Number.isSafeInteger(value.generated.transitions) &&
    value.generated.transitions === REQUIRED_TRANSITIONS &&
    sha256String(value.generated.cleanHash) &&
    sha256String(value.generated.dirtyHash) &&
    value.generated.cleanHash === value.generated.dirtyHash &&
    value.generated.cleanHash === CANONICAL_GENERATED_HASH &&
    Number.isSafeInteger(value.transitionCount) &&
    value.transitionCount === REQUIRED_TRANSITIONS
  );
}

function validWorkloadEvidence(value) {
  return (
    isRecord(value) &&
    hasOnlyKeys(
      value,
      new Set([
        "workloadId",
        "p95WinPercent",
        "cpuWinPercent",
        "memoryRegressionPercent",
        "p95RegressionPercent",
        "admitted",
      ]),
    ) &&
    validIdentifier(value.workloadId) &&
    finiteNumber(value.p95WinPercent) !== null &&
    finiteNumber(value.cpuWinPercent) !== null &&
    finiteNumber(value.memoryRegressionPercent) !== null &&
    finiteNumber(value.p95RegressionPercent) !== null &&
    typeof value.admitted === "boolean"
  );
}

function sameNumber(left, right) {
  return finiteNumber(left) !== null && finiteNumber(right) !== null && left === right;
}

function percentageImprovement(referenceValue, candidateValue) {
  return ((referenceValue - candidateValue) / referenceValue) * 100;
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
        "implementationHash",
        "semanticHash",
        "semanticInputsHash",
        "profileId",
        "routeHash",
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
    value.implementationHash !== equivalence.implementation.implementationHash ||
    value.semanticHash !== equivalence.semanticHash ||
    value.semanticInputsHash !== equivalence.semanticInputsHash ||
    value.profileId !== equivalence.profileId ||
    value.routeHash !== equivalence.routeHash ||
    !Array.isArray(value.common) ||
    !Array.isArray(value.sparse) ||
    value.common.length < 1 ||
    value.sparse.length < 2 ||
    !Array.isArray(value.diagnostics) ||
    !isRecord(value.thresholds) ||
    !hasOnlyKeys(value.thresholds, new Set(["maxRegressionPercent", "sparseWinPercent"])) ||
    value.thresholds.maxRegressionPercent !== 10 ||
    value.thresholds.sparseWinPercent !== 25 ||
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
    value.runtime.enabled !== true ||
    !Number.isSafeInteger(value.corpusSize) ||
    value.corpusSize !== equivalence.corpus.transitions
  )
    return false;
  if (
    !value.common.every(validWorkloadEvidence) ||
    !value.sparse.every(validWorkloadEvidence) ||
    new Set([...value.common, ...value.sparse].map((entry) => entry.workloadId)).size !==
      value.common.length + value.sparse.length
  )
    return false;
  const minimumSparseP95 = Math.min(...value.sparse.map((entry) => entry.p95WinPercent));
  const minimumSparseCpu = Math.min(...value.sparse.map((entry) => entry.cpuWinPercent));
  const maximumCommonP95 = Math.max(...value.common.map((entry) => entry.p95RegressionPercent));
  const maximumCommonMemory = Math.max(
    ...value.common.map((entry) => entry.memoryRegressionPercent),
  );
  const sparseGatePasses = value.sparse.filter(
    (entry) =>
      entry.admitted === true &&
      (entry.p95WinPercent >= value.thresholds.sparseWinPercent ||
        entry.cpuWinPercent >= value.thresholds.sparseWinPercent),
  );
  const commonGatePasses = value.common.every(
    (entry) =>
      entry.p95RegressionPercent <= value.thresholds.maxRegressionPercent &&
      entry.memoryRegressionPercent <= value.thresholds.maxRegressionPercent,
  );
  const commonWorkloadSetValid =
    value.common.length > 0 &&
    value.common.every((entry) => CANONICAL_BENCHMARK_WORKLOADS.has(entry.workloadId));
  if (
    !sameNumber(value.sparseWinPercent, minimumSparseP95) ||
    !sameNumber(value.cpuWinPercent, minimumSparseCpu) ||
    !sameNumber(value.maxP95RegressionPercent, maximumCommonP95) ||
    !sameNumber(value.maxMemoryRegressionPercent, maximumCommonMemory) ||
    value.sparse.some(
      (entry) =>
        entry.admitted !==
        (entry.p95WinPercent >= value.thresholds.sparseWinPercent ||
          entry.cpuWinPercent >= value.thresholds.sparseWinPercent),
    ) ||
    sparseGatePasses.length < 2 ||
    !commonGatePasses ||
    !commonWorkloadSetValid ||
    value.admitDirtyWork !== true
  )
    return false;
  if (
    context?.equivalenceDigest !== undefined &&
    value.equivalenceHash !== context.equivalenceDigest
  )
    return false;
  return true;
}

function p405Binding(equivalence, value) {
  if (!isRecord(equivalence) || !isRecord(equivalence.implementation) || !isRecord(value)) {
    return null;
  }
  const implementation = equivalence.implementation;
  const binding = {
    artifactHash: sha256String(equivalence.artifactHash),
    implementationCommit: commitString(equivalence.implementationCommit),
    implementationHash: sha256String(implementation.implementationHash),
    profileId: nonEmptyString(equivalence.profileId),
    routeHash: sha256String(equivalence.routeHash),
    semanticHash: sha256String(equivalence.semanticHash),
    semanticInputsHash: sha256String(equivalence.semanticInputsHash),
  };
  if (
    Object.values(binding).some((entry) => entry === null) ||
    value.artifactHash !== binding.artifactHash ||
    value.implementationCommit !== binding.implementationCommit ||
    value.implementationHash !== binding.implementationHash ||
    value.profileId !== binding.profileId ||
    value.routeHash !== binding.routeHash ||
    value.semanticHash !== binding.semanticHash ||
    value.semanticInputsHash !== binding.semanticInputsHash
  )
    return null;
  return binding;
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

function validateSpecManifest(value) {
  const allowed = new Set([
    "compatibilityAxes",
    "contractId",
    "hashAlgorithm",
    "manifestDigest",
    "optionalFeatures",
    "requiredFeatures",
    "revision",
    "revisions",
    "schemaHashes",
    "semanticHash",
    "vectorSetDigest",
  ]);
  if (
    !hasOnlyKeys(value, allowed) ||
    value.contractId !== "sytui.core" ||
    value.revision !== SPEC_REVISION ||
    value.hashAlgorithm !== "sha256" ||
    !sha256String(value.manifestDigest) ||
    !sha256String(value.semanticHash) ||
    !sha256String(value.vectorSetDigest) ||
    !isRecord(value.schemaHashes) ||
    Object.keys(value.schemaHashes).length !== SPEC_CONTRACT_IDS.length ||
    SPEC_CONTRACT_IDS.some((id) => !sha256String(value.schemaHashes[id])) ||
    !Array.isArray(value.requiredFeatures) ||
    !Array.isArray(value.optionalFeatures) ||
    !Array.isArray(value.revisions) ||
    value.revisions.length !== SPEC_CONTRACT_IDS.length ||
    !isRecord(value.compatibilityAxes) ||
    !hasOnlyKeys(
      value.compatibilityAxes,
      new Set(["adapter", "capability", "feature", "package", "profile", "spec"]),
    ) ||
    value.compatibilityAxes.adapter !== "exact-v0" ||
    value.compatibilityAxes.capability !== "observed-route-evidence" ||
    value.compatibilityAxes.feature !== "required-refuses-optional-degrades" ||
    value.compatibilityAxes.package !== "exact-semver-independent" ||
    value.compatibilityAxes.profile !== "exact-profile-id" ||
    value.compatibilityAxes.spec !== "exact-v0"
  )
    return false;
  const parseFeatures = (features) => {
    if (features.length > 64) return false;
    const ids = new Set();
    return features.every(
      (feature) =>
        hasOnlyKeys(feature, new Set(["featureId", "revision"])) &&
        validContractIdentifier(feature.featureId) &&
        typeof feature.revision === "string" &&
        /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(feature.revision) &&
        !ids.has(feature.featureId) &&
        ids.add(feature.featureId),
    );
  };
  if (!parseFeatures(value.requiredFeatures) || !parseFeatures(value.optionalFeatures))
    return false;
  const requiredIds = new Set(value.requiredFeatures.map((feature) => feature.featureId));
  if (value.optionalFeatures.some((feature) => requiredIds.has(feature.featureId))) return false;
  for (let index = 0; index < SPEC_CONTRACT_IDS.length; index += 1) {
    const revision = value.revisions[index];
    const contractId = SPEC_CONTRACT_IDS[index];
    if (
      !hasOnlyKeys(
        revision,
        new Set(["contractId", "revision", "schemaHash", "semanticHash", "vectorSetDigest"]),
      ) ||
      revision.contractId !== contractId ||
      revision.revision !== SPEC_REVISION ||
      !sha256String(revision.semanticHash) ||
      !sha256String(revision.schemaHash) ||
      revision.schemaHash !== value.schemaHashes[contractId] ||
      revision.vectorSetDigest !== value.vectorSetDigest
    )
      return false;
    if (contractId === "sytui.core" && revision.semanticHash !== value.semanticHash) return false;
  }
  const unsigned = { ...value };
  delete unsigned.manifestDigest;
  return (
    sha256(canonicalJson(unsigned)) === value.manifestDigest &&
    value.manifestDigest === TRUSTED_SPEC_MANIFEST_DIGEST
  );
}

function validateSpecSource(options, spec, specEvidence, specReceipt, specSources, expectedCommit) {
  const sourceValue = evidenceValue(specSources);
  const source = sourceReference(sourceValue?.artifacts?.[SPEC_ARTIFACT]);
  if (
    source === null ||
    !validateSpecManifest(spec) ||
    (expectedCommit !== undefined && source.commit !== expectedCommit)
  )
    return false;
  const bytes = immutableBytes(source, options);
  if (bytes === null) return false;
  source.sha256 = sha256(bytes);
  const parsed = (() => {
    try {
      return JSON.parse(bytes.toString("utf8"));
    } catch {
      return null;
    }
  })();
  if (
    !isRecord(parsed) ||
    canonicalJson(parsed) !== canonicalJson(spec) ||
    specEvidence?.sha256 !== source.sha256 ||
    !isRecord(evidenceValue(specReceipt)) ||
    evidenceValue(specReceipt).status !== "passed" ||
    evidenceValue(specReceipt).artifactDigests?.[SPEC_ARTIFACT] !== source.sha256 ||
    !sha256String(specSources?.value?.receiptSha256) ||
    specSources.value.receiptSha256 !== specReceipt?.sha256
  )
    return false;
  return true;
}

function validateLoadedPrerequisites(options) {
  const p404Evidence = options.p404Evidence;
  const p405Evidence = options.p405Evidence;
  const p404Manifest = evidenceValue(options.p404Manifest ?? p404Evidence?.manifest);
  const p404Results = evidenceValue(options.p404 ?? p404Evidence?.results);
  const p405Equivalence = evidenceValue(options.p405Equivalence ?? p405Evidence?.equivalence);
  const p405Value = evidenceValue(options.p405 ?? p405Evidence?.value);
  const p404Ticket = options.p404Ticket ?? p404Evidence?.ticket;
  const p405Ticket = options.p405Ticket ?? p405Evidence?.ticket;
  const authority = evidenceValue(options.authority ?? options.authorityEvidence);
  const manifest = validateManifest(p404Manifest);
  const p404ResultsValid =
    manifest !== null &&
    validateP404Results(
      p404Results,
      manifest,
      evidenceValue(options.p404Resources ?? p404Evidence?.resources),
    );
  const p405EquivalenceValid = validateP405Equivalence(p405Equivalence) === true;
  const p405BindingValue = p405Binding(p405Equivalence, p405Value);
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
      : validateEntry(p404Entry, "P4-04", P404_ARTIFACTS, p404Ticket, authority);
  const p405EntryValid =
    p405Entry === null || p405Entry === undefined
      ? false
      : validateEntry(p405Entry, "P4-05", P405_ARTIFACTS, p405Ticket, authority);
  const spec = evidenceValue(options.spec ?? options.specEvidence);
  const specEvidence = options.specEvidence ?? options.spec;
  const specArtifactDigest = evidenceDigest(specEvidence);
  const specReceiptValue = evidenceValue(options.specReceipt);
  const specReceiptValid =
    specReceiptValue === null || specReceiptValue === undefined
      ? false
      : validateReceipt(specReceiptValue, "P0-02", { [SPEC_ARTIFACT]: specArtifactDigest }, [
          SPEC_ARTIFACT,
        ]);
  const specEntry = evidenceValue(options.specEntry);
  const specEntryValid =
    specEntry === null || specEntry === undefined
      ? false
      : validateEntry(specEntry, "P0-02", [SPEC_ARTIFACT], options.specTicket, authority);
  const specRevision = nonEmptyString(spec?.revision);
  const specDigest = validateSpecManifest(spec) ? sha256String(spec.manifestDigest) : null;
  const p404Commit = commitString(options.p404ImplementationCommit);
  const p405Commit = commitString(options.p405ImplementationCommit);
  const ticketAcceptance = options.ticketAcceptance ?? { p404: false, p405: false };
  const p404Immutable = immutablePrerequisite(
    p404Evidence,
    "P4-04",
    P404_ARTIFACTS,
    p404Ticket,
    authority,
    options,
  );
  const p405Immutable = immutablePrerequisite(
    p405Evidence,
    "P4-05",
    P405_ARTIFACTS,
    p405Ticket,
    authority,
    options,
  );
  const specImmutable = immutablePrerequisite(
    {
      immutableSources: options.specImmutableSources,
      receipt: options.specReceipt,
      entry: options.specEntry,
      spec: options.specEvidence,
    },
    "P0-02",
    [SPEC_ARTIFACT],
    options.specTicket,
    authority,
    options,
  );
  const immutableAuthorization = trustedSourceAuthorization(options, [
    p404Commit,
    p405Commit,
    options.specImplementationCommit,
  ]);
  const receiptAndSourceValid =
    p404ReceiptValid &&
    p405ReceiptValid &&
    p404EntryValid &&
    p405EntryValid &&
    p404Immutable !== null &&
    p405Immutable !== null &&
    immutableAuthorization.verified &&
    ticketAcceptance.p404 === true &&
    ticketAcceptance.p405 === true;
  const p405ImplementationValid =
    p405EquivalenceValid &&
    p405Commit !== null &&
    p405Immutable !== null &&
    p405Equivalence.implementationCommit === p405Commit &&
    p405BindingValue !== null;
  const specValid =
    specRevision === SPEC_REVISION &&
    specDigest !== null &&
    specImmutable !== null &&
    ticketAcceptance.p002 === true &&
    specReceiptValid &&
    specEntryValid &&
    validateSpecSource(
      options,
      spec,
      options.specEvidence ?? options.spec,
      options.specReceipt,
      options.specImmutableSources,
      options.specImplementationCommit,
    );
  return {
    p404: p404Results,
    p404Commit,
    p404Manifest,
    p404ResultsValid,
    p404ResourcesValid:
      manifest !== null &&
      validateP404Resources(
        evidenceValue(options.p404Resources ?? p404Evidence?.resources),
        p404Results,
        manifest,
      ),
    p404ReceiptValid,
    p404ReceiptSha256: evidenceDigest(p404Evidence?.receipt),
    p404EntryValid,
    p404ImmutableValid: p404Immutable !== null,
    p404Accepted: ticketAcceptance.p404 === true,
    p404ArtifactDigests: receiptArtifacts(p404Evidence, P404_ARTIFACTS),
    p405: p405Value,
    p405Commit,
    p405Equivalence,
    p405EquivalenceValid,
    p405ImplementationValid,
    p405Binding: p405BindingValue,
    p405ValueValid,
    p405ReceiptValid,
    p405ReceiptSha256: evidenceDigest(p405Evidence?.receipt),
    p405EntryValid,
    p405ImmutableValid: p405Immutable !== null,
    p405Accepted: ticketAcceptance.p405 === true,
    specImmutableValid: specImmutable !== null,
    specAccepted: ticketAcceptance.p002 === true,
    specReceiptValid,
    specEntryValid,
    p405ArtifactDigests: receiptArtifacts(p405Evidence, P405_ARTIFACTS),
    receiptAndSourceValid,
    specRevision,
    specDigest,
    specValid,
    manifest,
    immutableAuthorization,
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
    implementationHash: sha256String(supplied.implementationHash),
    p405ArtifactHash: sha256String(supplied.p405ArtifactHash),
    profileId: nonEmptyString(supplied.profileId),
    routeHash: sha256String(supplied.routeHash),
    semanticHash: sha256String(supplied.semanticHash),
    semanticInputsHash: sha256String(supplied.semanticInputsHash),
    specHash: sha256String(supplied.specHash ?? supplied.contractHash),
    specRevision: nonEmptyString(supplied.specRevision) ?? nonEmptyString(spec?.revision),
    workloadId,
  };
  const expectedSpecRevision = context.specRevision ?? SPEC_REVISION;
  const expectedSpecHash = context.specDigest;
  const expectedCommit = context.p404Commit;
  const expectedP405 = context.p405Binding;
  const valid =
    provenance.commit !== null &&
    provenance.specRevision === expectedSpecRevision &&
    expectedSpecHash !== null &&
    provenance.specHash === expectedSpecHash &&
    provenance.benchmarkRevision === P4_BENCHMARK_REVISION &&
    provenance.workloadId === violatingMeasurement?.workloadId &&
    provenance.artifactHash === environment.artifactHash &&
    provenance.routeHash === environment.routeHash &&
    (expectedCommit === null || provenance.commit === expectedCommit) &&
    expectedP405 !== null &&
    provenance.p405ArtifactHash === expectedP405.artifactHash &&
    provenance.implementationHash === expectedP405.implementationHash &&
    provenance.profileId === expectedP405.profileId &&
    provenance.semanticHash === expectedP405.semanticHash &&
    provenance.semanticInputsHash === expectedP405.semanticInputsHash &&
    provenance.routeHash === expectedP405.routeHash;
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
  return Array.isArray(run.records) ? run.records : [];
}

function validMeasurement(value) {
  return (
    isRecord(value) &&
    hasOnlyKeys(
      value,
      new Set([
        "budgetMicros",
        "hardBudgetMicros",
        "metric",
        "observedP95Micros",
        "p95Micros",
        "variant",
        "result",
        "phases",
        "samplesMicros",
        "timing",
        "cpuMicros",
        "eligiblePhaseCpuMicros",
        "bulkCpuMicros",
        "eligiblePhaseTimingMicros",
        "bulkPhaseMicros",
        "phaseSamples",
        "stableBulkCpu",
        "stableBulkCpuPercent",
        "workloadId",
      ]),
    ) &&
    validIdentifier(value.workloadId) &&
    (value.metric === undefined || value.metric === "p95") &&
    (value.variant === undefined || validIdentifier(value.variant)) &&
    (value.p95Micros === undefined || finiteNumber(value.p95Micros) !== null) &&
    (value.observedP95Micros === undefined || finiteNumber(value.observedP95Micros) !== null) &&
    (value.hardBudgetMicros === undefined || finiteNumber(value.hardBudgetMicros) !== null) &&
    (value.budgetMicros === undefined || finiteNumber(value.budgetMicros) !== null) &&
    (value.cpuMicros === undefined || finiteNumber(value.cpuMicros) !== null) &&
    (value.eligiblePhaseCpuMicros === undefined ||
      finiteNumber(value.eligiblePhaseCpuMicros) !== null) &&
    (value.bulkCpuMicros === undefined || finiteNumber(value.bulkCpuMicros) !== null) &&
    (value.eligiblePhaseTimingMicros === undefined ||
      finiteNumber(value.eligiblePhaseTimingMicros) !== null) &&
    (value.bulkPhaseMicros === undefined || finiteNumber(value.bulkPhaseMicros) !== null) &&
    (value.result === undefined || isRecord(value.result)) &&
    (value.phases === undefined || isRecord(value.phases)) &&
    (value.samplesMicros === undefined ||
      (Array.isArray(value.samplesMicros) &&
        value.samplesMicros.length > 0 &&
        value.samplesMicros.every((sample) => finiteNumber(sample) !== null && sample >= 0))) &&
    (value.timing === undefined || isRecord(value.timing)) &&
    (value.phaseSamples === undefined || Array.isArray(value.phaseSamples)) &&
    (value.stableBulkCpu === undefined || typeof value.stableBulkCpu === "boolean") &&
    (value.stableBulkCpuPercent === undefined || finiteNumber(value.stableBulkCpuPercent) !== null)
  );
}

function executionPayload(run) {
  const payload = { ...run };
  delete payload.executionDigest;
  delete payload.contentDigest;
  delete payload.runId;
  return payload;
}

function validRunSchema(run) {
  if (
    !isRecord(run) ||
    !hasOnlyKeys(
      run,
      new Set([
        "availability",
        "contentDigest",
        "dedicatedHost",
        "environmentId",
        "executionDigest",
        "manifestHash",
        "provenance",
        "records",
        "runId",
        "status",
        "timingGate",
      ]),
    ) ||
    !validIdentifier(run.runId) ||
    !sha256String(run.executionDigest) ||
    !sha256String(run.contentDigest) ||
    !sha256String(run.manifestHash) ||
    !validIdentifier(run.environmentId) ||
    !isRecord(run.provenance) ||
    !hasOnlyKeys(
      run.provenance,
      new Set([
        "artifactHash",
        "benchmarkRevision",
        "commit",
        "implementationHash",
        "p405ArtifactHash",
        "profileId",
        "routeHash",
        "semanticHash",
        "semanticInputsHash",
        "specHash",
        "specRevision",
        "workloadId",
      ]),
    ) ||
    !sha256String(run.provenance.artifactHash) ||
    !commitString(run.provenance.commit) ||
    !sha256String(run.provenance.routeHash) ||
    !sha256String(run.provenance.implementationHash) ||
    !sha256String(run.provenance.p405ArtifactHash) ||
    !nonEmptyString(run.provenance.profileId) ||
    !sha256String(run.provenance.semanticHash) ||
    !sha256String(run.provenance.semanticInputsHash) ||
    !sha256String(run.provenance.specHash) ||
    !nonEmptyString(run.provenance.specRevision) ||
    !nonEmptyString(run.provenance.workloadId) ||
    run.provenance.benchmarkRevision !== P4_BENCHMARK_REVISION ||
    run.availability !== "available" ||
    run.status !== "available" ||
    run.dedicatedHost !== true ||
    run.timingGate !== true ||
    !Array.isArray(run.records) ||
    run.records.length === 0 ||
    !run.records.every(validMeasurement) ||
    run.executionDigest !== sha256(canonicalJson(executionPayload(run))) ||
    run.contentDigest !==
      sha256(
        canonicalJson({
          ...executionPayload(run),
          provenance: isRecord(run.provenance) ? { ...run.provenance } : run.provenance,
        }),
      )
  )
    return false;
  return true;
}

function numberField(value, keys) {
  for (const key of keys) {
    const number = finiteNumber(value?.[key]);
    if (number !== null) return number;
  }
  return null;
}

function percentileMicros(values, ratio) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const ordered = values.filter((value) => finiteNumber(value) !== null).toSorted((a, b) => a - b);
  if (ordered.length !== values.length) return null;
  const index = Math.min(ordered.length - 1, Math.max(0, Math.ceil(ordered.length * ratio) - 1));
  return ordered[index] ?? null;
}

function phaseTotal(value, phases) {
  if (!isRecord(value)) return null;
  const numbers = phases.map((phase) => finiteNumber(value[phase]));
  if (numbers.some((number) => number === null || number < 0)) return null;
  return numbers.reduce((total, number) => total + number, 0);
}

function rawTimingEvidence(measurement, result, observed) {
  const timing = isRecord(measurement.timing)
    ? measurement.timing
    : isRecord(result.timing)
      ? result.timing
      : null;
  if (
    timing === null ||
    timing.status !== "enabled" ||
    timing.claimed !== true ||
    !["dedicated-monotonic-clock", "monotonic"].includes(timing.source)
  )
    return null;
  const samples = Array.isArray(measurement.samplesMicros)
    ? measurement.samplesMicros
    : Array.isArray(result.samplesMicros)
      ? result.samplesMicros
      : null;
  const sampledP95 = percentileMicros(samples, 0.95);
  if (sampledP95 === null || sampledP95 <= 0 || observed !== sampledP95) return null;
  const phaseSamples = Array.isArray(measurement.phaseSamples)
    ? measurement.phaseSamples
    : Array.isArray(result.phaseSamples)
      ? result.phaseSamples
      : null;
  if (
    phaseSamples === null ||
    phaseSamples.length !== samples.length ||
    samples.length < MIN_TIMING_SAMPLES
  )
    return null;
  const ratios = [];
  const eligibleCpuValues = [];
  const totalCpuValues = [];
  for (const [index, sample] of phaseSamples.entries()) {
    if (
      !isRecord(sample) ||
      !hasOnlyKeys(sample, new Set(["source", "elapsedMicros", "cpuMicros", "phases"])) ||
      sample.source !== "frame-kernel" ||
      sample.elapsedMicros !== samples[index] ||
      !nonNegativeNumber(sample.elapsedMicros) ||
      sample.elapsedMicros <= 0 ||
      !nonNegativeNumber(sample.cpuMicros) ||
      sample.cpuMicros <= 0 ||
      sample.cpuMicros > sample.elapsedMicros ||
      !isRecord(sample.phases) ||
      !hasOnlyKeys(sample.phases, new Set(CANONICAL_TRIGGER_BULK_PHASES)) ||
      !CANONICAL_TRIGGER_BULK_PHASES.every((phase) => nonNegativeNumber(sample.phases[phase]))
    )
      return null;
    const eligibleCpu = phaseTotal(sample.phases, CANONICAL_TRIGGER_BULK_PHASES);
    if (
      eligibleCpu === null ||
      eligibleCpu > sample.cpuMicros ||
      eligibleCpu > sample.elapsedMicros
    )
      return null;
    eligibleCpuValues.push(eligibleCpu);
    totalCpuValues.push(sample.cpuMicros);
    ratios.push((eligibleCpu / sample.cpuMicros) * 100);
  }
  if (ratios.length === 0) return null;
  const stableBulkCpuPercent = Math.min(...ratios);
  const maximumBulkCpuPercent = Math.max(...ratios);
  return {
    eligibleCpu: Math.min(...eligibleCpuValues),
    eligibleTiming: null,
    totalCpu: Math.min(...totalCpuValues),
    sampledP95,
    stableAcrossSamples: maximumBulkCpuPercent - stableBulkCpuPercent <= 5,
    stableBulkCpuPercent,
    sampleCount: ratios.length,
  };
}

function workloadMeasurement(measurement, result) {
  const workloadId =
    nonEmptyString(measurement.workloadId) ?? nonEmptyString(result.workloadId) ?? null;
  const variant = nonEmptyString(measurement.variant) ?? nonEmptyString(result.variant) ?? null;
  const rawStable = rawTimingEvidence(
    measurement,
    result,
    numberField(measurement, ["p95Micros", "observedP95Micros"]) ??
      numberField(result, ["p95Micros", "observedP95Micros"]),
  );
  return {
    rawStable,
    stableBulkCpu:
      rawStable === null
        ? null
        : rawStable.stableAcrossSamples && rawStable.stableBulkCpuPercent >= 50,
    stableBulkCpuPercent: rawStable?.stableBulkCpuPercent ?? null,
    stableAcrossSamples: rawStable?.stableAcrossSamples ?? false,
    variant,
    workloadId,
  };
}

function violationMeasurement(measurement, result) {
  const observed =
    numberField(measurement, ["p95Micros", "observedP95Micros"]) ??
    numberField(result, ["p95Micros", "observedP95Micros"]);
  const suppliedBudget =
    numberField(measurement, ["hardBudgetMicros", "budgetMicros"]) ??
    numberField(result, ["hardBudgetMicros", "budgetMicros"]);
  const budget = CANONICAL_TRIGGER.hardBudgetMicros;
  const metric = nonEmptyString(measurement.metric) ?? nonEmptyString(result.metric) ?? null;
  const variant = nonEmptyString(measurement.variant) ?? nonEmptyString(result.variant) ?? null;
  const workloadId = nonEmptyString(measurement.workloadId) ?? nonEmptyString(result.workloadId);
  const isCanonical =
    workloadId === CANONICAL_TRIGGER.workloadId &&
    variant === CANONICAL_TRIGGER.variant &&
    metric === CANONICAL_TRIGGER.metric &&
    suppliedBudget === CANONICAL_TRIGGER.hardBudgetMicros;
  const missPercent =
    isCanonical && observed !== null && budget > 0 ? ((observed - budget) / budget) * 100 : null;
  if (!isCanonical || missPercent === null) return null;
  const workload = workloadMeasurement(measurement, result);
  return {
    budgetMicros: budget,
    metric,
    missPercent,
    observedP95Micros: observed,
    rawEligiblePhaseCpuMicros: workload.rawStable?.eligibleCpu ?? null,
    rawEligiblePhaseTimingMicros: workload.rawStable?.eligibleTiming ?? null,
    stableBulkCpu: workload.stableBulkCpu,
    stableBulkCpuPercent: workload.stableBulkCpuPercent,
    stableAcrossSamples: workload.stableAcrossSamples,
    stableBulkCpuQualified:
      workload.workloadId !== null &&
      workload.variant === CANONICAL_TRIGGER.variant &&
      workload.rawStable !== null &&
      workload.stableAcrossSamples &&
      workload.stableBulkCpuPercent !== null &&
      workload.stableBulkCpuPercent >= NATIVE_TRIGGER_THRESHOLDS.stableBulkCpuPercent,
    workloadId: workload.workloadId ?? "unidentified workload",
    variant: workload.variant,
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
  const schemaValid = validRunSchema(value);
  const evidence = measurementEvidence(value);
  const availability = schemaValid ? value.availability : "unavailable";
  const status = schemaValid ? value.status : "unavailable";
  const dedicatedHost = schemaValid && value.dedicatedHost === true;
  const timingGate = schemaValid && value.timingGate === true;
  const environmentId =
    nonEmptyString(value.environmentId) ??
    (isRecord(value.environment) ? nonEmptyString(value.environment.environmentId) : null);
  const manifestHash = sha256String(value.manifestHash);
  const suppliedRunId = nonEmptyString(value.runId);
  const runId = suppliedRunId ?? `invalid-rerun-${index + 1}`;
  const pinnedEnvironment =
    schemaValid &&
    environmentId !== null &&
    manifestHash !== null &&
    context.manifest?.manifestHash === manifestHash;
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
    schemaValid,
    contentDigest: sha256String(value.contentDigest),
    executionDigest: sha256String(value.executionDigest),
    runId,
    runIdentityPresent: schemaValid && suppliedRunId !== null,
    stableBulkCpu: violatingMeasurement?.stableBulkCpu ?? null,
    stableBulkCpuPercent: violatingMeasurement?.stableBulkCpuPercent ?? null,
    stableAcrossSamples: violatingMeasurement?.stableAcrossSamples ?? false,
    stableBulkCpuQualified: qualifyingBulkCpu,
    status,
    timingGate,
    violationIdentity:
      violatingMeasurement === null
        ? null
        : JSON.stringify([
            environmentId,
            manifestHash,
            violatingMeasurement.workloadId,
            violatingMeasurement.metric,
            violatingMeasurement.budgetMicros,
          ]),
    violatingWorkloadId: violatingMeasurement?.workloadId ?? null,
    violations: evidence.misses,
  };
}

function p405Ready(value, context) {
  if (
    !isRecord(value) ||
    !context.p405EquivalenceValid ||
    !context.p405ImplementationValid ||
    !context.p405ValueValid ||
    context.p405Binding === null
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

function crossRerunBulkCpuStable(group) {
  const percentages = group.map((run) => run.stableBulkCpuPercent);
  if (
    percentages.length < NATIVE_TRIGGER_THRESHOLDS.requiredDedicatedReruns ||
    percentages.some((percent) => finiteNumber(percent) === null)
  )
    return false;
  return (
    Math.max(...percentages) - Math.min(...percentages) <=
    NATIVE_TRIGGER_THRESHOLDS.stableBulkCpuCrossRerunPercent
  );
}

function validateComparisonPacketSource(value, options) {
  const source = value.packetSource;
  if (
    !isRecord(source) ||
    !hasOnlyKeys(source, new Set(["commit", "path", "sha256", "payloadHash"])) ||
    !commitString(source.commit) ||
    typeof source.path !== "string" ||
    source.path.length === 0 ||
    source.path.startsWith("/") ||
    source.path.split("/").includes("..") ||
    !source.path.endsWith(".json") ||
    !sha256String(source.sha256) ||
    !sha256String(source.payloadHash) ||
    !commitReachable(source.commit, options)
  )
    return false;
  const bytes = immutableBytes(source, options);
  if (bytes === null || source.sha256 !== sha256(bytes)) return false;
  const payload = { ...value };
  delete payload.packetSource;
  if (source.payloadHash !== sha256(canonicalJson(payload))) return false;
  try {
    return canonicalJson(JSON.parse(bytes.toString("utf8"))) === canonicalJson(payload);
  } catch {
    return false;
  }
}

function validateEngineComparison(value, context, triggerEvidencePresent, options) {
  if (!triggerEvidencePresent) {
    return { reason: "trigger evidence is not present", valid: false };
  }
  const binding = context.p405Binding;
  const receiptDigests = {
    p404: {
      receiptSha256: context.p404ReceiptSha256,
      artifactDigests: context.p404ArtifactDigests,
    },
    p405: {
      receiptSha256: context.p405ReceiptSha256,
      artifactDigests: context.p405ArtifactDigests,
    },
  };
  const identicalInputs = isRecord(value?.identicalInputs) ? value.identicalInputs : null;
  const inputDigest = identicalInputs === null ? null : sha256(canonicalJson(identicalInputs));
  if (
    !isRecord(value) ||
    binding === null ||
    !hasOnlyKeys(
      value,
      new Set([
        "schemaVersion",
        "ticket",
        "status",
        "comparisonPerformed",
        "packetSource",
        "sourceReceipts",
        "implementation",
        "identicalInputs",
        "thresholds",
        "engines",
        "fallback",
        "conformance",
      ]),
    ) ||
    value.schemaVersion !== NATIVE_GATE_SCHEMA_VERSION ||
    value.ticket !== "P4-06" ||
    value.status !== "passed" ||
    value.comparisonPerformed !== true ||
    !validateComparisonPacketSource(value, options) ||
    canonicalJson(value.sourceReceipts) !== canonicalJson(receiptDigests) ||
    canonicalJson(value.implementation) !== canonicalJson(binding) ||
    identicalInputs === null ||
    !hasOnlyKeys(
      identicalInputs,
      new Set(["manifestHash", "semanticHash", "semanticInputsHash", "profileId", "routeHash"]),
    ) ||
    identicalInputs.manifestHash !== context.p404Manifest?.manifestHash ||
    identicalInputs.semanticHash !== binding.semanticHash ||
    identicalInputs.semanticInputsHash !== binding.semanticInputsHash ||
    identicalInputs.profileId !== binding.profileId ||
    identicalInputs.routeHash !== binding.routeHash ||
    !isRecord(value.thresholds) ||
    canonicalJson(value.thresholds) !== canonicalJson(ENGINE_COMPARISON_THRESHOLDS) ||
    !Array.isArray(value.engines) ||
    value.engines.length !== 3
  )
    return { reason: "comparison packet is incomplete or not immutably bound", valid: false };

  const metricKeys = new Set([
    "sampleCount",
    "violatingP95Micros",
    "violatingP99Micros",
    "eligibleGeometricMeanMicros",
    "commonP95Micros",
    "bridgeMicros",
    "coldStartP95Micros",
    "rssBytes",
    "artifactMatrixPercent",
  ]);
  const engineIds = new Set();
  for (const engine of value.engines) {
    if (
      !isRecord(engine) ||
      !hasOnlyKeys(
        engine,
        new Set(["id", "role", "status", "inputDigest", "outputHash", "metrics"]),
      ) ||
      !nonEmptyString(engine.id) ||
      engineIds.has(engine.id) ||
      !["reference", "candidate"].includes(engine.role) ||
      engine.status !== "passed" ||
      engine.inputDigest !== inputDigest ||
      !sha256String(engine.outputHash) ||
      !isRecord(engine.metrics) ||
      !hasOnlyKeys(engine.metrics, metricKeys) ||
      Object.keys(engine.metrics).length !== metricKeys.size ||
      !Number.isSafeInteger(engine.metrics.sampleCount) ||
      engine.metrics.sampleCount < ENGINE_COMPARISON_THRESHOLDS.minimumSamples ||
      ![
        "violatingP95Micros",
        "violatingP99Micros",
        "eligibleGeometricMeanMicros",
        "commonP95Micros",
      ].every((key) => finiteNumber(engine.metrics[key]) !== null && engine.metrics[key] > 0) ||
      !["bridgeMicros", "coldStartP95Micros", "rssBytes"].every((key) =>
        nonNegativeNumber(engine.metrics[key]),
      ) ||
      !nonNegativeNumber(engine.metrics.artifactMatrixPercent) ||
      engine.metrics.artifactMatrixPercent > 100
    )
      return { reason: "comparison engines lack raw identical-input metrics", valid: false };
    engineIds.add(engine.id);
  }
  const requiredEngineIds = new Set(["typescript-reference", "rust-node-api", "rust-wasm"]);
  if (
    engineIds.size !== requiredEngineIds.size ||
    [...requiredEngineIds].some((id) => !engineIds.has(id)) ||
    value.engines.filter((engine) => engine.role === "reference").length !== 1 ||
    value.engines.filter((engine) => engine.role === "candidate").length !== 2
  )
    return {
      reason: "comparison must include exactly one TypeScript reference and two candidates",
      valid: false,
    };
  const reference = value.engines.find((engine) => engine.id === "typescript-reference");
  if (reference?.role !== "reference") {
    return { reason: "TypeScript reference engine is missing", valid: false };
  }
  const candidates = value.engines.filter((engine) => engine.role === "candidate");
  for (const candidate of candidates) {
    const referenceMetrics = reference.metrics;
    const candidateMetrics = candidate.metrics;
    if (
      percentageImprovement(
        referenceMetrics.violatingP95Micros,
        candidateMetrics.violatingP95Micros,
      ) < ENGINE_COMPARISON_THRESHOLDS.violatingP95ImprovementPercent ||
      percentageImprovement(
        referenceMetrics.violatingP99Micros,
        candidateMetrics.violatingP99Micros,
      ) < ENGINE_COMPARISON_THRESHOLDS.violatingP99ImprovementPercent ||
      percentageImprovement(
        referenceMetrics.eligibleGeometricMeanMicros,
        candidateMetrics.eligibleGeometricMeanMicros,
      ) < ENGINE_COMPARISON_THRESHOLDS.eligibleGeometricMeanImprovementPercent ||
      ((candidateMetrics.commonP95Micros - referenceMetrics.commonP95Micros) /
        referenceMetrics.commonP95Micros) *
        100 >
        ENGINE_COMPARISON_THRESHOLDS.commonRegressionPercent ||
      (candidateMetrics.bridgeMicros / candidateMetrics.violatingP95Micros) * 100 >
        ENGINE_COMPARISON_THRESHOLDS.bridgeCostPercent ||
      candidateMetrics.coldStartP95Micros - referenceMetrics.coldStartP95Micros >
        ENGINE_COMPARISON_THRESHOLDS.coldStartIncreaseMicros ||
      candidateMetrics.rssBytes - referenceMetrics.rssBytes >
        ENGINE_COMPARISON_THRESHOLDS.residentMemoryIncreaseBytes ||
      candidateMetrics.artifactMatrixPercent !== ENGINE_COMPARISON_THRESHOLDS.artifactMatrixPercent
    )
      return { reason: "native candidate fails one or more promotion thresholds", valid: false };
  }
  if (
    !isRecord(value.fallback) ||
    !hasOnlyKeys(
      value.fallback,
      new Set([
        "status",
        "artifactHash",
        "retainedPath",
        "panicSafe",
        "revisionRefused",
        "inputDigest",
      ]),
    ) ||
    value.fallback.status !== "passed" ||
    !sha256String(value.fallback.artifactHash) ||
    !nonEmptyString(value.fallback.retainedPath) ||
    value.fallback.panicSafe !== true ||
    value.fallback.revisionRefused !== true ||
    value.fallback.inputDigest !== inputDigest ||
    !isRecord(value.conformance) ||
    !hasOnlyKeys(
      value.conformance,
      new Set([
        "status",
        "artifactHash",
        "mismatches",
        "vectors",
        "semanticMismatches",
        "cellFrameMismatches",
        "transactionMismatches",
        "parserMismatches",
        "unicodeMismatches",
        "accessibilityMismatches",
        "adapterMismatches",
        "recoveryMismatches",
        "failureMismatches",
      ]),
    ) ||
    value.conformance.status !== "passed" ||
    !sha256String(value.conformance.artifactHash) ||
    !Number.isSafeInteger(value.conformance.vectors) ||
    value.conformance.vectors < 1 ||
    value.conformance.mismatches !== ENGINE_COMPARISON_THRESHOLDS.conformanceMismatches ||
    [
      "semanticMismatches",
      "cellFrameMismatches",
      "transactionMismatches",
      "parserMismatches",
      "unicodeMismatches",
      "accessibilityMismatches",
      "adapterMismatches",
      "recoveryMismatches",
      "failureMismatches",
    ].some(
      (key) =>
        !Number.isSafeInteger(value.conformance[key]) ||
        value.conformance[key] !== ENGINE_COMPARISON_THRESHOLDS.conformanceMismatches,
    )
  )
    return { reason: "fallback or conformance evidence is incomplete", valid: false };
  return { reason: null, valid: true };
}

export function nativeGateExitCode(decision) {
  return isRecord(decision) &&
    (decision.triggered === true ||
      decision.status === "blocked" ||
      (decision.evidenceTriggered === true && decision.engineComparison?.valid !== true))
    ? 1
    : 0;
}

export function evaluateNativeTrigger(options) {
  const context = validateLoadedPrerequisites(options);
  const p404 = context.p404;
  const p405 = context.p405;
  const rawRuns = candidateRuns(p404);
  const runs = rawRuns.map((run, index) => summarizeRun(run, index, context));
  const runIds = runs.map((run) => run.runId);
  const uniqueRunIds = new Set(runIds);
  const executionDigests = runs.map((run) => run.executionDigest).filter((value) => value !== null);
  const uniqueExecutionDigests = new Set(executionDigests);
  const contentDigests = runs.map((run) => run.contentDigest).filter((value) => value !== null);
  const uniqueContentDigests = new Set(contentDigests);
  const dedicatedRuns = runs.filter(
    (run) =>
      run.schemaValid &&
      run.dedicatedHost &&
      run.timingGate &&
      run.availability === "available" &&
      run.status === "available" &&
      run.runIdentityPresent &&
      run.pinnedEnvironment &&
      run.provenance.valid &&
      run.executionDigest !== null &&
      run.contentDigest !== null,
  );
  const environmentGroups = new Map();
  for (const run of dedicatedRuns) {
    const key = run.violationIdentity;
    if (key === null) continue;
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
      group.every((run) => run.hardBudgetMissQualified && run.stableBulkCpuQualified) &&
      crossRerunBulkCpuStable(group),
  );
  const qualifyingMisses = qualifyingEnvironmentGroups
    .flat()
    .filter((run) => run.hardBudgetMissQualified);
  const qualifyingBulkCpu = qualifyingEnvironmentGroups
    .flat()
    .filter((run) => run.stableBulkCpuQualified);
  const prerequisites = {
    p404Manifest:
      context.manifest !== null && context.p404ResultsValid && context.p404ImmutableValid,
    p404Resources: context.p404ResourcesValid,
    p404Receipt:
      context.p404ReceiptValid &&
      context.p404EntryValid &&
      context.p404ImmutableValid &&
      context.p404Accepted,
    p404Reruns: dedicatedRuns.length > 0 && uniqueRunIds.size === runIds.length,
    immutableExecutions:
      dedicatedRuns.length === rawRuns.length &&
      uniqueExecutionDigests.size === executionDigests.length &&
      uniqueContentDigests.size === contentDigests.length,
    p405Optimization: p405Ready(p405, context),
    p405Binding: context.p405Binding !== null,
    p405Receipt:
      context.p405ReceiptValid &&
      context.p405EntryValid &&
      context.p405ImmutableValid &&
      context.p405Accepted,
    spec: context.specValid,
    receiptChecks: {
      p404Entry: context.p404EntryValid,
      p404Immutable: context.p404ImmutableValid,
      p404Results: context.p404ResultsValid,
      p404Resources: context.p404ResourcesValid,
      p404Receipt: context.p404ReceiptValid,
      p405Entry: context.p405EntryValid,
      p405Immutable: context.p405ImmutableValid,
      p405Equivalence: context.p405EquivalenceValid,
      p405Value: context.p405ValueValid,
      p405Binding: context.p405Binding !== null,
      p405Receipt: context.p405ReceiptValid,
      p002Entry: context.specEntryValid,
      p002Immutable: context.specImmutableValid,
      p002Receipt: context.specReceiptValid,
    },
    receiptDigests: {
      p404: context.p404ArtifactDigests,
      p405: context.p405ArtifactDigests,
    },
    immutableAuthorization: context.immutableAuthorization,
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
  if (uniqueExecutionDigests.size !== executionDigests.length) {
    reasons.push("P4-04 reruns reuse an execution identity");
  }
  if (uniqueContentDigests.size !== contentDigests.length) {
    reasons.push("P4-04 reruns clone an execution content identity");
  }
  if (!prerequisites.p404Manifest) {
    reasons.push("P4-04 manifest/results fail the closed schema or manifest hash check");
  }
  if (!prerequisites.p404Resources) {
    reasons.push("P4-04 resource counters are unavailable, malformed, or do not match results");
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
  if (
    sameEnvironmentReruns.some((group) =>
      group.every((run) => run.hardBudgetMissQualified && run.stableBulkCpuQualified),
    ) &&
    qualifyingEnvironmentGroups.length === 0
  ) {
    reasons.push(
      `same-environment stable bulk CPU varies by more than ${NATIVE_TRIGGER_THRESHOLDS.stableBulkCpuCrossRerunPercent} percentage points across reruns`,
    );
  }
  if (!prerequisites.p405Optimization) {
    reasons.push("P4-05 ordinary-optimization evidence is conditional or unavailable");
  }
  if (!prerequisites.p405Binding) {
    reasons.push("P4-06 reruns are not bound to the accepted P4-05 implementation identity");
  }
  if (!prerequisites.immutableAuthorization?.verified) {
    reasons.push("immutable authorization requires a verified 40-hex trusted source anchor commit");
  }
  const evidenceTriggered =
    prerequisites.p404Manifest &&
    prerequisites.p404Resources &&
    prerequisites.p404Receipt &&
    prerequisites.p404Reruns &&
    prerequisites.immutableExecutions &&
    prerequisites.p405Receipt &&
    prerequisites.spec &&
    prerequisites.p405Optimization &&
    qualifyingEnvironmentGroups.length > 0;
  const comparison = validateEngineComparison(
    options.engineComparison,
    context,
    evidenceTriggered,
    options,
  );
  const triggered = evidenceTriggered && comparison.valid;
  if (evidenceTriggered && !comparison.valid) {
    reasons.push(
      "P4-06 trigger evidence is present; focus is parked until an identical-input TypeScript-vs-candidate comparison, fallback, and conformance packet is complete",
    );
  }
  const status = evidenceTriggered ? (triggered ? "triggered" : "blocked") : "not-triggered";
  return {
    evidenceStatus: evidenceTriggered ? (triggered ? "available" : "blocked") : "unavailable",
    evidenceTriggered,
    prerequisites,
    reasons: [...new Set(reasons)],
    required: {
      dedicatedHostReruns: NATIVE_TRIGGER_THRESHOLDS.requiredDedicatedReruns,
      hardBudgetMissPercent: NATIVE_TRIGGER_THRESHOLDS.hardBudgetMissPercent,
      stableBulkCpuPercent: NATIVE_TRIGGER_THRESHOLDS.stableBulkCpuPercent,
      stableBulkCpuCrossRerunPercent: NATIVE_TRIGGER_THRESHOLDS.stableBulkCpuCrossRerunPercent,
    },
    runs,
    engineComparison: comparison,
    status,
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
Stable bulk CPU is eligible frame-kernel CPU divided by total frame-kernel CPU
from the same elapsed samples; the two reruns must stay within **5 percentage
points**.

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
- trusted source anchor: ${decision.prerequisites.immutableAuthorization?.anchor ?? "unavailable"}
- immutable authorization: ${decision.prerequisites.immutableAuthorization?.verified ? "verified" : "unavailable"}
- engine comparison packet: ${decision.engineComparison?.valid ? "complete" : "required before promotion"}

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
    status: decision.evidenceTriggered ? "blocked" : decision.status,
    comparisonPerformed: decision.engineComparison?.valid === true,
    trigger: decision,
    decision: decision.evidenceTriggered ? "parked-before-promotion" : "retain-typescript",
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
    immutableAuthorization: decision.prerequisites.immutableAuthorization ?? null,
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
    p404Ticket: prerequisites.p404.ticket,
    p405Ticket: prerequisites.p405.ticket,
    p404ImplementationCommit: prerequisites.p404.implementationCommit,
    p405ImplementationCommit: prerequisites.p405.implementationCommit,
    specTicket: prerequisites.specTicket,
    ticketAcceptance: {
      p404: prerequisites.p404.accepted,
      p405: prerequisites.p405.accepted,
      p002:
        prerequisites.specTicket?.state === "accepted" &&
        prerequisites.specTicket?.gate === "passed",
    },
    authority: prerequisites.authority.value,
    specEvidence: prerequisites.spec,
    specReceipt: prerequisites.specReceipt,
    specEntry: prerequisites.specEntry,
    specImmutableSources: prerequisites.specImmutableSources,
    specImplementationCommit: prerequisites.specImplementationCommit,
    repoRoot: resolve(dirname(import.meta.filename), "../.."),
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
  process.exitCode = nativeGateExitCode(result.decision);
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
