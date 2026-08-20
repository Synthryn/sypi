#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { auditQuality, collectQualityInput } from "./check-quality.mjs";
import { auditSecurity, collectSecurityInput } from "./check-security.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
export const RELEASE_LAB_CASES_PATH = join(
  ROOT,
  "packages/sytui-testing/test/fixtures/release-lab-cases.json",
);
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const PLATFORM_PATTERN = /^(?:darwin|linux|win32)$/u;
const ARCHITECTURES = new Set([
  "arm",
  "arm64",
  "ia32",
  "ppc64",
  "ppc64le",
  "riscv64",
  "s390x",
  "x64",
]);
const MATRICES = new Set(["terminal", "accessibility", "install"]);
const STATUSES = new Set(["passed", "failed", "conditional", "unavailable"]);
const MAX_CASES = 64;
const CASE_KINDS = new Map([
  ["terminal", new Set(["physical-route"])],
  ["accessibility", new Set(["bridge-free-pty", "native-bridge"])],
  [
    "install",
    new Set(["manifest-audit", "manifest-negative", "upgrade-recovery", "packed-install"]),
  ],
]);
const REQUIRED_COVERAGE = new Set([
  "terminal-route",
  "terminal-color",
  "terminal-brand",
  "accessibility-tree",
  "accessibility-screenshot",
  "accessibility-profile",
  "install-audit",
  "install-refusal",
  "install-upgrade-recovery",
  "install-packed-install",
]);
const SOURCE_PATHS = Object.freeze({
  terminal: Object.freeze([
    "packages/sytui-host-node/src/capability.ts",
    "packages/sytui-host-node/src/host-node.ts",
    "packages/sytui-host-node/src/platform-adapter.ts",
    "packages/sytui-host-node/src/session.ts",
  ]),
  "bridge-free-pty": Object.freeze([
    "packages/sytui-core/src/accessibility.ts",
    "packages/sytui-core/src/index.ts",
  ]),
  "native-bridge": Object.freeze([
    "packages/sytui-core/src/accessibility-bridge.ts",
    "packages/sytui-host-node/src/accessibility-host.ts",
  ]),
  install: Object.freeze(["scripts/sytui/check-quality.mjs", "scripts/sytui/check-security.mjs"]),
});
const ACCESSIBILITY_RUNNER = "tsx";
const ACCESSIBILITY_RUNNER_PACKAGE = join(ROOT, "node_modules/tsx/package.json");
const ACCESSIBILITY_PROBE_SCRIPT = join(ROOT, "scripts/sytui/release-lab-executor.mjs");
const ACCESSIBILITY_PROBE_ARGUMENT = "--accessibility-probe";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireRecord(value, label) {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  return value;
}

function requireString(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

function requireArray(value, label) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${label} must be a non-empty array`);
  }
  return value;
}

function requireDate(value, label) {
  const date = requireString(value, label);
  if (!DATE_PATTERN.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw new Error(`${label} must be an ISO calendar date`);
  }
  return date;
}

function requireExactKeys(value, keys, label) {
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`${label} has unknown field ${key}`);
  }
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) throw new Error(`${label}.${key} is required`);
  }
}

function requireStatus(value, label) {
  const status = requireString(value, label);
  if (!STATUSES.has(status)) throw new Error(`${label} has unsupported status ${status}`);
  return status;
}

function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
      .join(",")}}`;
  }
  if (value === undefined) return "undefined";
  return JSON.stringify(value);
}

export function sha256Text(value) {
  return createHash("sha256").update(value).digest("hex");
}

function digestJson(value) {
  return sha256Text(canonicalize(value));
}

function readJson(path, label) {
  if (!existsSync(path)) throw new Error(`${label} is missing at ${path}`);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(
      `${label} is malformed: ${error instanceof Error ? error.message : String(error)}`,
      {
        cause: error,
      },
    );
  }
}

function requireUniqueIds(values, label) {
  const ids = new Set();
  values.forEach((value, index) => {
    const id = requireString(value.id, `${label}[${index}].id`);
    if (ids.has(id)) throw new Error(`${label} has duplicate id ${id}`);
    ids.add(id);
  });
  return ids;
}

