#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_STATE_ROOT = join(homedir(), ".sypi");
const CONTROL_ROOT = null;
const DEFAULT_OUTPUT = join(portableStateRoot(), "artifacts", "P4-05");
const REBUILD_COMMAND = "npm run sytui:build && npm run sytui:test";
const DISABLE_COMMAND = "SYTUI_DIRTY_RUNTIME=0";
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const COMMIT_PATTERN = /^[a-f0-9]{40}$/u;
const FINGERPRINT_PATTERN = /^(?:[A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})$/u;
const DIRTY_PATHS = Object.freeze(["layout", "cache", "composition", "scroll", "patch"]);
const SOURCE_BINDING_ENV = "SYTUI_P4_05_BINDING";
const PERFORMANCE_EVIDENCE_ENV = "SYTUI_P4_05_EVIDENCE";
const PERFORMANCE_AUTHORITY_FILE = "evidence-authority.json";
const PERFORMANCE_RECEIPT_SCHEMA = 2;
const PERFORMANCE_AUTHORITY_SCHEMA = 1;
const PERFORMANCE_SIGNER_POLICY = Object.freeze({
  enabled: false,
  fingerprint: null,
  gitPath: null,
  gpgHome: null,
  gpgProgram: null,
});
const PERFORMANCE_EVIDENCE_ADMISSION = Object.freeze({
  enabled: false,
  reason:
    "P4-05 performance evidence admission is disabled in production until a configuration-independent pinned signer/trust root and authenticated control root are available",
});

function canonicalRoot(value, label) {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    !isAbsolute(value) ||
    value.split(/[\\/]/u).includes("..")
  ) {
    throw new Error(`${label} must be an absolute canonical directory`);
  }
  const root = resolve(value);
  let current = root;
  while (true) {
    let stats;
    try {
      stats = lstatSync(current);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        const parent = dirname(current);
        if (parent === current) {
          throw new Error(`${label} has no existing parent directory`, { cause: error });
        }
        current = parent;
        continue;
      }
      throw error;
    }
    if (stats.isSymbolicLink()) throw new Error(`${label} must not contain symbolic links`);
    if (!stats.isDirectory()) throw new Error(`${label} must be a directory`);
    const parent = dirname(current);
    if (parent === current) return root;
    current = parent;
  }
}

function portableStateRoot(environment = process.env) {
  return canonicalRoot(
    environment.SYPI_CODING_AGENT_DIR ?? DEFAULT_STATE_ROOT,
    "SYPI_CODING_AGENT_DIR",
  );
}

function outputRoot(value) {
  return canonicalRoot(value, "P4-05 output root");
}

function compareText(left, right) {
  return left.localeCompare(right);
}

function assertPinnedControlRoot() {
  if (process.env.SYTUI_CONTROL_ROOT !== undefined) {
    throw new Error(
      "P4-05 production refuses caller-selected SYTUI_CONTROL_ROOT; use the pinned control root",
    );
  }
}
const PERFORMANCE_AUTHORITY_FIELDS = Object.freeze([
  "accepted",
  "artifactHash",
  "evidenceCommit",
  "evidenceDigest",
  "evidencePath",
  "implementationCommit",
  "implementationHash",
  "schemaVersion",
  "ticket",
]);

function fail(message) {
  process.stderr.write(`p4-05: ${message}\n`);
  process.exitCode = 1;
}

function parseArguments(argv) {
  let output = DEFAULT_OUTPUT;
  let binding = process.env[SOURCE_BINDING_ENV] ?? null;
  let evidence = process.env[PERFORMANCE_EVIDENCE_ENV] ?? null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--") continue;
    if (argument === "--output") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error("--output requires an absolute directory");
      }
      output = outputRoot(value);
      index += 1;
      continue;
    }
    if (argument === "--binding" || argument === "--implementation-binding") {
      binding = argv[index + 1] ?? null;
      index += 1;
      continue;
    }
    if (argument === "--evidence") {
      evidence = argv[index + 1] ?? null;
      index += 1;
      continue;
    }
    if (argument?.startsWith("--") === true) throw new Error(`unknown option ${argument}`);
    if (output === DEFAULT_OUTPUT) output = outputRoot(argument ?? "");
    else throw new Error("only one output directory may be supplied");
  }
  return { binding, evidence, output };
}

function sha256Text(value) {
  return createHash("sha256").update(value).digest("hex");
}

function sha256Json(value) {
  return sha256Text(JSON.stringify(value));
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJsonFile(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown read failure";
    throw new Error(`${label} is unavailable or malformed: ${detail}`, { cause: error });
  }
}

function safeRepositoryPath(path, label) {
  if (
    typeof path !== "string" ||
    path.length === 0 ||
    isAbsolute(path) ||
    path.split(/[\\/]/u).includes("..")
  ) {
    throw new Error(`${label} must be a safe repository-relative path`);
  }
  return path.replaceAll("\\", "/");
}

