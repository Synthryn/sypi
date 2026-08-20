#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "../..");
export const TIER_BCD_CASES_PATH = join(
  ROOT,
  "packages/sytui-testing/test/fixtures/tier-bcd-jobs.json",
);
export const PARSER_WITNESSES_PATH = join(
  ROOT,
  "packages/sytui-testing/test/fixtures/parser-witnesses.json",
);
export const ADVERSARIAL_CASES_PATH = join(
  ROOT,
  "packages/sytui-testing/test/fixtures/adversarial-security-cases.json",
);
const PACKAGE_LOCK_PATH = join(ROOT, "package-lock.json");
const PACKAGE_PATH = join(ROOT, "node_modules/@xterm/headless/package.json");
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;
const CRON_PATTERN = /^\S+ \S+ \S+ \S+ \S+$/u;
const RECEIPT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/u;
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
const JOB_KINDS = new Set(["pty", "conpty", "multiplexer"]);
const SCHEDULE_KINDS = new Set(["fuzz", "adversarial", "release-lab"]);
const EVIDENCE_FIELDS = [
  "schemaVersion",
  "ticket",
  "targetId",
  "jobId",
  "platform",
  "architecture",
  "route",
  "routeObserved",
  "ptyObserved",
  "conptyObserved",
  "multiplexerObserved",
  "workerId",
  "receiptId",
  "observedAt",
  "source",
  "receiptDigest",
];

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

function requireBoolean(value, label) {
  if (typeof value !== "boolean") throw new Error(`${label} must be a boolean`);
  return value;
}

function requireDate(value, label) {
  const date = requireString(value, label);
  if (!DATE_PATTERN.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw new Error(`${label} must be an ISO calendar date`);
  }
  return date;
}

function requireSha256(value, label) {
  const digest = requireString(value, label);
  if (!SHA256_PATTERN.test(digest)) throw new Error(`${label} must be a SHA-256 digest`);
  return digest;
}

function requireExactKeys(value, keys, label) {
  const expected = new Set(keys);
  for (const key of Object.keys(value)) {
    if (!expected.has(key)) throw new Error(`${label} has an unknown field ${key}`);
  }
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) throw new Error(`${label}.${key} is required`);
  }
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

function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .toSorted()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

export function sha256Text(value) {
  return createHash("sha256").update(value).digest("hex");
}