function validateOracle(oracle, item, index) {
  const value = requireRecord(oracle, `release case ${index}.oracle`);
  const status = requireStatus(value.status, `release case ${item.id}.oracle.status`);
  if (item.matrix === "terminal") {
    requireExactKeys(value, ["status", "routeObserved", "physicalClaim"], `oracle ${item.id}`);
    if (status !== "conditional") {
      throw new Error(`physical route oracle ${item.id} must remain conditional`);
    }
    if (value.routeObserved !== false || value.physicalClaim !== false) {
      throw new Error(`physical route oracle ${item.id} must not claim a route`);
    }
    return value;
  }
  if (item.kind === "bridge-free-pty") {
    requireExactKeys(
      value,
      ["status", "bridgeUsed", "nativeClaim", "focusedNodeId"],
      `oracle ${item.id}`,
    );
    if (status !== "passed" || value.bridgeUsed !== false || value.nativeClaim !== false) {
      throw new Error(`bridge-free PTY oracle ${item.id} must pass without a native claim`);
    }
    requireString(value.focusedNodeId, `oracle ${item.id}.focusedNodeId`);
    return value;
  }
  if (item.kind === "native-bridge") {
    requireExactKeys(value, ["status", "bridgeUsed", "nativeClaim"], `oracle ${item.id}`);
    if (status !== "unavailable" || value.bridgeUsed !== false || value.nativeClaim !== false) {
      throw new Error(`native bridge oracle ${item.id} must fail closed as unavailable`);
    }
    return value;
  }
  if (item.kind === "upgrade-recovery" || item.kind === "packed-install") {
    requireExactKeys(value, ["status", "supported"], `oracle ${item.id}`);
    if (status !== "unavailable" || value.supported !== false) {
      throw new Error(`release capability oracle ${item.id} must remain unavailable`);
    }
    return value;
  }
  if (item.kind === "manifest-audit") {
    requireExactKeys(
      value,
      ["status", "securityPass", "qualityPass", "lifecycleHooks", "externalDependencies"],
      `oracle ${item.id}`,
    );
    if (
      status !== "passed" ||
      value.securityPass !== true ||
      value.qualityPass !== true ||
      value.lifecycleHooks !== 0 ||
      value.externalDependencies !== 0
    ) {
      throw new Error(`install audit oracle ${item.id} does not require a clean offline manifest`);
    }
    return value;
  }
  requireExactKeys(
    value,
    ["status", "rejected", "securityRule", "qualityRule"],
    `oracle ${item.id}`,
  );
  if (
    status !== "passed" ||
    value.rejected !== true ||
    value.securityRule !== "SYTUI-INSTALL-HOOK" ||
    value.qualityRule !== "SYTUI-INSTALL-HOOK"
  ) {
    throw new Error(`install negative oracle ${item.id} does not require checker rejection`);
  }
  return value;
}

function validateCase(item, index) {
  const value = requireRecord(item, `release case ${index}`);
  const id = requireString(value.id, `release case ${index}.id`);
  const matrix = requireString(value.matrix, `release case ${id}.matrix`);
  if (!MATRICES.has(matrix)) throw new Error(`release case ${id} has unsupported matrix ${matrix}`);
  const kind = requireString(value.kind, `release case ${id}.kind`);
  if (!CASE_KINDS.get(matrix)?.has(kind)) {
    throw new Error(`release case ${id} has unsupported kind ${kind}`);
  }
  const boundary = requireString(value.boundary, `release case ${id}.boundary`);
  const coverage = requireString(value.coverage, `release case ${id}.coverage`);
  const nextCommand = requireString(value.nextCommand, `release case ${id}.nextCommand`);
  if (matrix === "terminal") {
    requireExactKeys(
      value,
      [
        "id",
        "matrix",
        "kind",
        "boundary",
        "coverage",
        "platform",
        "architecture",
        "route",
        "oracle",
        "nextCommand",
      ],
      `release case ${id}`,
    );
    const platform = requireString(value.platform, `release case ${id}.platform`);
    if (!PLATFORM_PATTERN.test(platform))
      throw new Error(`release case ${id} has invalid platform`);
    const architecture = requireString(value.architecture, `release case ${id}.architecture`);
    if (!ARCHITECTURES.has(architecture)) {
      throw new Error(`release case ${id} has invalid architecture ${architecture}`);
    }
    requireString(value.route, `release case ${id}.route`);
  } else {
    requireExactKeys(
      value,
      ["id", "matrix", "kind", "boundary", "coverage", "oracle", "nextCommand"],
      `release case ${id}`,
    );
  }
  if (!REQUIRED_COVERAGE.has(coverage)) {
    throw new Error(`release case ${id} has unsupported coverage ${coverage}`);
  }
  validateOracle(value.oracle, value, index);
  return Object.freeze({ ...value, boundary, coverage, nextCommand });
}