function immutableSourceBytes(commit, path) {
  const sourcePath = safeRepositoryPath(path, "implementation source path");
  if (!COMMIT_PATTERN.test(commit)) {
    throw new Error("implementationCommit must be a full lowercase commit SHA");
  }
  const result = spawnSync("git", ["show", `${commit}:${sourcePath}`], {
    cwd: ROOT,
    encoding: null,
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error !== undefined || result.status !== 0 || !Buffer.isBuffer(result.stdout)) {
    const detail = result.error?.message ?? result.stderr?.toString("utf8").trim();
    throw new Error(
      `implementation source ${sourcePath} is not available at immutable commit ${commit}${detail === undefined || detail.length === 0 ? "" : `: ${detail}`}`,
    );
  }
  return result.stdout;
}

function immutableCommitExists(commit) {
  if (!COMMIT_PATTERN.test(commit)) return false;
  const result = spawnSync("git", ["cat-file", "-e", `${commit}^{commit}`], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" },
  });
  return result.error === undefined && result.status === 0;
}

function assertPinnedSignature(output, fingerprint, label) {
  if (
    typeof output !== "string" ||
    typeof fingerprint !== "string" ||
    !FINGERPRINT_PATTERN.test(fingerprint)
  ) {
    throw new Error(`${label} has no valid pinned signer configuration`);
  }
  const lines = output.split(/\r?\n/u);
  const fingerprints = lines.flatMap((line) => {
    const match = /^\[GNUPG:\] VALIDSIG ([A-Fa-f0-9]{40}|[A-Fa-f0-9]{64})(?: |$)/u.exec(line);
    return match === null ? [] : [match[1].toUpperCase()];
  });
  if (fingerprints.length === 0) {
    throw new Error(`${label} is unsigned or has no valid GPG signature`);
  }
  const trusted = lines.some((line) => /^\[GNUPG:\] TRUST_(FULLY|ULTIMATE) /u.test(line));
  if (!trusted) throw new Error(`${label} has no trusted GPG signature`);
  if (!fingerprints.includes(fingerprint.toUpperCase())) {
    throw new Error(`${label} was signed by a key outside the pinned signer`);
  }
}

function verifyPinnedSignedCommit(commit, label) {
  if (
    !COMMIT_PATTERN.test(commit) ||
    !PERFORMANCE_SIGNER_POLICY.enabled ||
    PERFORMANCE_SIGNER_POLICY.fingerprint === null
  ) {
    throw new Error(
      `${label} cannot be admitted: no configuration-independent pinned signer/trust root is configured`,
    );
  }
  const { gitPath, gpgHome, gpgProgram, fingerprint } = PERFORMANCE_SIGNER_POLICY;
  if (
    typeof gitPath !== "string" ||
    !isAbsolute(gitPath) ||
    typeof gpgHome !== "string" ||
    !isAbsolute(gpgHome) ||
    typeof gpgProgram !== "string" ||
    !isAbsolute(gpgProgram) ||
    !FINGERPRINT_PATTERN.test(fingerprint)
  ) {
    throw new Error(
      `${label} cannot be admitted: no configuration-independent pinned signer/trust root is configured`,
    );
  }
  const result = spawnSync(
    gitPath,
    ["-c", `gpg.program=${String(gpgProgram)}`, "verify-commit", "--raw", commit],
    {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_SYSTEM: "/dev/null",
        GIT_NO_REPLACE_OBJECTS: "1",
        GNUPGHOME: gpgHome,
        PATH: "/usr/bin:/bin",
      },
    },
  );
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  if (result.error !== undefined || result.status !== 0) {
    throw new Error(
      `${label} is not independently trusted: its commit is unsigned or unverifiable`,
    );
  }
  assertPinnedSignature(output, fingerprint, label);
}

function workingSourceBytes(path) {
  const sourcePath = safeRepositoryPath(path, "implementation source path");
  const absolute = resolve(ROOT, sourcePath);
  const rootRelative = relative(ROOT, absolute);
  if (
    rootRelative.length === 0 ||
    rootRelative === ".." ||
    rootRelative.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(rootRelative)
  ) {
    throw new Error(`implementation source ${sourcePath} escapes the repository`);
  }
  try {
    if (lstatSync(absolute).isSymbolicLink()) {
      throw new Error("symbolic-link source path");
    }
    return readFileSync(absolute);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown read failure";
    throw new Error(
      `implementation source ${sourcePath} is unavailable in the worktree: ${detail}`,
      {
        cause: error,
      },
    );
  }
}

function digestSources(paths, bytesByPath) {
  const entries = paths
    .map((path) => [path, bytesByPath.get(path)])
    .toSorted(([left], [right]) => left.localeCompare(right));
  const hash = createHash("sha256");
  for (const [path, bytes] of entries) {
    if (!Buffer.isBuffer(bytes)) throw new Error(`immutable bytes are missing for ${path}`);
    hash.update(path, "utf8");
    hash.update("\0", "utf8");
    hash.update(bytes);
    hash.update("\0", "utf8");
  }
  return hash.digest("hex");
}

function digestImplementation(implementationSourcePaths, implementationRunnerPaths, bytesByPath) {
  const entries = [
    ...implementationSourcePaths.map((path) => ["source", path, bytesByPath.get(path)]),
    ...implementationRunnerPaths.map((path) => ["runner", path, bytesByPath.get(path)]),
  ].toSorted(([leftKind, leftPath], [rightKind, rightPath]) =>
    `${leftKind}\0${leftPath}`.localeCompare(`${rightKind}\0${rightPath}`),
  );
  const hash = createHash("sha256");
  for (const [kind, path, bytes] of entries) {
    if (!Buffer.isBuffer(bytes)) throw new Error(`immutable bytes are missing for ${kind} ${path}`);
    hash.update(kind, "utf8");
    hash.update("\0", "utf8");
    hash.update(path, "utf8");
    hash.update("\0", "utf8");
    hash.update(bytes);
    hash.update("\0", "utf8");
  }
  return hash.digest("hex");
}