function digestJson(value) {
  return sha256Text(canonicalize(value));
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

function validateJob(job, index) {
  const value = requireRecord(job, `job ${index}`);
  const id = requireString(value.id, `job ${index}.id`);
  const tier = requireString(value.tier, `job ${id}.tier`);
  if (tier !== "B") throw new Error(`job ${id} must be a Tier B job`);
  const kind = requireString(value.kind, `job ${id}.kind`);
  if (!JOB_KINDS.has(kind)) throw new Error(`job ${id} has an invalid kind ${kind}`);
  const platforms = requireArray(value.platforms, `job ${id}.platforms`);
  platforms.forEach((platform, platformIndex) =>
    requireString(platform, `job ${id}.platforms[${platformIndex}]`),
  );
  const trigger = requireRecord(value.trigger, `job ${id}.trigger`);
  if (trigger.kind !== "change") throw new Error(`job ${id} must be change-triggered`);
  requireArray(trigger.events, `job ${id}.trigger.events`).forEach((event, eventIndex) =>
    requireString(event, `job ${id}.trigger.events[${eventIndex}]`),
  );
  requireArray(trigger.paths, `job ${id}.trigger.paths`).forEach((path, pathIndex) =>
    requireString(path, `job ${id}.trigger.paths[${pathIndex}]`),
  );
  requireString(value.command, `job ${id}.command`);
  requireArray(value.requiredEvidence, `job ${id}.requiredEvidence`).forEach((field, fieldIndex) =>
    requireString(field, `job ${id}.requiredEvidence[${fieldIndex}]`),
  );
  requireString(value.nextCommand, `job ${id}.nextCommand`);
  if (kind === "multiplexer") requireString(value.multiplexer, `job ${id}.multiplexer`);
  if (kind === "conpty" && !platforms.includes("win32")) {
    throw new Error(`job ${id} ConPTY must include win32`);
  }
  return value;
}

function validateSchedule(schedule, index, cases) {
  const value = requireRecord(schedule, `schedule ${index}`);
  const id = requireString(value.id, `schedule ${index}.id`);
  const tier = requireString(value.tier, `schedule ${id}.tier`);
  if (tier !== "C" && tier !== "D") throw new Error(`schedule ${id} has invalid tier ${tier}`);
  const kind = requireString(value.kind, `schedule ${id}.kind`);
  if (!SCHEDULE_KINDS.has(kind)) throw new Error(`schedule ${id} has invalid kind ${kind}`);
  const cron = requireString(value.cron, `schedule ${id}.cron`);
  if (!CRON_PATTERN.test(cron)) throw new Error(`schedule ${id}.cron is not a five-field cron`);
  if (value.timezone !== "UTC") throw new Error(`schedule ${id} must use UTC`);
  requireString(value.command, `schedule ${id}.command`);
  requireString(value.fixture, `schedule ${id}.fixture`);
  requireString(value.nextCommand, `schedule ${id}.nextCommand`);
  if (kind === "release-lab" && tier !== "D") {
    throw new Error(`schedule ${id} release-lab must be Tier D`);
  }
  if (kind !== "release-lab" && tier !== "C") {
    throw new Error(`schedule ${id} corpus job must be Tier C`);
  }
  const expectedFixture =
    kind === "release-lab"
      ? "packages/sytui-testing/test/fixtures/parser-witnesses.json"
      : "packages/sytui-testing/test/fixtures/adversarial-security-cases.json";
  if (value.fixture !== expectedFixture) {
    throw new Error(`schedule ${id} references the wrong fixture for ${kind}`);
  }
  if (!existsSync(join(ROOT, value.fixture))) {
    throw new Error(`schedule ${id} references a missing fixture`);
  }
  if (!isRecord(cases)) throw new Error("tier B-D cases must be an object");
  return value;
}

function routeForJob(job) {
  if (job.kind === "pty") return "posix-pty";
  if (job.kind === "conpty") return "conpty";
  if (job.kind === "multiplexer") return job.multiplexer;
  throw new Error(`job ${job.id} has no route mapping`);
}

function validateReleaseTarget(target, index, jobsById, witnessIds) {
  const value = requireRecord(target, `release target ${index}`);
  const id = requireString(value.id, `release target ${index}.id`);
  const platform = requireString(value.platform, `release target ${id}.platform`);
  if (!PLATFORM_PATTERN.test(platform)) {
    throw new Error(`release target ${id}.platform is not a supported platform`);
  }
  const architecture = requireString(value.architecture, `release target ${id}.architecture`);
  if (!ARCHITECTURES.has(architecture)) {
    throw new Error(`release target ${id}.architecture is not a supported architecture`);
  }
  const route = requireString(value.route, `release target ${id}.route`);
  const job = requireString(value.job, `release target ${id}.job`);
  const jobDefinition = jobsById.get(job);
  if (jobDefinition === undefined)
    throw new Error(`release target ${id} references unknown job ${job}`);
  if (!jobDefinition.platforms.includes(platform)) {
    throw new Error(`release target ${id} platform does not belong to job ${job}`);
  }
  if (route !== routeForJob(jobDefinition)) {
    throw new Error(`release target ${id} route does not match job ${job}`);
  }
  const witness = requireString(value.witness, `release target ${id}.witness`);
  if (!witnessIds.has(witness)) {
    throw new Error(`release target ${id} references unknown witness ${witness}`);
  }
  return value;
}

function validateWitness(witness, index) {
  const value = requireRecord(witness, `parser witness ${index}`);
  const id = requireString(value.id, `parser witness ${index}.id`);
  requireString(value.family, `parser witness ${id}.family`);
  requireString(value.source, `parser witness ${id}.source`);
  requireBoolean(value.testOnly, `parser witness ${id}.testOnly`);
  if (value.testOnly !== true) throw new Error(`parser witness ${id} must be test-only`);
  if (value.label !== "test-only parser witness") {
    throw new Error(`parser witness ${id} has an invalid test-only label`);
  }
  if (id === "xterm-js-headless") {
    requireString(value.package, `parser witness ${id}.package`);
    requireString(value.expectedVersion, `parser witness ${id}.expectedVersion`);
    requireString(value.expectedLicense, `parser witness ${id}.expectedLicense`);
    requireString(value.expectedIntegrity, `parser witness ${id}.expectedIntegrity`);
    requireString(value.expectedSha256, `parser witness ${id}.expectedSha256`);
  } else {
    if (value.availability !== "conditional") {
      throw new Error(`parser witness ${id} without a package must be conditional`);
    }
    requireString(value.reason, `parser witness ${id}.reason`);
    for (const field of [
      "package",
      "expectedVersion",
      "expectedLicense",
      "expectedIntegrity",
      "expectedSha256",
    ]) {
      if (value[field] !== null)
        throw new Error(`conditional parser witness ${id} cannot pin ${field}`);
    }
  }
  return value;
}

function validateAdversarialCorpus(corpus) {
  const value = requireRecord(corpus, "adversarial corpus");
  if (value.schemaVersion !== 1) throw new Error("adversarial corpus schemaVersion must be 1");
  requireString(value.contractRevision, "adversarial corpus contractRevision");
  const entries = requireArray(value.corpus, "adversarial corpus corpus");
  requireUniqueIds(entries, "adversarial corpus corpus");
  entries.forEach((entry, index) => {
    const item = requireRecord(entry, `adversarial corpus entry ${index}`);
    requireString(item.class, `adversarial corpus entry ${index}.class`);
    requireString(item.boundary, `adversarial corpus entry ${index}.boundary`);
    requireRecord(item.expected, `adversarial corpus entry ${index}.expected`);
  });
  return value;
}

export function loadTierBcdLab(options = {}) {
  const casesPath = options.casesPath ?? TIER_BCD_CASES_PATH;
  const witnessesPath = options.witnessesPath ?? PARSER_WITNESSES_PATH;
  const adversarialPath = options.adversarialPath ?? ADVERSARIAL_CASES_PATH;
  const cases = readJson(casesPath, "Tier B-D cases");
  const witnesses = readJson(witnessesPath, "parser witnesses");
  const adversarial = readJson(adversarialPath, "adversarial corpus");
  return {
    cases,
    witnesses,
    adversarial,
    casesPath,
    witnessesPath,
    adversarialPath,
    fixtureDigest: digestJson({ cases, witnesses, adversarial }),
  };
}

export function validateTierBcdLab(lab) {
  const cases = requireRecord(lab.cases, "Tier B-D cases");
  if (cases.schemaVersion !== 1) throw new Error("Tier B-D cases schemaVersion must be 1");
  requireString(cases.contractRevision, "Tier B-D cases contractRevision");
  const testDate = requireDate(cases.testDate, "Tier B-D cases testDate");
  const jobs = requireArray(cases.jobs, "Tier B-D cases jobs");
  requireUniqueIds(jobs, "Tier B-D cases jobs");
  jobs.forEach(validateJob);
  const schedules = requireArray(cases.schedules, "Tier B-D cases schedules");
  requireUniqueIds(schedules, "Tier B-D cases schedules");
  schedules.forEach((schedule, index) => validateSchedule(schedule, index, cases));
  const witnesses = requireRecord(lab.witnesses, "parser witnesses");
  if (witnesses.schemaVersion !== 1) throw new Error("parser witnesses schemaVersion must be 1");
  requireString(witnesses.lockRevision, "parser witnesses lockRevision");
  const witnessDate = requireDate(witnesses.testDate, "parser witnesses testDate");
  if (witnessDate !== testDate) throw new Error("Tier B-D and parser witness dates differ");
  const witnessEntries = requireArray(witnesses.witnesses, "parser witnesses witnesses");
  const witnessIds = requireUniqueIds(witnessEntries, "parser witnesses witnesses");
  witnessEntries.forEach(validateWitness);
  if (
    !witnessIds.has("xterm-js-headless") ||
    !witnessIds.has("vt100") ||
    !witnessIds.has("wezterm")
  ) {
    throw new Error("parser witnesses must include xterm.js headless, vt100, and WezTerm");
  }
  const adversarial = validateAdversarialCorpus(lab.adversarial);
  const targets = requireArray(cases.releaseTargets, "Tier B-D cases releaseTargets");
  requireUniqueIds(targets, "Tier B-D cases releaseTargets");
  const jobsById = new Map(jobs.map((job) => [job.id, job]));
  targets.forEach((target, index) => validateReleaseTarget(target, index, jobsById, witnessIds));
  if (lab.fixtureDigest !== undefined && !SHA256_PATTERN.test(lab.fixtureDigest)) {
    throw new Error("Tier B-D fixtureDigest must be a SHA-256 digest");
  }
  return {
    cases,
    witnesses,
    adversarial,
    fixtureDigest: lab.fixtureDigest ?? null,
    testDate,
    jobs,
    schedules,
    witnessEntries,
    targets,
  };
}

function packageLockEntry() {
  if (!existsSync(PACKAGE_LOCK_PATH)) return null;
  const lock = readJson(PACKAGE_LOCK_PATH, "package lock");
  const packages = requireRecord(lock.packages, "package lock packages");
  const entry = packages["node_modules/@xterm/headless"];
  return isRecord(entry) ? entry : null;
}

function unavailableWitness(witness, reason) {
  return {
    id: witness.id,
    family: witness.family,
    label: witness.label,
    testOnly: true,
    availability: "conditional",
    package: null,
    version: null,
    license: null,
    integrity: null,
    hash: null,
    sha256: null,
    reason,
  };
}

function lockWitness(witness) {
  if (witness.package === null) {
    return unavailableWitness(witness, witness.reason);
  }
  const lockEntry = packageLockEntry();
  if (lockEntry === null || !existsSync(PACKAGE_PATH)) {
    return unavailableWitness(witness, "the pinned package or package-lock entry is unavailable");
  }
  const packageJson = readJson(PACKAGE_PATH, "xterm.js headless package");
  const lockHash = digestJson(lockEntry);
  if (
    packageJson.version !== witness.expectedVersion ||
    packageJson.license !== witness.expectedLicense ||
    lockEntry.version !== witness.expectedVersion ||
    lockEntry.license !== witness.expectedLicense ||
    lockEntry.integrity !== witness.expectedIntegrity ||
    lockHash !== witness.expectedSha256
  ) {
    throw new Error("xterm.js headless does not match the pinned package-lock witness");
  }
  return {
    id: witness.id,
    family: witness.family,
    label: witness.label,
    testOnly: true,
    availability: "available",
    package: witness.package,
    version: packageJson.version,
    license: packageJson.license,
    integrity: lockEntry.integrity,
    hash: lockHash,
    sha256: lockHash,
    sourceHash: sha256Text(readFileSync(PACKAGE_PATH, "utf8")),
  };
}

async function probeXterm(witness) {
  if (witness.availability !== "available") {
    return { status: "conditional", reason: witness.reason };
  }
  try {
    const module = await import("@xterm/headless");
    const api = module.Terminal === undefined ? module.default : module;
    const terminal = new api.Terminal({ allowProposedApi: true, cols: 20, rows: 3 });
    const text = await new Promise((resolveText) => {
      terminal.write("\u001b[31mred\u001b[0m\r\nok", () => {
        const first = terminal.buffer.active.getLine(0)?.translateToString(true) ?? "";
        const second = terminal.buffer.active.getLine(1)?.translateToString(true) ?? "";
        resolveText(`${first}\n${second}`);
      });
    });
    terminal.dispose();
    return { status: "passed", outputHash: sha256Text(text) };
  } catch (error) {
    return {
      status: "failed",
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

function hostObservation() {
  return {
    platform: process.platform,
    architecture: process.arch,
    runtime: `Node ${process.versions.node}`,
    routeObserved: false,
    ptyObserved: false,
    source: "process diagnostics only; no terminal route was opened",
  };
}

function evidencePayload(evidence) {
  return Object.fromEntries(
    EVIDENCE_FIELDS.filter((field) => field !== "receiptDigest").map((field) => [
      field,
      evidence[field],
    ]),
  );
}

export function routeEvidenceDigest(evidence) {
  return sha256Text(canonicalize(evidencePayload(evidence)));
}

function readEvidence(path, target, job) {
  if (path === null) return null;
  const evidence = requireRecord(
    readJson(path, `route evidence for ${target.id}`),
    `route evidence for ${target.id}`,
  );
  requireExactKeys(evidence, EVIDENCE_FIELDS, `route evidence for ${target.id}`);
  if (evidence.schemaVersion !== 1) {
    throw new Error(`route evidence ${target.id}.schemaVersion must be 1`);
  }
  if (evidence.ticket !== "P4-02") throw new Error(`route evidence ${target.id}.ticket is invalid`);
  if (evidence.targetId !== target.id) {
    throw new Error(`route evidence targetId does not match ${target.id}`);
  }
  if (evidence.jobId !== job.id) {
    throw new Error(`route evidence ${target.id}.jobId does not match ${job.id}`);
  }
  if (evidence.platform !== target.platform) {
    throw new Error(`route evidence ${target.id}.platform does not match target`);
  }
  if (evidence.architecture !== target.architecture) {
    throw new Error(`route evidence ${target.id}.architecture does not match target`);
  }
  if (evidence.route !== target.route) {
    throw new Error(`route evidence ${target.id}.route does not match target`);
  }
  for (const field of ["routeObserved", "ptyObserved", "conptyObserved", "multiplexerObserved"]) {
    requireBoolean(evidence[field], `route evidence ${target.id}.${field}`);
  }
  if (evidence.routeObserved !== true || evidence.ptyObserved !== true) {
    throw new Error(`route evidence ${target.id} must explicitly observe a PTY route`);
  }
  const expectedConpty = job.kind === "conpty";
  const expectedMultiplexer = job.kind === "multiplexer";
  if (evidence.conptyObserved !== expectedConpty) {
    throw new Error(`route evidence ${target.id}.conptyObserved does not match job kind`);
  }
  if (evidence.multiplexerObserved !== expectedMultiplexer) {
    throw new Error(`route evidence ${target.id}.multiplexerObserved does not match job kind`);
  }
  requireString(evidence.workerId, `route evidence ${target.id}.workerId`);
  if (!RECEIPT_ID_PATTERN.test(evidence.workerId)) {
    throw new Error(`route evidence ${target.id}.workerId has invalid format`);
  }
  requireString(evidence.receiptId, `route evidence ${target.id}.receiptId`);
  if (!RECEIPT_ID_PATTERN.test(evidence.receiptId)) {
    throw new Error(`route evidence ${target.id}.receiptId has invalid format`);
  }
  requireDate(evidence.observedAt, `route evidence ${target.id}.observedAt`);
  requireString(evidence.source, `route evidence ${target.id}.source`);
  requireSha256(evidence.receiptDigest, `route evidence ${target.id}.receiptDigest`);
  if (evidence.receiptDigest !== routeEvidenceDigest(evidence)) {
    throw new Error(`route evidence ${target.id}.receiptDigest does not match receipt contents`);
  }
  return {
    ...evidence,
    evidenceSource: evidence.source,
  };
}

function jobResult(job, targetRows) {
  const supportedTargets = targetRows
    .filter((target) => target.status === "available")
    .map((target) => target.id);
  const status = supportedTargets.length > 0 ? "available" : "conditional";
  return {
    id: job.id,
    tier: job.tier,
    kind: job.kind,
    status,
    routeObserved: supportedTargets.length > 0,
    supportedTargets,
    reason:
      status === "available"
        ? "at least one release target has exact route evidence"
        : "no release target has exact PTY/ConPTY/multiplexer route evidence",
    nextCommand: status === "available" ? "none" : job.nextCommand,
    command: job.command,
  };
}

function releaseRows(targets, jobs, witnessLock, evidencePathByTarget) {
  const jobById = new Map(jobs.map((job) => [job.id, job]));
  const witnessById = new Map(witnessLock.witnesses.map((witness) => [witness.id, witness]));
  return targets.map((target) => {
    const job = jobById.get(target.job);
    const witness = witnessById.get(target.witness);
    if (job === undefined || witness === undefined)
      throw new Error(`release target ${target.id} is not resolvable`);
    const evidence = readEvidence(evidencePathByTarget.get(target.id) ?? null, target, job);
    const routeStatus = evidence === null ? "conditional" : "available";
    const parserStatus = witness.availability;
    const status =
      routeStatus === "available" && parserStatus === "available" ? "available" : "conditional";
    return {
      id: target.id,
      platform: target.platform,
      architecture: target.architecture,
      route: target.route,
      job: target.job,
      witness: target.witness,
      status,
      reason:
        status === "available"
          ? "exact target route and parser witness admission conditions are satisfied"
          : routeStatus !== "available"
            ? `dedicated ${target.platform} ${target.architecture} ${target.route} route evidence is not present`
            : `parser witness ${target.witness} is ${parserStatus}`,
      parser: parserStatus,
      routeEvidence: routeStatus,
      testOnly: witness.testOnly,
      nextCommand: status === "available" ? "none" : job.nextCommand,
      evidence:
        evidence === null
          ? null
          : {
              targetId: evidence.targetId,
              jobId: evidence.jobId,
              platform: evidence.platform,
              architecture: evidence.architecture,
              route: evidence.route,
              workerId: evidence.workerId,
              receiptId: evidence.receiptId,
              observedAt: evidence.observedAt,
              digest: evidence.receiptDigest,
            },
    };
  });
}

function releaseMarkdown(rows, witnessLock, testDate) {
  const lines = [
    "# P4-02 release lab matrix",
    "",
    `Test date: ${testDate}`,
    "",
    "This matrix records admission conditions; an installed terminal, parser identity, or host label is not route evidence. Rows stay conditional until a dedicated worker supplies an opened PTY, ConPTY, or multiplexer route.",
    "",
    "## Release targets",
    "",
    "| target | platform | architecture | route | change job | parser witness | parser status | receipt | status |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows.map(
      (row) =>
        `| ${row.id} | ${row.platform} | ${row.architecture} | ${row.route} | ${row.job} | ${row.witness} | ${row.parser} | ${row.evidence?.receiptId ?? "none"} | ${row.status} |`,
    ),
    "",
    "## Parser witnesses",
    "",
    "| witness | family | version | license | integrity | hash | label | availability |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...witnessLock.witnesses.map(
      (witness) =>
        `| ${witness.id} | ${witness.family} | ${witness.version ?? "unavailable"} | ${witness.license ?? "unavailable"} | ${witness.integrity ?? "unavailable"} | ${witness.hash ?? "unavailable"} | ${witness.label} | ${witness.availability} |`,
    ),
    "",
    "No row is a support claim until its status is `available` with route evidence from the named worker.",
    "",
  ];
  return lines.join("\n");
}

function atomicWrite(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const directory = join(dirname(path), `.${basename(path)}.tmp-${process.pid}`);
  mkdirSync(directory, { recursive: true });
  try {
    const temporary = join(directory, basename(path));
    writeFileSync(temporary, content);
    renameSync(temporary, path);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

function scheduleFixture(schedule, validated) {
  if (schedule.kind === "release-lab") {
    return {
      digest: digestJson({ targets: validated.targets, witnesses: validated.witnesses }),
      entries: validated.targets,
      fixtureKind: "release-matrix",
    };
  }
  return {
    digest: digestJson(validated.adversarial.corpus),
    entries: validated.adversarial.corpus,
    fixtureKind: "adversarial-corpus",
  };
}

function runCorpusSchedule(schedule, validated) {
  const fixture = scheduleFixture(schedule, validated);
  const failures = [];
  const entryDigests = fixture.entries.map((entry) => ({
    id: entry.id,
    digest: digestJson(entry),
  }));
  for (const entry of fixture.entries) {
    if (fixture.fixtureKind === "adversarial-corpus") {
      if (!isRecord(entry.expected)) {
        failures.push({ id: entry.id, reason: "corpus entry has no expected outcome" });
      } else {
        for (const field of ["outcome", "code", "authority"]) {
          if (typeof entry.expected[field] !== "string" || entry.expected[field].length === 0) {
            failures.push({ id: entry.id, reason: `expected.${field} is missing` });
          }
        }
        if (typeof entry.expected.stateMutation !== "boolean") {
          failures.push({ id: entry.id, reason: "expected.stateMutation is missing" });
        }
      }
    }
  }
  return {
    id: schedule.id,
    tier: schedule.tier,
    kind: schedule.kind,
    cron: schedule.cron,
    timezone: schedule.timezone,
    fixture: schedule.fixture,
    fixtureKind: fixture.fixtureKind,
    fixtureDigest: fixture.digest,
    corpusSize: fixture.entries.length,
    entryDigests,
    checks: ["fixture-schema", "unique-entry-identities", "deterministic-entry-digests"],
    status: failures.length === 0 ? "passed" : "failed",
    failures,
    blockers: [],
    capabilityDisables: [],
    nextCommand: failures.length === 0 ? "none" : schedule.nextCommand,
  };
}

function runReleaseSchedule(schedule, validated, rows) {
  const fixture = scheduleFixture(schedule, validated);
  const blockers = rows
    .filter((row) => row.status !== "available")
    .map((row) => ({
      id: `release-target:${row.id}`,
      targetId: row.id,
      reason: row.reason,
      nextCommand: row.nextCommand,
    }));
  const capabilityDisables = blockers.map((blocker) => ({
    capability: `route:${blocker.targetId}`,
    targetId: blocker.targetId,
    status: "disabled",
    reason: blocker.reason,
  }));
  return {
    id: schedule.id,
    tier: schedule.tier,
    kind: schedule.kind,
    cron: schedule.cron,
    timezone: schedule.timezone,
    fixture: schedule.fixture,
    fixtureKind: fixture.fixtureKind,
    fixtureDigest: fixture.digest,
    corpusSize: fixture.entries.length,
    entryDigests: fixture.entries.map((entry) => ({ id: entry.id, digest: digestJson(entry) })),
    checks: ["fixture-schema", "target-job-route-bindings", "target-specific-route-receipts"],
    status: blockers.length === 0 ? "passed" : "blocked",
    failures: [],
    blockers,
    capabilityDisables,
    nextCommand: blockers.length === 0 ? "none" : schedule.nextCommand,
  };
}

export function runScheduledJob(schedule, validated, rows) {
  if (schedule.kind === "release-lab") return runReleaseSchedule(schedule, validated, rows);
  return runCorpusSchedule(schedule, validated);
}

function buildScheduledFailureLog(runs, validated) {
  const failures = runs.flatMap((run) =>
    run.failures.map((failure) => ({ scheduleId: run.id, ...failure })),
  );
  const blockers = runs.flatMap((run) =>
    run.blockers.map((blocker) => ({ scheduleId: run.id, ...blocker })),
  );
  const capabilityDisables = runs.flatMap((run) =>
    run.capabilityDisables.map((disable) => ({ scheduleId: run.id, ...disable })),
  );
  const status = failures.length > 0 ? "failed" : blockers.length > 0 ? "blocked" : "passed";
  return {
    schemaVersion: 2,
    ticket: "P4-02",
    testDate: validated.testDate,
    status,
    failClosed: true,
    failures,
    blockers,
    capabilityDisables,
    runs,
    nextCommand:
      status === "passed"
        ? "none"
        : "resolve each recorded blocker or failure before enabling the affected capability",
  };
}

export async function buildTierBcdArtifacts(lab, options = {}) {
  const validated = validateTierBcdLab(lab);
  if (options.evidencePathByJob !== undefined) {
    throw new Error("job-level route evidence is unsupported; bind evidence to a release target");
  }
  const evidencePathByTarget = options.evidencePathByTarget ?? new Map();
  if (!(evidencePathByTarget instanceof Map)) {
    throw new Error("evidencePathByTarget must be a Map keyed by release target id");
  }
  const targetIds = new Set(validated.targets.map((target) => target.id));
  for (const targetId of evidencePathByTarget.keys()) {
    if (!targetIds.has(targetId)) {
      throw new Error(`evidencePathByTarget references unknown release target ${targetId}`);
    }
  }
  const lockedWitnesses = [];
  for (const witness of validated.witnessEntries) {
    lockedWitnesses.push(lockWitness(witness));
  }
  const witnessLock = {
    schemaVersion: 1,
    ticket: "P4-02",
    lockRevision: validated.witnesses.lockRevision,
    testDate: validated.testDate,
    witnesses: lockedWitnesses,
  };
  const probes = [];
  for (const witness of lockedWitnesses) {
    probes.push({ id: witness.id, ...(await probeXterm(witness)) });
  }
  const rows = releaseRows(validated.targets, validated.jobs, witnessLock, evidencePathByTarget);
  const rowsByJob = new Map();
  for (const row of rows) {
    const current = rowsByJob.get(row.job) ?? [];
    current.push(row);
    rowsByJob.set(row.job, current);
  }
  const jobs = validated.jobs.map((job) => jobResult(job, rowsByJob.get(job.id) ?? []));
  const scheduleRuns = validated.schedules.map((schedule) =>
    runScheduledJob(schedule, validated, rows),
  );
  const scheduleFailureLog = buildScheduledFailureLog(scheduleRuns, validated);
  const availableTargets = rows.filter((row) => row.status === "available");
  const tierReport = {
    schemaVersion: 1,
    ticket: "P4-02",
    contractRevision: validated.cases.contractRevision,
    testDate: validated.testDate,
    fixtureDigest: validated.fixtureDigest,
    host: hostObservation(),
    changeJobs: jobs,
    schedules: scheduleRuns,
    parserProbes: probes,
    release: {
      targets: rows,
      totalTargets: rows.length,
      availableTargets: availableTargets.length,
      conditionalTargets: rows.filter((row) => row.status === "conditional").length,
    },
    claims: {
      physicalRouteClaims: availableTargets.length,
      supportedCells: availableTargets.length,
      conditionalJobs: jobs.filter((job) => job.status === "conditional").length,
    },
    status: availableTargets.length === rows.length ? "available" : "conditional",
    nextCommand:
      "provision the named route workers, attach evidence, and rerun node scripts/sytui/p4-02-artifacts.mjs",
  };
  return {
    "tier-bcd-report.json": `${JSON.stringify(tierReport, null, 2)}\n`,
    "witness-lock.json": `${JSON.stringify(witnessLock, null, 2)}\n`,
    "release-lab-matrix.md": releaseMarkdown(rows, witnessLock, validated.testDate),
    "scheduled-failure-log.json": `${JSON.stringify(scheduleFailureLog, null, 2)}\n`,
  };
}

export function writeTierBcdArtifacts(outputDirectory, artifacts) {
  mkdirSync(outputDirectory, { recursive: true });
  for (const [name, content] of Object.entries(artifacts))
    atomicWrite(join(outputDirectory, name), content);
}

function parseArguments(argv) {
  let output = null;
  let check = false;
  let job = null;
  let target = null;
  let schedule = null;
  let evidence = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--check") {
      check = true;
      continue;
    }
    if (
      argument === "--output" ||
      argument === "--job" ||
      argument === "--target" ||
      argument === "--schedule" ||
      argument === "--evidence"
    ) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--"))
        throw new Error(`${argument} requires a value`);
      if (argument === "--output") output = resolve(value);
      if (argument === "--job") job = value;
      if (argument === "--target") target = value;
      if (argument === "--schedule") schedule = value;
      if (argument === "--evidence") evidence = resolve(value);
      index += 1;
      continue;
    }
    throw new Error(`unknown option ${argument}`);
  }
  return { output, check, job, target, schedule, evidence };
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const lab = loadTierBcdLab();
  const validated = validateTierBcdLab(lab);
  if (options.job !== null && options.target !== null) {
    throw new Error("--job and --target cannot be used together");
  }
  if (options.evidence !== null && options.target === null) {
    throw new Error("--evidence requires --target; job-level receipts are not accepted");
  }
  if (options.job !== null) {
    const job = validated.jobs.find((candidate) => candidate.id === options.job);
    if (job === undefined) throw new Error(`unknown Tier B job ${options.job}`);
    const artifacts = await buildTierBcdArtifacts(lab);
    const report = JSON.parse(artifacts["tier-bcd-report.json"]);
    const result = report.changeJobs.find((candidate) => candidate.id === job.id);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  if (options.target !== null) {
    const target = validated.targets.find((candidate) => candidate.id === options.target);
    if (target === undefined) throw new Error(`unknown release target ${options.target}`);
    if (options.evidence === null) throw new Error("--target requires --evidence");
    const artifacts = await buildTierBcdArtifacts(lab, {
      evidencePathByTarget: new Map([[target.id, options.evidence]]),
    });
    const report = JSON.parse(artifacts["tier-bcd-report.json"]);
    const result = report.release.targets.find((candidate) => candidate.id === target.id);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  if (options.schedule !== null) {
    const schedule = validated.schedules.find((candidate) => candidate.id === options.schedule);
    if (schedule === undefined) throw new Error(`unknown scheduled job ${options.schedule}`);
    const artifacts = await buildTierBcdArtifacts(lab);
    const failureLog = JSON.parse(artifacts["scheduled-failure-log.json"]);
    const run = failureLog.runs.find((candidate) => candidate.id === schedule.id);
    if (run === undefined) throw new Error(`schedule ${schedule.id} did not produce a run receipt`);
    if (options.output === null) {
      throw new Error("--schedule requires --output so its pass/fail receipt is persisted");
    }
    writeTierBcdArtifacts(options.output, {
      "scheduled-failure-log.json": `${JSON.stringify({ ...failureLog, runs: [run] }, null, 2)}\n`,
    });
    process.stdout.write(
      `${JSON.stringify({ ...run, persisted: true, output: options.output })}\n`,
    );
    if (run.status === "failed") process.exitCode = 1;
    return;
  }
  const artifacts = await buildTierBcdArtifacts(lab);
  if (options.output !== null && !options.check) writeTierBcdArtifacts(options.output, artifacts);
  process.stdout.write(
    `${JSON.stringify({
      ticket: "P4-02",
      output: options.output,
      checkOnly: options.check,
      files: Object.keys(artifacts),
      fixtureDigest: lab.fixtureDigest,
    })}\n`,
  );
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`p4-02: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