export function validateReleaseLabCases(input) {
  const cases = requireRecord(input, "release lab cases");
  requireExactKeys(
    cases,
    ["schemaVersion", "ticket", "contractRevision", "testDate", "executionPolicy", "cases"],
    "release lab cases",
  );
  if (cases.schemaVersion !== 1) throw new Error("release lab cases schemaVersion must be 1");
  if (cases.ticket !== "P4-02") throw new Error("release lab cases ticket must be P4-02");
  requireString(cases.contractRevision, "release lab cases contractRevision");
  requireDate(cases.testDate, "release lab cases testDate");
  const policy = requireRecord(cases.executionPolicy, "release lab executionPolicy");
  requireExactKeys(policy, ["network", "credentials", "installHooks"], "executionPolicy");
  if (policy.network !== false || policy.credentials !== false || policy.installHooks !== false) {
    throw new Error(
      "release lab execution policy must be credentialless, networkless, and hookless",
    );
  }
  const entries = requireArray(cases.cases, "release lab cases cases");
  if (entries.length > MAX_CASES) throw new Error(`release lab cases cases exceeds ${MAX_CASES}`);
  requireUniqueIds(entries, "release lab cases cases");
  const validated = entries.map(validateCase);
  const coverage = new Set(validated.map((item) => item.coverage));
  for (const required of REQUIRED_COVERAGE) {
    if (!coverage.has(required)) {
      throw new Error(`release lab cases are missing required coverage ${required}`);
    }
  }
  if (!validated.some((item) => item.matrix === "terminal")) {
    throw new Error("release lab cases must include a terminal matrix");
  }
  if (!validated.some((item) => item.matrix === "accessibility")) {
    throw new Error("release lab cases must include an accessibility matrix");
  }
  if (!validated.some((item) => item.matrix === "install")) {
    throw new Error("release lab cases must include an install matrix");
  }
  return Object.freeze({
    schemaVersion: 1,
    ticket: cases.ticket,
    contractRevision: cases.contractRevision,
    testDate: cases.testDate,
    executionPolicy: Object.freeze({ ...policy }),
    cases: Object.freeze(validated),
  });
}

export function loadReleaseLabCases(options = {}) {
  const casesPath = options.casesPath ?? RELEASE_LAB_CASES_PATH;
  const cases = readJson(casesPath, "release lab cases");
  return {
    cases,
    casesPath,
    fixtureDigest: digestJson(cases),
  };
}

function sourcePathsFor(item) {
  if (item.matrix === "terminal") return SOURCE_PATHS.terminal;
  return SOURCE_PATHS[item.kind] ?? SOURCE_PATHS.install;
}

function fileDigest(path) {
  if (!existsSync(path)) return null;
  return sha256Text(readFileSync(path));
}

function implementationEvidence(item) {
  const sources = sourcePathsFor(item).map((path) => ({
    path,
    sha256: fileDigest(join(ROOT, path)),
  }));
  return {
    sources,
    missingSources: sources.filter((source) => source.sha256 === null).map((source) => source.path),
    implementationDigest: digestJson(sources),
  };
}

function commandEvidence(command) {
  return {
    command,
    commandDigest: digestJson(command),
  };
}

function baseEvidence(item, fixtureDigest, policy, routeEvidence = null) {
  const implementation = implementationEvidence(item);
  return {
    fixtureDigest,
    caseDigest: digestJson(item),
    oracleDigest: digestJson(item.oracle),
    implementationDigest: implementation.implementationDigest,
    implementationSources: implementation.sources,
    missingSources: implementation.missingSources,
    policyDigest: digestJson(policy),
    routeEvidenceDigest: routeEvidence === null ? null : digestJson(routeEvidence),
  };
}

function blocker(item, reason) {
  return {
    id: `release-case:${item.id}`,
    caseId: item.id,
    reason,
    nextCommand: item.nextCommand,
  };
}

function compareOracle(oracle, observed) {
  return Object.entries(oracle).every(([key, value]) => observed[key] === value);
}