function sourcePaths(value, label) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`${label} must declare at least one path`);
  }
  const paths = value.map((path) => safeRepositoryPath(path, label));
  if (new Set(paths).size !== paths.length) throw new Error(`${label} must not contain duplicates`);
  return paths;
}

function runnerPaths(value) {
  return sourcePaths(value, "implementation runnerPaths");
}

function candidatePaths(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("implementation candidatePaths must declare at least one path");
  }
  const paths = [...value];
  if (
    new Set(paths).size !== paths.length ||
    paths.some((path) => typeof path !== "string" || !DIRTY_PATHS.includes(path))
  ) {
    throw new Error("implementation candidatePaths must be unique supported paths");
  }
  return paths;
}

function digestValue(value, label) {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    throw new Error(`${label} must be a lowercase SHA-256 digest`);
  }
  return value;
}

function currentSemanticHash() {
  const manifestPath = join(ROOT, "spec/sytui/manifest.json");
  if (!existsSync(manifestPath)) return null;
  const manifest = readJsonFile(manifestPath, "SyTUI spec manifest");
  return isRecord(manifest) && SHA256_PATTERN.test(manifest.semanticHash)
    ? manifest.semanticHash
    : null;
}

function bindingObject(value) {
  if (!isRecord(value)) throw new Error("P4-05 implementation binding must be a JSON object");
  const implementationCommit = value.implementationCommit;
  if (typeof implementationCommit !== "string" || !COMMIT_PATTERN.test(implementationCommit)) {
    throw new Error("P4-05 implementation binding requires a full implementationCommit");
  }
  const implementationId = value.implementationId;
  if (typeof implementationId !== "string" || implementationId.length === 0) {
    throw new Error("P4-05 implementation binding requires implementationId");
  }
  const source = sourcePaths(value.sourcePaths, "implementation sourcePaths");
  const artifacts =
    value.artifactPaths === undefined
      ? source
      : sourcePaths(value.artifactPaths, "implementation artifactPaths");
  if (value.runnerPaths !== undefined && value.runnerDependencies !== undefined) {
    throw new Error("implementation binding must declare runnerPaths only once");
  }
  const declaredRunnerPaths =
    value.runnerPaths === undefined ? value.runnerDependencies : value.runnerPaths;
  if (declaredRunnerPaths === undefined) {
    throw new Error("P4-05 implementation binding requires runnerPaths");
  }
  const runners = runnerPaths(declaredRunnerPaths);
  if (new Set([...source, ...runners]).size !== source.length + runners.length) {
    throw new Error("implementation sourcePaths and runnerPaths must not overlap");
  }
  const candidate = candidatePaths(value.candidatePaths);
  const immutableBytes = new Map();
  const bytesForPath = (path) => {
    const cached = immutableBytes.get(path);
    if (cached !== undefined) return cached;
    const bytes = immutableSourceBytes(implementationCommit, path);
    immutableBytes.set(path, bytes);
    return bytes;
  };
  const sourceBytes = new Map(source.map((path) => [path, bytesForPath(path)]));
  const runnerBytes = new Map(runners.map((path) => [path, bytesForPath(path)]));
  for (const path of source) {
    const immutable = sourceBytes.get(path);
    if (immutable === undefined || !immutable.equals(workingSourceBytes(path))) {
      throw new Error(
        `implementation source ${path} differs from immutable commit ${implementationCommit}`,
      );
    }
  }
  for (const path of runners) {
    const immutable = runnerBytes.get(path);
    if (immutable === undefined || !immutable.equals(workingSourceBytes(path))) {
      throw new Error(
        `implementation runner ${path} differs from immutable commit ${implementationCommit}`,
      );
    }
  }
  const sourceDigest = digestSources(source, sourceBytes);
  const runnerDigest = digestSources(runners, runnerBytes);
  const implementationDigest = digestImplementation(source, runners, immutableBytes);
  const artifactBytes = new Map(artifacts.map((path) => [path, bytesForPath(path)]));
  const artifactDigest =
    source.length === artifacts.length && source.every((path) => artifacts.includes(path))
      ? sourceDigest
      : digestSources(artifacts, artifactBytes);
  if (value.implementationHash !== undefined && value.implementationHash !== implementationDigest) {
    throw new Error(
      "implementationHash does not match immutable implementation source and runner bytes",
    );
  }
  if (value.artifactHash !== undefined && value.artifactHash !== artifactDigest) {
    throw new Error("artifactHash does not match immutable artifact source bytes");
  }
  const semanticHash = digestValue(value.semanticHash, "semanticHash");
  const observedSemanticHash = currentSemanticHash();
  if (observedSemanticHash !== null && semanticHash !== observedSemanticHash) {
    throw new Error("semanticHash does not match the immutable SyTUI spec manifest");
  }
  const semanticInputsHash = digestValue(value.semanticInputsHash, "semanticInputsHash");
  const routeHash = digestValue(value.routeHash, "routeHash");
  const profileId = value.profileId;
  if (typeof profileId !== "string" || profileId.length === 0) {
    throw new Error("profileId must be a non-empty identifier");
  }
  const rendererModule =
    value.rendererModule === undefined
      ? null
      : safeRepositoryPath(value.rendererModule, "rendererModule");
  if (rendererModule !== null && !source.includes(rendererModule)) {
    throw new Error("rendererModule must be included in immutable sourcePaths");
  }
  const normalized = {
    artifactHash: artifactDigest,
    artifactPaths: Object.freeze(artifacts),
    candidatePaths: Object.freeze(candidate),
    implementationCommit,
    implementationHash: implementationDigest,
    implementationId,
    profileId,
    rendererModule,
    runnerDigest,
    runnerPaths: Object.freeze(runners),
    semanticHash,
    semanticInputsHash,
    routeHash,
    sourceBytes,
    sourceDigest,
    sourcePaths: Object.freeze(source),
  };
  return Object.freeze({
    ...normalized,
    bindingHash: sha256Json(bindingIdentityPayload(normalized)),
  });
}