function finalizeCase(item, evidence, observed, reason, command = null, oracle = item.oracle) {
  const matchesOracle = compareOracle(oracle, observed);
  const boundEvidence = { ...evidence, oracleDigest: digestJson(oracle) };
  const execution = {
    status: observed.status,
    reason,
    command: command?.command ?? null,
    commandDigest: command?.commandDigest ?? digestJson([]),
    implementationDigest: boundEvidence.implementationDigest,
    implementationSources: boundEvidence.implementationSources,
  };
  const executionDigest = digestJson({ execution, observed, oracle });
  const completeEvidence = {
    ...boundEvidence,
    command: execution.command,
    commandDigest: execution.commandDigest,
    executionDigest,
  };
  const needsBlocker = observed.status !== "passed" || !matchesOracle;
  return {
    id: item.id,
    matrix: item.matrix,
    kind: item.kind,
    boundary: item.boundary,
    coverage: item.coverage,
    platform: item.platform ?? null,
    architecture: item.architecture ?? null,
    route: item.route ?? null,
    status: observed.status,
    oracle,
    observed,
    match: matchesOracle,
    reason,
    nextCommand: observed.status === "passed" && matchesOracle ? "none" : item.nextCommand,
    blocker: needsBlocker ? blocker(item, reason) : null,
    evidence: completeEvidence,
    evidenceDigest: digestJson(completeEvidence),
  };
}

function executePhysicalRoute(item, fixtureDigest, policy, routeEvidence = []) {
  const evidence = baseEvidence(item, fixtureDigest, policy, routeEvidence);
  const admitted =
    item.coverage === "terminal-route" &&
    routeEvidence.some(
      (candidate) =>
        isRecord(candidate) &&
        candidate.status === "available" &&
        candidate.platform === item.platform &&
        candidate.architecture === item.architecture &&
        candidate.route === item.route,
    );
  const observed = {
    status: admitted
      ? "passed"
      : evidence.missingSources.length === 0
        ? "conditional"
        : "unavailable",
    routeObserved: admitted,
    ptyObserved: admitted,
    physicalClaim: admitted,
    coverage: item.coverage,
    coverageObserved: admitted,
    capabilityDisabled: !admitted,
    observation: admitted
      ? "authenticated route evidence was bound to this release cell"
      : "no physical PTY, ConPTY, or multiplexer route was opened",
  };
  const reason = admitted
    ? "authenticated Tier B route evidence was bound to this release cell"
    : evidence.missingSources.length === 0
      ? "physical route evidence is unavailable in a credentialless local execution"
      : `route boundary source is missing: ${evidence.missingSources.join(", ")}`;
  const oracle = admitted
    ? { ...item.oracle, status: "passed", routeObserved: true, physicalClaim: true }
    : item.oracle;
  return finalizeCase(item, evidence, observed, reason, null, oracle);
}

function validateRouteEvidence(value) {
  if (!Array.isArray(value)) throw new Error("release lab route evidence must be an array");
  value.forEach((candidate, index) => {
    const evidence = requireRecord(candidate, `release lab route evidence ${index}`);
    requireExactKeys(
      evidence,
      ["targetId", "platform", "architecture", "route", "status", "evidence"],
      `release lab route evidence ${index}`,
    );
    requireString(evidence.targetId, `release lab route evidence ${index}.targetId`);
    requireString(evidence.platform, `release lab route evidence ${index}.platform`);
    requireString(evidence.architecture, `release lab route evidence ${index}.architecture`);
    requireString(evidence.route, `release lab route evidence ${index}.route`);
    if (evidence.status !== "available") {
      throw new Error(`release lab route evidence ${index} is not an admitted target`);
    }
    const attestation = requireRecord(
      evidence.evidence,
      `release lab route evidence ${index}.evidence`,
    );
    if (attestation.attestationStatus !== "verified") {
      throw new Error(`release lab route evidence ${index} is not attested`);
    }
    requireString(
      attestation.attestationTrustAnchorDigest,
      `release lab route evidence ${index}.evidence.attestationTrustAnchorDigest`,
    );
    requireString(
      attestation.attestationTrustRootDigest,
      `release lab route evidence ${index}.evidence.attestationTrustRootDigest`,
    );
  });
  return value;
}

function minimalEnvironment() {
  return {
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    HOME: process.env.HOME ?? "/tmp",
    PATH: process.env.PATH ?? "",
    SYPI_OFFLINE: "1",
    TERM: "xterm-256color",
  };
}