function bindingIdentityPayload(binding) {
  return {
    artifactHash: binding.artifactHash,
    artifactPaths: [...binding.artifactPaths].toSorted(compareText),
    candidatePaths: [...binding.candidatePaths].toSorted(compareText),
    implementationCommit: binding.implementationCommit,
    implementationHash: binding.implementationHash,
    implementationId: binding.implementationId,
    profileId: binding.profileId,
    rendererModule: binding.rendererModule,
    routeHash: binding.routeHash,
    runnerDigest: binding.runnerDigest,
    runnerPaths: [...binding.runnerPaths].toSorted(compareText),
    semanticHash: binding.semanticHash,
    semanticInputsHash: binding.semanticInputsHash,
    sourceDigest: binding.sourceDigest,
    sourcePaths: [...binding.sourcePaths].toSorted(compareText),
  };
}

function bindingIdentity(binding) {
  if (binding === null) return null;
  return Object.freeze({
    ...bindingIdentityPayload(binding),
    bindingHash: binding.bindingHash,
  });
}

function loadBinding(binding) {
  if (binding === null || binding === undefined) return null;
  const value =
    isRecord(binding) || typeof binding !== "string"
      ? binding
      : binding.trimStart().startsWith("{")
        ? (() => {
            try {
              return JSON.parse(binding);
            } catch (error) {
              const detail = error instanceof Error ? error.message : "unknown parse failure";
              throw new Error(`P4-05 binding is malformed: ${detail}`, { cause: error });
            }
          })()
        : readJsonFile(resolve(binding), "P4-05 binding");
  return bindingObject(value);
}

function parsePerformanceEvidenceInput(evidence) {
  if (evidence === null || evidence === undefined) return null;
  if (isRecord(evidence)) return evidence;
  if (Array.isArray(evidence)) return evidence;
  if (typeof evidence !== "string") {
    throw new Error("P4-05 performance evidence must be a receipt object or JSON file");
  }
  const trimmed = evidence.trimStart();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      return JSON.parse(evidence);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "unknown parse failure";
      throw new Error(`P4-05 performance evidence is malformed: ${detail}`, {
        cause: error,
      });
    }
  }
  return readJsonFile(resolve(evidence), "P4-05 performance evidence");
}

function performanceAuthorityPath() {
  if (CONTROL_ROOT === null) {
    throw new Error(PERFORMANCE_EVIDENCE_ADMISSION.reason);
  }
  return join(CONTROL_ROOT, "artifacts", "P4-05", PERFORMANCE_AUTHORITY_FILE);
}

function readAuthorityFile(path) {
  let stats;
  try {
    stats = lstatSync(path);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown read failure";
    throw new Error(`P4-05 performance authority is unavailable: ${path}: ${detail}`, {
      cause: error,
    });
  }
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error(`P4-05 performance authority is not a regular file: ${path}`);
  }
  return readJsonFile(path, "P4-05 performance authority");
}

function immutableJson(bytes, label) {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown parse failure";
    throw new Error(`${label} is unavailable or malformed: ${detail}`, { cause: error });
  }
}

function compareAuthorityFields(source, authority, label) {
  if (!isRecord(source)) throw new Error(`${label} is not a JSON object`);
  for (const field of PERFORMANCE_AUTHORITY_FIELDS) {
    if (JSON.stringify(source[field]) !== JSON.stringify(authority[field])) {
      throw new Error(`${label} does not match the pinned authority claims`);
    }
  }
}