function executeBridgeFreeAccessibility(item, fixtureDigest, policy) {
  const evidence = baseEvidence(item, fixtureDigest, policy);
  const command = [
    "--import",
    ACCESSIBILITY_RUNNER,
    ACCESSIBILITY_PROBE_SCRIPT,
    ACCESSIBILITY_PROBE_ARGUMENT,
  ];
  const commandInfo = commandEvidence([process.execPath, ...command]);
  if (evidence.missingSources.length > 0) {
    return finalizeCase(
      item,
      evidence,
      {
        status: "unavailable",
        bridgeUsed: false,
        nativeClaim: false,
        coverage: item.coverage,
        coverageObserved: false,
        capabilityDisabled: true,
      },
      `accessibility boundary source is missing: ${evidence.missingSources.join(", ")}`,
      commandInfo,
    );
  }
  if (!existsSync(ACCESSIBILITY_RUNNER_PACKAGE)) {
    return finalizeCase(
      item,
      evidence,
      {
        status: "unavailable",
        bridgeUsed: false,
        nativeClaim: false,
        coverage: item.coverage,
        coverageObserved: false,
        capabilityDisabled: true,
      },
      "credentialless TypeScript runner is unavailable",
      commandInfo,
    );
  }
  const result = spawnSync(process.execPath, command, {
    cwd: ROOT,
    encoding: "utf8",
    env: minimalEnvironment(),
    timeout: 30_000,
  });
  const stdout = result.stdout ?? "";
  const lines = stdout
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.length > 0);
  let parsed = null;
  let parseError = null;
  try {
    const last = lines.at(-1);
    if (last !== undefined) parsed = JSON.parse(last);
  } catch (error) {
    parsed = null;
    parseError = error instanceof Error ? error.message : String(error);
  }
  if (
    result.error !== undefined ||
    result.status !== 0 ||
    !isRecord(parsed) ||
    parsed.ok !== true ||
    parsed.focusedNodeId !== "2" ||
    !Array.isArray(parsed.lines) ||
    typeof parsed.semanticHash !== "string" ||
    !SHA256_PATTERN.test(parsed.semanticHash)
  ) {
    const detail =
      result.error?.message ??
      parseError ??
      (result.stderr || "accessibility projection did not produce a valid result").trim();
    return finalizeCase(
      item,
      evidence,
      {
        status: "unavailable",
        bridgeUsed: false,
        nativeClaim: false,
        coverage: item.coverage,
        coverageObserved: false,
        capabilityDisabled: true,
      },
      detail,
      commandInfo,
    );
  }
  return finalizeCase(
    item,
    evidence,
    {
      status: "passed",
      bridgeUsed: false,
      nativeClaim: false,
      coverage: item.coverage,
      coverageObserved: true,
      capabilityDisabled: false,
      focusedNodeId: parsed.focusedNodeId,
      lineCount: parsed.lines.length,
      semanticHash: parsed.semanticHash,
    },
    "native-free accessibility projection passed through the production core boundary",
    commandInfo,
  );
}

function executeNativeAccessibility(item, fixtureDigest, policy) {
  const evidence = baseEvidence(item, fixtureDigest, policy);
  const observed = {
    status: "unavailable",
    bridgeUsed: false,
    nativeClaim: false,
    coverage: item.coverage,
    coverageObserved: false,
    capabilityDisabled: true,
  };
  const reason =
    evidence.missingSources.length === 0
      ? "no cooperating native accessibility host is configured"
      : `native accessibility boundary source is missing: ${evidence.missingSources.join(", ")}`;
  return finalizeCase(item, evidence, observed, reason);
}

function executeUnsupportedInstall(item, fixtureDigest, policy) {
  const evidence = baseEvidence(item, fixtureDigest, policy);
  return finalizeCase(
    item,
    evidence,
    {
      status: "unavailable",
      supported: false,
      coverage: item.coverage,
      coverageObserved: false,
      capabilityDisabled: true,
    },
    `${item.coverage} verification is not implemented in the credentialless runner`,
  );
}

function countManifestFacts(input) {
  let lifecycleHooks = 0;
  let externalDependencies = 0;
  for (const file of input.packageFiles ?? input.packageManifests ?? []) {
    const manifest = isRecord(file.manifest) ? file.manifest : {};
    const scripts = isRecord(manifest.scripts) ? manifest.scripts : {};
    lifecycleHooks += ["preinstall", "install", "postinstall", "prepare"].filter((name) =>
      Object.hasOwn(scripts, name),
    ).length;
    const dependencies = {
      ...(isRecord(manifest.dependencies) ? manifest.dependencies : {}),
      ...(isRecord(manifest.devDependencies) ? manifest.devDependencies : {}),
      ...(isRecord(manifest.peerDependencies) ? manifest.peerDependencies : {}),
    };
    externalDependencies += Object.keys(dependencies).filter(
      (name) => !name.startsWith("@sytui/"),
    ).length;
  }
  return { lifecycleHooks, externalDependencies };
}