function validatePerformanceAuthority(authority, receipt, binding, authorityPath) {
  if (!isRecord(authority)) {
    throw new Error(`P4-05 performance authority is unavailable: ${authorityPath}`);
  }
  if (
    authority.schemaVersion !== PERFORMANCE_AUTHORITY_SCHEMA ||
    authority.ticket !== "P4-05" ||
    authority.accepted !== true
  ) {
    throw new Error("P4-05 performance authority is not an accepted control-plane decision");
  }
  if (binding === null) {
    throw new Error("P4-05 performance evidence requires an implementation binding");
  }
  if (authority.implementationCommit !== binding.implementationCommit) {
    throw new Error("P4-05 performance authority is bound to a different implementation commit");
  }
  if (authority.implementationHash !== binding.implementationHash) {
    throw new Error("P4-05 performance authority is bound to a different implementation hash");
  }
  if (authority.artifactHash !== binding.artifactHash) {
    throw new Error("P4-05 performance authority is bound to a different artifact hash");
  }
  if (authority.evidenceCommit !== receipt.evidenceCommit) {
    throw new Error("P4-05 performance evidence commit is not authorized by the control plane");
  }
  if (authority.evidenceDigest !== receipt.evidenceDigest) {
    throw new Error("P4-05 performance evidence digest is not authorized by the control plane");
  }
  if (authority.evidencePath !== receipt.evidencePath) {
    throw new Error("P4-05 performance evidence source is not authorized by the control plane");
  }
  const authoritySource = authority.authoritySource;
  if (
    !isRecord(authoritySource) ||
    typeof authoritySource.commit !== "string" ||
    !COMMIT_PATTERN.test(authoritySource.commit) ||
    typeof authoritySource.path !== "string"
  ) {
    throw new Error(
      "P4-05 performance authority must identify a signed immutable authority source",
    );
  }
  if (authoritySource.commit === binding.implementationCommit) {
    throw new Error("P4-05 performance authority source must be independent of the implementation");
  }
  if (!immutableCommitExists(authoritySource.commit)) {
    throw new Error("P4-05 performance authority source commit is unavailable");
  }
  verifyPinnedSignedCommit(authoritySource.commit, "P4-05 performance authority source");
  const authoritySourcePath = safeRepositoryPath(authoritySource.path, "authority source path");
  const source = immutableJson(
    immutableSourceBytes(authoritySource.commit, authoritySourcePath),
    "P4-05 immutable performance authority source",
  );
  compareAuthorityFields(source, authority, "P4-05 immutable performance authority source");
  const evidenceSource = immutableJson(
    immutableSourceBytes(receipt.evidenceCommit, receipt.evidencePath),
    "P4-05 immutable performance evidence source",
  );
  if (
    !isRecord(evidenceSource) ||
    evidenceSource.evidenceDigest !== receipt.evidenceDigest ||
    JSON.stringify(evidenceSource.evidence) !== JSON.stringify(receipt.evidence)
  ) {
    throw new Error("P4-05 performance evidence bytes do not match their immutable source");
  }
  return Object.freeze({ commit: authoritySource.commit, path: authoritySourcePath });
}

function trustedPerformanceEvidence(evidence, binding, options = {}) {
  assertPinnedControlRoot();
  if (isRecord(options) && Object.hasOwn(options, "authorityPath")) {
    throw new Error(
      "P4-05 caller-controlled performance authority paths are refused; use the control-plane authority",
    );
  }
  if (evidence !== null && evidence !== undefined && !PERFORMANCE_EVIDENCE_ADMISSION.enabled) {
    throw new Error(PERFORMANCE_EVIDENCE_ADMISSION.reason);
  }
  const value = parsePerformanceEvidenceInput(evidence);
  if (value === null) {
    return Object.freeze({ authority: null, entries: Object.freeze([]) });
  }
  if (!isRecord(value)) {
    throw new Error(
      "P4-05 performance evidence must be an immutable receipt; raw or unpinned evidence is refused",
    );
  }
  if (value.schemaVersion !== PERFORMANCE_RECEIPT_SCHEMA || value.ticket !== "P4-05") {
    throw new Error("P4-05 performance evidence receipt has an unsupported schema or ticket");
  }
  if (!Array.isArray(value.evidence) || value.evidence.length === 0) {
    throw new Error("P4-05 performance evidence receipt must contain at least one workload");
  }
  const implementationCommit = value.implementationCommit;
  if (
    typeof implementationCommit !== "string" ||
    implementationCommit !== binding?.implementationCommit
  ) {
    throw new Error("P4-05 performance evidence is not bound to the implementation commit");
  }
  const implementationHash = digestValue(value.implementationHash, "implementationHash");
  const artifactHash = digestValue(value.artifactHash, "artifactHash");
  if (binding === null || implementationHash !== binding.implementationHash) {
    throw new Error("P4-05 performance evidence is not bound to immutable implementation bytes");
  }
  if (binding === null || artifactHash !== binding.artifactHash) {
    throw new Error("P4-05 performance evidence is not bound to immutable artifact bytes");
  }
  const evidenceCommit = value.evidenceCommit;
  if (typeof evidenceCommit !== "string" || !COMMIT_PATTERN.test(evidenceCommit)) {
    throw new Error("P4-05 performance evidence requires a full evidence commit");
  }
  if (evidenceCommit === implementationCommit || !immutableCommitExists(evidenceCommit)) {
    throw new Error("P4-05 performance evidence commit is not a separate immutable commit");
  }
  const evidenceDigest = digestValue(value.evidenceDigest, "evidenceDigest");
  if (evidenceDigest !== sha256Json(value.evidence)) {
    throw new Error("P4-05 performance evidence digest does not match its workload bytes");
  }
  const evidencePath = safeRepositoryPath(value.evidencePath, "performance evidence source path");
  const receipt = Object.freeze({
    artifactHash,
    evidenceCommit,
    evidenceDigest,
    evidencePath,
    implementationCommit,
    implementationHash,
  });
  const authorityPath = performanceAuthorityPath();
  const authority = readAuthorityFile(authorityPath);
  const authoritySource = validatePerformanceAuthority(authority, receipt, binding, authorityPath);
  return Object.freeze({
    authority: Object.freeze({
      ...receipt,
      authorityCommit: authoritySource.commit,
      authorityPath: authoritySource.path,
    }),
    entries: Object.freeze([...value.evidence]),
  });
}

function loadPerformanceEvidence(evidence, binding, options = {}) {
  return trustedPerformanceEvidence(evidence, binding, options).entries;
}

function performanceEvidenceFields(receipt) {
  if (receipt.authority === null || receipt.authority === undefined) return {};
  return {
    performanceAuthorityCommit: receipt.authority.authorityCommit,
    performanceAuthorityPath: receipt.authority.authorityPath,
    performanceEvidenceCommit: receipt.authority.evidenceCommit,
    performanceEvidenceDigest: receipt.authority.evidenceDigest,
    performanceEvidencePath: receipt.authority.evidencePath,
  };
}

async function rendererFunctions(binding) {
  if (binding === null || binding.rendererModule === null) return null;
  const sourceBytes = binding.sourceBytes.get(binding.rendererModule);
  const currentBytes = workingSourceBytes(binding.rendererModule);
  if (sourceBytes === undefined || !sourceBytes.equals(currentBytes)) {
    throw new Error("rendererModule working-tree bytes do not match its immutable source bytes");
  }
  const module = await import(pathToFileURL(resolve(ROOT, binding.rendererModule)));
  const cleanRender = module.cleanRender;
  const dirtyRender = module.dirtyRender;
  if (typeof cleanRender !== "function" || typeof dirtyRender !== "function") {
    throw new Error("rendererModule must export cleanRender and dirtyRender functions");
  }
  return { cleanRender, dirtyRender };
}

function equivalenceBindingFields(binding) {
  return binding === null
    ? {
        artifactHash: null,
        implementationCommit: null,
        profileId: null,
        routeHash: null,
        semanticHash: null,
        semanticInputsHash: null,
      }
    : {
        artifactHash: binding.artifactHash,
        implementationCommit: binding.implementationCommit,
        profileId: binding.profileId,
        routeHash: binding.routeHash,
        semanticHash: binding.semanticHash,
        semanticInputsHash: binding.semanticInputsHash,
      };
}

function valueBindingFields(binding) {
  return {
    ...equivalenceBindingFields(binding),
    implementationHash: binding === null ? null : binding.implementationHash,
  };
}

function implementationArtifact(equivalence, binding) {
  if (binding === null) return null;
  return {
    ...equivalence.implementation,
    artifactHash: binding.artifactHash,
    candidatePaths: binding.candidatePaths,
    artifactPaths: binding.artifactPaths,
    bindingHash: binding.bindingHash,
    implementationHash: binding.implementationHash,
    implementationCommit: binding.implementationCommit,
    implementationId: binding.implementationId,
    profileId: binding.profileId,
    routeHash: binding.routeHash,
    runnerDigest: binding.runnerDigest,
    runnerPaths: binding.runnerPaths,
    semanticHash: binding.semanticHash,
    semanticInputsHash: binding.semanticInputsHash,
    sourceDigest: binding.sourceDigest,
    sourcePaths: binding.sourcePaths,
  };
}

function implementationBindingFields(binding) {
  return { implementationBinding: bindingIdentity(binding) };
}

function readP4Environment() {
  if (CONTROL_ROOT === null) {
    return {
      availability: "unavailable",
      dedicatedHost: false,
      reason: "P4-04 control-root authority is unavailable; dirty work remains disabled",
      routeHash: null,
      timingGate: false,
    };
  }
  const path = join(CONTROL_ROOT, "artifacts", "P4-04", "environment-manifest.json");
  if (!existsSync(path)) {
    return {
      availability: "unavailable",
      dedicatedHost: false,
      reason:
        "P4-04 environment manifest is unavailable; dedicated runtime evidence cannot be claimed",
      routeHash: null,
      timingGate: false,
    };
  }
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    const selected = Array.isArray(value?.environments)
      ? value.environments.find(
          (candidate) =>
            candidate?.availability === "available" &&
            candidate?.dedicatedHost === true &&
            candidate?.timingGate === true,
        )
      : undefined;
    if (selected === undefined) {
      return {
        availability: "unavailable",
        dedicatedHost: false,
        reason: "P4-04 has no timing-gated dedicated environment; dirty work remains disabled",
        routeHash: null,
        timingGate: false,
      };
    }
    return {
      availability: "available",
      dedicatedHost: selected.dedicatedHost,
      reason: `using ${selected.environmentId}`,
      routeHash: SHA256_PATTERN.test(selected.routeHash) ? selected.routeHash : null,
      timingGate: selected.timingGate,
    };
  } catch (error) {
    return {
      availability: "unavailable",
      dedicatedHost: false,
      reason: `P4-04 environment manifest is malformed: ${error instanceof Error ? error.message : "unknown error"}`,
      routeHash: null,
      timingGate: false,
    };
  }
}