function cloneWithInstallHook(input) {
  const cloned = structuredClone(input);
  const first = cloned.packageFiles?.[0] ?? cloned.packageManifests?.[0];
  if (!isRecord(first) || !isRecord(first.manifest))
    throw new Error("package manifest is unavailable");
  first.manifest.scripts = { postinstall: "node download.js" };
  return cloned;
}

function executeInstallAudit(item, fixtureDigest, policy) {
  const evidence = baseEvidence(item, fixtureDigest, policy);
  try {
    const securityInput = collectSecurityInput(ROOT);
    const qualityInput = collectQualityInput(ROOT);
    const security = auditSecurity(securityInput);
    const quality = auditQuality(qualityInput);
    const facts = countManifestFacts(qualityInput);
    const observed = {
      status:
        security.pass &&
        quality.pass &&
        facts.lifecycleHooks === 0 &&
        facts.externalDependencies === 0
          ? "passed"
          : "failed",
      securityPass: security.pass,
      qualityPass: quality.pass,
      lifecycleHooks: facts.lifecycleHooks,
      externalDependencies: facts.externalDependencies,
      network: false,
      credentials: false,
      installHooks: false,
      coverage: item.coverage,
      coverageObserved: true,
      capabilityDisabled: false,
      securityFindingsDigest: digestJson(security.findings),
      qualityFindingsDigest: digestJson(quality.findings),
    };
    const reason =
      observed.status === "passed"
        ? "security and quality install gates passed"
        : "install gate found an offline manifest violation";
    return finalizeCase(item, evidence, observed, reason);
  } catch (error) {
    return finalizeCase(
      item,
      evidence,
      {
        status: "unavailable",
        securityPass: false,
        qualityPass: false,
        coverage: item.coverage,
        coverageObserved: false,
        capabilityDisabled: true,
      },
      `install checker unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function executeInstallNegative(item, fixtureDigest, policy) {
  const evidence = baseEvidence(item, fixtureDigest, policy);
  try {
    const security = auditSecurity(cloneWithInstallHook(collectSecurityInput(ROOT)));
    const quality = auditQuality(cloneWithInstallHook(collectQualityInput(ROOT)));
    const securityFinding = security.findings.find(
      (finding) => finding.rule === "SYTUI-INSTALL-HOOK",
    );
    const qualityFinding = quality.findings.find(
      (finding) => finding.rule === "SYTUI-INSTALL-HOOK",
    );
    const observed = {
      status: securityFinding !== undefined && qualityFinding !== undefined ? "passed" : "failed",
      rejected: securityFinding !== undefined && qualityFinding !== undefined,
      coverage: item.coverage,
      coverageObserved: securityFinding !== undefined && qualityFinding !== undefined,
      capabilityDisabled: securityFinding === undefined || qualityFinding === undefined,
      securityRule: securityFinding?.rule ?? null,
      qualityRule: qualityFinding?.rule ?? null,
      securityFindingDigest: securityFinding === undefined ? null : digestJson(securityFinding),
      qualityFindingDigest: qualityFinding === undefined ? null : digestJson(qualityFinding),
    };
    const reason =
      observed.status === "passed"
        ? "both production install checkers rejected the injected hook"
        : "an install checker did not reject the injected hook";
    return finalizeCase(item, evidence, observed, reason);
  } catch (error) {
    return finalizeCase(
      item,
      evidence,
      {
        status: "unavailable",
        rejected: false,
        securityRule: null,
        qualityRule: null,
        coverage: item.coverage,
        coverageObserved: false,
        capabilityDisabled: true,
      },
      `install checker unavailable: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export function executeReleaseLabCase(item, fixtureDigest, policy, routeEvidence = []) {
  if (item.matrix === "terminal") {
    return executePhysicalRoute(item, fixtureDigest, policy, routeEvidence);
  }
  if (item.kind === "bridge-free-pty")
    return executeBridgeFreeAccessibility(item, fixtureDigest, policy);
  if (item.kind === "native-bridge") return executeNativeAccessibility(item, fixtureDigest, policy);
  if (item.kind === "upgrade-recovery" || item.kind === "packed-install") {
    return executeUnsupportedInstall(item, fixtureDigest, policy);
  }
  if (item.kind === "manifest-audit") return executeInstallAudit(item, fixtureDigest, policy);
  return executeInstallNegative(item, fixtureDigest, policy);
}

function releaseMarkdown(report) {
  const lines = [
    "# P4-02 release lab matrix",
    "",
    `Test date: ${report.testDate}`,
    `Fixture digest: ${report.fixtureDigest}`,
    "",
    "This credentialless, networkless matrix does not turn a host label or installed executable into a physical route claim. Physical rows remain conditional until trusted worker evidence is attached.",
    "",
    "## Cases",
    "",
    "| id | matrix | coverage | boundary | route | status | oracle match | evidence |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...report.cases.map(
      (item) =>
        `| ${item.id} | ${item.matrix} | ${item.coverage} | ${item.boundary} | ${item.route ?? "none"} | ${item.status} | ${item.match ? "yes" : "no"} | ${item.evidenceDigest} |`,
    ),
    "",
    "## Claims",
    "",
    `- physical route claims: ${report.claims.physicalRouteClaims}`,
    `- native accessibility claims: ${report.claims.nativeAccessibilityClaims}`,
    `- conditional or unavailable cases: ${report.claims.conditionalCases}`,
    `- blockers: ${report.blockers.length}`,
    "",
  ];
  return lines.join("\n");
}

function buildReport(validated, fixtureDigest, executions) {
  const failures = executions
    .filter((execution) => !execution.match)
    .map((execution) => ({
      id: execution.id,
      reason: "case observation did not match the fixture oracle",
      expected: execution.oracle,
      observed: execution.observed,
      nextCommand: execution.nextCommand,
      evidenceDigest: execution.evidenceDigest,
    }));
  const blockers = executions
    .filter(
      (execution) =>
        execution.status === "conditional" ||
        execution.status === "unavailable" ||
        !execution.match,
    )
    .map((execution) => execution.blocker);
  const physicalRouteClaims = executions.filter(
    (execution) => execution.matrix === "terminal" && execution.observed.physicalClaim === true,
  ).length;
  const nativeAccessibilityClaims = executions.filter(
    (execution) => execution.matrix === "accessibility" && execution.observed.nativeClaim === true,
  ).length;
  const conditionalCases = executions.filter(
    (execution) => execution.status === "conditional" || execution.status === "unavailable",
  ).length;
  const coverage = Object.fromEntries(
    [...REQUIRED_COVERAGE]
      .toSorted((left, right) => left.localeCompare(right))
      .map((name) => {
        const cases = executions.filter((execution) => execution.coverage === name);
        const enabled =
          cases.length > 0 && cases.every((execution) => execution.status === "passed");
        return [
          name,
          {
            status: enabled ? "enabled" : "disabled",
            caseIds: cases.map((execution) => execution.id),
            reason: enabled
              ? "all required cases passed"
              : "one or more required cases is conditional or unavailable",
          },
        ];
      }),
  );
  const status = failures.length > 0 ? "failed" : conditionalCases > 0 ? "conditional" : "passed";
  return {
    schemaVersion: 1,
    ticket: validated.ticket,
    contractRevision: validated.contractRevision,
    testDate: validated.testDate,
    fixtureDigest,
    executionPolicy: validated.executionPolicy,
    cases: executions,
    coverage,
    claims: {
      physicalRouteClaims,
      nativeAccessibilityClaims,
      conditionalCases,
    },
    failures,
    blockers,
    status,
    failClosed: true,
    nextCommand: blockers[0]?.nextCommand ?? "none",
  };
}

export async function buildReleaseLabArtifacts(lab, options = {}) {
  const validated = validateReleaseLabCases(lab.cases ?? lab);
  const fixtureDigest = lab.fixtureDigest ?? digestJson(lab.cases ?? lab);
  if (!SHA256_PATTERN.test(fixtureDigest)) throw new Error("release lab fixture digest is invalid");
  const routeEvidence = validateRouteEvidence(options.routeEvidence ?? []);
  const executions = validated.cases.map((item) =>
    executeReleaseLabCase(item, fixtureDigest, validated.executionPolicy, routeEvidence),
  );
  const report = buildReport(validated, fixtureDigest, executions);
  const evidence = {
    schemaVersion: 1,
    ticket: validated.ticket,
    testDate: validated.testDate,
    fixtureDigest,
    cases: executions.map((execution) => ({
      id: execution.id,
      caseDigest: execution.evidence.caseDigest,
      implementationDigest: execution.evidence.implementationDigest,
      implementationSources: execution.evidence.implementationSources,
      commandDigest: execution.evidence.commandDigest,
      executionDigest: execution.evidence.executionDigest,
      evidenceDigest: execution.evidenceDigest,
    })),
  };
  const failureLog = {
    schemaVersion: 1,
    ticket: validated.ticket,
    testDate: validated.testDate,
    status: report.status,
    failClosed: true,
    failures: report.failures,
    blockers: report.blockers,
    nextCommand: report.nextCommand,
  };
  return {
    "release-lab-report.json": `${JSON.stringify(report, null, 2)}\n`,
    "release-lab-evidence.json": `${JSON.stringify(evidence, null, 2)}\n`,
    "release-lab-failure-log.json": `${JSON.stringify(failureLog, null, 2)}\n`,
    "release-lab-matrix.md": `${releaseMarkdown(report)}\n`,
  };
}

function atomicWrite(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const temporaryDirectory = join(dirname(path), `.${basename(path)}.tmp-${process.pid}`);
  mkdirSync(temporaryDirectory, { recursive: true });
  try {
    const temporary = join(temporaryDirectory, basename(path));
    writeFileSync(temporary, content);
    renameSync(temporary, path);
  } finally {
    rmSync(temporaryDirectory, { force: true, recursive: true });
  }
}

export function writeReleaseLabArtifacts(outputDirectory, artifacts) {
  mkdirSync(outputDirectory, { recursive: true });
  for (const [name, content] of Object.entries(artifacts)) {
    atomicWrite(join(outputDirectory, name), content);
  }
}

function parseArguments(argv) {
  let output = null;
  let check = false;
  let caseId = null;
  let routeEvidence = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--check") {
      check = true;
      continue;
    }
    if (argument === "--output" || argument === "--case-id" || argument === "--route-evidence") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--"))
        throw new Error(`${argument} requires a value`);
      if (argument === "--output") output = resolve(value);
      else if (argument === "--case-id") caseId = value;
      else routeEvidence = resolve(value);
      index += 1;
      continue;
    }
    if (argument === "--") continue;
    throw new Error(`unknown option ${argument}`);
  }
  return { output, check, caseId, routeEvidence };
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const lab = loadReleaseLabCases();
  const validated = validateReleaseLabCases(lab.cases);
  if (options.caseId !== null) {
    const item = validated.cases.find((candidate) => candidate.id === options.caseId);
    if (item === undefined) throw new Error(`unknown release lab case ${options.caseId}`);
    process.stdout.write(
      `${JSON.stringify(executeReleaseLabCase(item, lab.fixtureDigest, validated.executionPolicy))}\n`,
    );
    return;
  }
  const routeEvidence =
    options.routeEvidence === null ? [] : readJson(options.routeEvidence, "release route evidence");
  const artifacts = await buildReleaseLabArtifacts(lab, { routeEvidence });
  if (options.output !== null && !options.check)
    writeReleaseLabArtifacts(options.output, artifacts);
  const report = JSON.parse(artifacts["release-lab-report.json"]);
  process.stdout.write(
    `${JSON.stringify({
      ticket: validated.ticket,
      output: options.output,
      checkOnly: options.check,
      files: Object.keys(artifacts),
      fixtureDigest: lab.fixtureDigest,
      status: report.status,
      physicalRouteClaims: report.claims.physicalRouteClaims,
    })}\n`,
  );
  if (report.status === "failed") process.exitCode = 1;
}

async function accessibilityProbeMain() {
  const { accessibility, createAccessibilitySnapshot } =
    await import("../../packages/sytui-core/src/index.ts");
  const state = { checked: null, disabled: false, expanded: null, selected: false };
  const snapshot = createAccessibilitySnapshot({
    sessionGeneration: 7n,
    revision: 1n,
    focusedNodeId: 2n,
    nodes: [
      {
        id: 1n,
        parentId: null,
        role: "region",
        name: "workspace",
        state,
        text: "workspace",
      },
      {
        id: 2n,
        parentId: 1n,
        role: "button",
        name: "save",
        value: "ready",
        state: { ...state, selected: true },
        actions: ["focus", "activate"],
      },
    ],
  });
  if (!snapshot.ok) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: snapshot.error.code })}\n`);
    return;
  }
  const view = accessibility.openView(snapshot.value);
  if (!view.ok) {
    process.stdout.write(`${JSON.stringify({ ok: false, code: view.error.code })}\n`);
    return;
  }
  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      focusedNodeId: view.value.focusedNodeId,
      lines: view.value.lines,
      semanticHash: view.value.semanticHash,
    })}\n`,
  );
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    if (process.argv.includes(ACCESSIBILITY_PROBE_ARGUMENT)) await accessibilityProbeMain();
    else await main();
  } catch (error) {
    process.stderr.write(
      `release-lab: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