function runtimeDiagnostics(dirtyRuntimeDiagnostics) {
  const p4Environment = readP4Environment();
  const enabled =
    process.env.SYTUI_DIRTY_RUNTIME === "1" && p4Environment.availability === "available";
  return dirtyRuntimeDiagnostics({
    availability: enabled ? "available" : "unavailable",
    dedicatedHost: enabled && p4Environment.dedicatedHost,
    disableCommand: DISABLE_COMMAND,
    enabled,
    reason: enabled
      ? p4Environment.reason
      : `${p4Environment.reason}; full rebuild diagnostics are required before admission`,
    rebuildCommand: REBUILD_COMMAND,
    timingGate: enabled && p4Environment.timingGate,
  });
}

function validateBindingRoute(binding) {
  if (binding === null) return;
  const p4Environment = readP4Environment();
  if (p4Environment.routeHash !== null && binding.routeHash !== p4Environment.routeHash) {
    throw new Error("routeHash does not match the timing-gated P4-04 environment");
  }
}

function markdownReport(equivalence, value, output, revision, evidenceReceipt) {
  const generated = equivalence.generated;
  const evidenceAuthority = evidenceReceipt.authority;
  return `# P4-05 equivalence and value gate

## Result

- revision: ${revision}
- corpus transitions: ${equivalence.corpus.transitions}
- generated transitions: ${generated.transitions}
- corpus mismatches: ${equivalence.corpus.mismatches}
- generated mismatches: ${generated.mismatches}
- clean hash: \`${generated.cleanHash}\`
- dirty hash: \`${generated.dirtyHash}\`
- implementation evidence: ${equivalence.implementationStatus}
- implementation bound: ${equivalence.implementationBound ? "yes" : "no"}
- unavailable candidate paths: ${equivalence.unavailablePaths.join(", ")}
- performance authority source: ${evidenceAuthority?.authorityPath ?? "unavailable"} @ ${evidenceAuthority?.authorityCommit ?? "unavailable"}
- performance evidence commit: ${evidenceAuthority?.evidenceCommit ?? "unavailable"}
- performance evidence digest: ${evidenceAuthority?.evidenceDigest ?? "unavailable"}
- performance evidence source: ${evidenceAuthority?.evidencePath ?? "unavailable"}
- value status: ${value.status}
- dirty admission: ${value.admitDirtyWork ? "enabled" : "disabled"}

The clean full render is the correctness reference. Dirty work is admitted only
after zero mismatches, two sparse workloads clearing the ${value.thresholds.sparseWinPercent}%
p95 or steady-state CPU threshold, and no common p95 or memory regression above
${value.thresholds.maxRegressionPercent}%.

## Runtime and recovery

- availability: ${value.availability}
- dedicated host: ${value.runtime.dedicatedHost ? "yes" : "no"}
- timing gate: ${value.runtime.timingGate ? "yes" : "no"}
- reason: ${value.runtime.reason}
- disable: \`${value.runtime.disableCommand}\`
- rebuild: \`${value.runtime.rebuildCommand}\`

${value.diagnostics.map((diagnostic) => `- ${diagnostic}`).join("\n")}

## Reproduce

\`\`\`sh
npm run sytui:build && node scripts/sytui/p4-05-artifacts.mjs -- --output ${output}
\`\`\`
`;
}

function copyTree(source, target) {
  const sourceStats = lstatSync(source);
  if (sourceStats.isSymbolicLink())
    throw new Error(`artifact bundle contains a symlink: ${source}`);
  if (sourceStats.isDirectory()) {
    mkdirSync(target, { recursive: true });
    for (const entry of readdirSync(source)) copyTree(join(source, entry), join(target, entry));
    return;
  }
  if (!sourceStats.isFile()) throw new Error(`artifact bundle contains a non-file: ${source}`);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
}

function bundlePath(root, name) {
  if (typeof name !== "string" || name.length === 0 || isAbsolute(name)) {
    throw new Error(`artifact name is not a safe relative path: ${String(name)}`);
  }
  const target = resolve(root, name);
  const pathWithinRoot = relative(root, target);
  if (
    pathWithinRoot.length === 0 ||
    pathWithinRoot === ".." ||
    pathWithinRoot.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ||
    isAbsolute(pathWithinRoot)
  ) {
    throw new Error(`artifact name escapes the bundle: ${name}`);
  }
  return target;
}

function writeBundle(output, files, operations = {}) {
  const parent = dirname(output);
  const write = operations.write ?? writeFileSync;
  const rename = operations.rename ?? renameSync;
  const remove = operations.remove ?? rmSync;
  mkdirSync(parent, { recursive: true });
  const temporary = mkdtempSync(join(parent, `${basename(output)}.tmp-`));
  const existing = existsSync(output);
  const backup = existing ? mkdtempSync(join(parent, `${basename(output)}.backup-`)) : null;
  let movedExisting = false;
  let installed = false;
  let preserveBackup = false;
  try {
    if (existing) {
      const existingStats = lstatSync(output);
      if (!existingStats.isDirectory() || existingStats.isSymbolicLink())
        throw new Error(`artifact output is not a directory: ${output}`);
      for (const entry of readdirSync(output))
        copyTree(join(output, entry), join(temporary, entry));
    }
    for (const [name, content] of Object.entries(files)) {
      const target = bundlePath(temporary, name);
      mkdirSync(dirname(target), { recursive: true });
      write(target, content);
    }
    if (backup !== null) {
      remove(backup, { force: true, recursive: true });
      rename(output, backup);
      movedExisting = true;
    }
    rename(temporary, output);
    installed = true;
    if (backup !== null) remove(backup, { force: true, recursive: true });
  } catch (cause) {
    if (installed) {
      try {
        remove(output, { force: true, recursive: true });
      } catch (cleanupError) {
        preserveBackup = true;
        throw new Error(`artifact rollback could not remove the new bundle`, {
          cause: cleanupError,
        });
      }
    }
    if (movedExisting && backup !== null && existsSync(backup)) {
      try {
        rename(backup, output);
      } catch (restoreError) {
        preserveBackup = true;
        throw new Error(`artifact rollback failed; accepted backup retained at ${backup}`, {
          cause: restoreError,
        });
      }
    }
    throw cause;
  } finally {
    if (existsSync(temporary)) remove(temporary, { force: true, recursive: true });
    if (!preserveBackup && backup !== null && existsSync(backup)) {
      remove(backup, { force: true, recursive: true });
    }
  }
  return Object.keys(files);
}

async function main() {
  assertPinnedControlRoot();
  const {
    DIRTY_EQUIVALENCE_CORPUS,
    DIRTY_EQUIVALENCE_REVISION,
    DIRTY_TRANSITION_COUNT,
    dirtyRuntimeDiagnostics,
    runDirtyEquivalence,
    runDirtyValueGate,
  } = await import(pathToFileURL(join(ROOT, "packages/sytui-testing/dist/index.js")));
  const parsed = parseArguments(process.argv.slice(2));
  const binding = loadBinding(parsed.binding);
  validateBindingRoute(binding);
  const evidenceReceipt = trustedPerformanceEvidence(parsed.evidence, binding);
  const renderers = await rendererFunctions(binding);
  const equivalenceOptions =
    renderers === null || binding === null
      ? {}
      : {
          cleanRender: renderers.cleanRender,
          dirtyRender: renderers.dirtyRender,
          implementation: {
            artifactHash: binding.artifactHash,
            candidatePaths: binding.candidatePaths,
            implementationHash: binding.implementationHash,
            implementationId: binding.implementationId,
            sourcePaths: binding.sourcePaths,
          },
        };
  const equivalence = runDirtyEquivalence(equivalenceOptions);
  const boundBinding = equivalence.implementationBound ? binding : null;
  const evidence = evidenceReceipt.entries;
  const value = runDirtyValueGate({
    equivalence,
    evidence,
    runtime: runtimeDiagnostics(dirtyRuntimeDiagnostics),
  });
  const equivalenceFields = equivalenceBindingFields(boundBinding);
  const valueFields = valueBindingFields(boundBinding);
  const identityFields = implementationBindingFields(binding);
  const equivalenceArtifact = {
    ...equivalenceFields,
    ...identityFields,
    benchmarkRevision: DIRTY_EQUIVALENCE_REVISION,
    corpus: equivalence.corpus,
    generated: equivalence.generated,
    implementation: implementationArtifact(equivalence, boundBinding),
    implementationBound: equivalence.implementationBound,
    implementationStatus: equivalence.implementationStatus,
    candidatePaths: equivalence.candidatePaths,
    unavailablePaths: equivalence.unavailablePaths,
    schemaVersion: equivalence.schemaVersion,
    seed: equivalence.seed,
    status: equivalence.status,
    ticket: "P4-05",
    transitionCount: DIRTY_TRANSITION_COUNT,
  };
  const equivalenceText = `${JSON.stringify(equivalenceArtifact, null, 2)}\n`;
  const valueArtifact = {
    ...value,
    ...valueFields,
    ...identityFields,
    ...performanceEvidenceFields(evidenceReceipt),
    corpusSize: DIRTY_EQUIVALENCE_CORPUS.length,
    equivalenceHash: sha256Text(equivalenceText),
    implementationBound: equivalence.implementationBound,
    ticket: "P4-05",
  };
  const files = {
    "dirty-equivalence-report.json": equivalenceText,
    "million-transition-report.md": markdownReport(
      equivalence,
      value,
      parsed.output,
      DIRTY_EQUIVALENCE_REVISION,
      evidenceReceipt,
    ),
    "value-gate-results.json": `${JSON.stringify(valueArtifact, null, 2)}\n`,
  };
  writeBundle(parsed.output, files);
  const equivalenceHash = valueArtifact.equivalenceHash;
  process.stdout.write(
    `${JSON.stringify({
      output: parsed.output,
      status: value.status,
      equivalenceHash,
      transitionCount: DIRTY_TRANSITION_COUNT,
    })}\n`,
  );
}

export {
  bindingObject,
  bindingIdentity,
  assertPinnedSignature,
  implementationArtifact,
  implementationBindingFields,
  loadBinding,
  loadPerformanceEvidence,
  parseArguments,
  performanceEvidenceFields,
  portableStateRoot,
  sha256Json,
  trustedPerformanceEvidence,
  verifyPinnedSignedCommit,
  writeBundle,
};

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
) {
  try {
    await main();
  } catch (error) {
    fail(error instanceof Error ? error.message : "unknown P4-05 failure");
  }
}
