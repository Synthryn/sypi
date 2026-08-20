#!/usr/bin/env node

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "../..");
const DEFAULT_FIXTURE = resolve(
  ROOT,
  "packages/sytui-testing/test/fixtures/tier-c-fuzz-cases.json",
);
const PARSER_SOURCE = resolve(ROOT, "packages/sytui-host-node/src/index.ts");
const TSX_IMPORT = "tsx";
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const MAX_GENERATED_CASES = 256;
const CHILD_ENV = Object.freeze({
  TZ: "UTC",
  SYPI_NETWORK_DISABLED: "1",
  SYPI_CREDENTIALS_DISABLED: "1",
});
const EXECUTION_ENVIRONMENT_POLICY = Object.freeze({
  schemaVersion: 1,
  policyId: "sytui.parser-fuzz.evaluator-environment",
  revision: "0.1",
  variables: Object.freeze(Object.keys(CHILD_ENV).toSorted()),
});
const EXECUTION_ENVIRONMENT_POLICY_DIGEST = digestJson(EXECUTION_ENVIRONMENT_POLICY);
const CHILD_ENV_DIGEST = digestJson(CHILD_ENV);
const CHILD_SOURCE = `
import { readFileSync } from "node:fs";
import { InputParser } from ${JSON.stringify(`${PARSER_SOURCE.replaceAll("\\", "/")}`)};

const request = JSON.parse(readFileSync(0, "utf8"));
const parser = new InputParser(request.options ?? {});
const events = [];
for (const feed of request.feeds) {
  events.push(...parser.feed(Uint8Array.from(feed.bytes), feed.options ?? {}));
}
if (request.finish?.operation === "advance") events.push(...parser.advance(request.finish.atMs));
if (request.finish?.operation === "eof") events.push(...parser.eof(request.finish.atMs));
process.stdout.write(JSON.stringify({ events, snapshot: parser.snapshot }));
`;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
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

function digestJson(value) {
  return sha256(canonicalize(value));
}

function bounded(value, limit) {
  return value.length > limit ? `${value.slice(0, limit)}...[truncated]` : value;
}

function requireRecord(value, label) {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);
  return value;
}

function requireString(value, label) {
  if (typeof value !== "string" || value.length === 0)
    throw new Error(`${label} must be non-empty`);
  return value;
}

function requirePositiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new Error(`${label} must be a positive integer`);
  return value;
}

function requireByte(value, label) {
  if (!Number.isSafeInteger(value) || value < 0 || value > 255) {
    throw new Error(`${label} must be a byte`);
  }
  return value;
}

function validateExpected(value, label) {
  const expected = requireRecord(value, label);
  if (expected.outcome !== "accepted" && expected.outcome !== "rejected") {
    throw new Error(`${label}.outcome must be accepted or rejected`);
  }
  if (
    !Array.isArray(expected.eventTypes) ||
    !expected.eventTypes.every((item) => typeof item === "string")
  ) {
    throw new Error(`${label}.eventTypes must be an array of strings`);
  }
  if (
    !Array.isArray(expected.errorCodes) ||
    !expected.errorCodes.every((item) => typeof item === "string")
  ) {
    throw new Error(`${label}.errorCodes must be an array of strings`);
  }
  requireString(expected.finalState, `${label}.finalState`);
  return expected;
}

function validateFixture(value) {
  const fixture = requireRecord(value, "fuzz fixture");
  if (fixture.schemaVersion !== 1) throw new Error("fuzz fixture schemaVersion must be 1");
  requireString(fixture.contractRevision, "fuzz fixture contractRevision");
  requireString(fixture.seed, "fuzz fixture seed");
  const limits = requireRecord(fixture.limits, "fuzz fixture limits");
  for (const key of [
    "maxCases",
    "maxInputBytes",
    "maxEventsPerFeed",
    "maxOutputBytes",
    "caseTimeoutMs",
  ]) {
    requirePositiveInteger(limits[key], `fuzz fixture limits.${key}`);
  }
  if (limits.maxCases > MAX_GENERATED_CASES)
    throw new Error("fuzz fixture maxCases exceeds hard ceiling");
  if (limits.maxInputBytes > 4_194_304)
    throw new Error("fuzz fixture maxInputBytes exceeds hard ceiling");
  if (limits.maxOutputBytes > 4_194_304)
    throw new Error("fuzz fixture maxOutputBytes exceeds hard ceiling");
  const seeds = fixture.seeds;
  if (!Array.isArray(seeds) || seeds.length === 0)
    throw new Error("fuzz fixture seeds must be non-empty");
  const seedIds = new Set();
  seeds.forEach((seed, index) => {
    const valueSeed = requireRecord(seed, `fuzz seed ${index}`);
    const id = requireString(valueSeed.id, `fuzz seed ${index}.id`);
    if (seedIds.has(id)) throw new Error(`fuzz fixture duplicate seed ${id}`);
    seedIds.add(id);
    if (!Array.isArray(valueSeed.bytes)) throw new Error(`fuzz seed ${id}.bytes must be an array`);
    valueSeed.bytes.forEach((byte, byteIndex) =>
      requireByte(byte, `fuzz seed ${id}.bytes[${byteIndex}]`),
    );
    if (valueSeed.bytes.length > limits.maxInputBytes)
      throw new Error(`fuzz seed ${id} exceeds input bound`);
    if (valueSeed.options !== undefined)
      requireRecord(valueSeed.options, `fuzz seed ${id}.options`);
    if (valueSeed.feed !== undefined) requireRecord(valueSeed.feed, `fuzz seed ${id}.feed`);
    if (valueSeed.secondFeed !== undefined)
      requireRecord(valueSeed.secondFeed, `fuzz seed ${id}.secondFeed`);
    if (valueSeed.finish !== undefined) requireRecord(valueSeed.finish, `fuzz seed ${id}.finish`);
    validateExpected(valueSeed.expected, `fuzz seed ${id}.expected`);
  });
  const mutations = fixture.mutations;
  if (!Array.isArray(mutations)) throw new Error("fuzz fixture mutations must be an array");
  const mutationIds = new Set();
  mutations.forEach((mutation, index) => {
    const valueMutation = requireRecord(mutation, `fuzz mutation ${index}`);
    const id = requireString(valueMutation.id, `fuzz mutation ${index}.id`);
    if (mutationIds.has(id)) throw new Error(`fuzz fixture duplicate mutation ${id}`);
    mutationIds.add(id);
    const seedId = requireString(valueMutation.seedId, `fuzz mutation ${id}.seedId`);
    if (!seedIds.has(seedId))
      throw new Error(`fuzz mutation ${id} references unknown seed ${seedId}`);
    const kind = requireString(valueMutation.kind, `fuzz mutation ${id}.kind`);
    if (!["byte-split", "invalid-escape", "append-bytes", "truncate"].includes(kind)) {
      throw new Error(`fuzz mutation ${id} has unsupported kind ${kind}`);
    }
    if (kind === "byte-split") {
      if (!Array.isArray(valueMutation.chunkLengths) || valueMutation.chunkLengths.length === 0) {
        throw new Error(`fuzz mutation ${id}.chunkLengths must be non-empty`);
      }
      valueMutation.chunkLengths.forEach((length, lengthIndex) =>
        requirePositiveInteger(length, `fuzz mutation ${id}.chunkLengths[${lengthIndex}]`),
      );
    }
    if (kind === "invalid-escape") {
      if (!Number.isSafeInteger(valueMutation.index) || valueMutation.index < 0) {
        throw new Error(`fuzz mutation ${id}.index must be a non-negative integer`);
      }
      const source = seeds.find((candidate) => candidate.id === seedId);
      if (source === undefined || valueMutation.index >= source.bytes.length) {
        throw new Error(`fuzz mutation ${id}.index is outside seed ${seedId}`);
      }
      requireByte(valueMutation.byte, `fuzz mutation ${id}.byte`);
    }
    if (kind === "append-bytes") {
      if (!Array.isArray(valueMutation.bytes) || valueMutation.bytes.length === 0) {
        throw new Error(`fuzz mutation ${id}.bytes must be non-empty`);
      }
      valueMutation.bytes.forEach((byte, byteIndex) =>
        requireByte(byte, `fuzz mutation ${id}.bytes[${byteIndex}]`),
      );
    }
    if (kind === "truncate")
      requirePositiveInteger(valueMutation.length, `fuzz mutation ${id}.length`);
    if (valueMutation.finish !== undefined)
      requireRecord(valueMutation.finish, `fuzz mutation ${id}.finish`);
    if (valueMutation.expected !== undefined)
      validateExpected(valueMutation.expected, `fuzz mutation ${id}.expected`);
  });
  return fixture;
}

function loadFixture(path = DEFAULT_FIXTURE) {
  if (!existsSync(path)) throw new Error(`fuzz fixture is missing at ${path}`);
  return validateFixture(JSON.parse(readFileSync(path, "utf8")));
}

function chunksFor(bytes, lengths) {
  const chunks = [];
  let offset = 0;
  for (const length of lengths) {
    if (offset >= bytes.length) break;
    chunks.push(bytes.slice(offset, offset + length));
    offset += length;
  }
  if (offset < bytes.length) chunks.push(bytes.slice(offset));
  return chunks;
}

function generatedCases(fixture) {
  const seeds = new Map(fixture.seeds.map((seed) => [seed.id, seed]));
  const cases = fixture.seeds.map((seed) => ({
    id: seed.id,
    seedId: seed.id,
    mutation: "seed",
    bytes: seed.bytes,
    expected: seed.expected,
    options: seed.options ?? {},
    feeds: [
      { bytes: seed.bytes, options: { atMs: 1, ...seed.feed } },
      ...(seed.secondFeed === undefined
        ? []
        : [{ bytes: seed.secondFeed.bytes, options: { atMs: seed.secondFeed.atMs } }]),
    ],
    finish: seed.finish,
  }));
  for (const mutation of fixture.mutations) {
    const seed = seeds.get(mutation.seedId);
    if (seed === undefined) throw new Error(`fuzz mutation ${mutation.id} references unknown seed`);
    let bytes = seed.bytes;
    if (mutation.kind === "invalid-escape") {
      bytes = [...bytes];
      bytes[mutation.index] = mutation.byte;
    } else if (mutation.kind === "append-bytes") {
      bytes = [...bytes, ...mutation.bytes];
    } else if (mutation.kind === "truncate") {
      bytes = bytes.slice(0, mutation.length);
    }
    const chunks =
      mutation.kind === "byte-split" ? chunksFor(bytes, mutation.chunkLengths) : [bytes];
    cases.push({
      id: mutation.id,
      seedId: seed.id,
      mutation: mutation.kind,
      bytes,
      expected: mutation.expected ?? seed.expected,
      options: seed.options ?? {},
      feeds: chunks.map((chunk, index) => ({
        bytes: chunk,
        options: { atMs: index + 1, ...(index === 0 ? (seed.feed ?? {}) : {}) },
      })),
      finish: mutation.finish ?? seed.finish,
    });
  }
  if (cases.length > fixture.limits.maxCases) {
    throw new Error(
      `generated fuzz corpus has ${cases.length} cases; limit is ${fixture.limits.maxCases}`,
    );
  }
  return cases;
}

function summarize(events, snapshot) {
  const errorCodes = events.flatMap((event) => (event.type === "error" ? [event.code] : []));
  const eventTypes = [];
  for (const event of events) {
    const previous = eventTypes.at(-1);
    if (previous !== event.type) eventTypes.push(event.type);
  }
  return {
    outcome: errorCodes.length === 0 ? "accepted" : "rejected",
    eventTypes,
    errorCodes,
    finalState: snapshot.state,
  };
}

function inputRequest(value, limits) {
  const options = isRecord(value.options) ? value.options : {};
  const optionLimits = isRecord(options.limits) ? options.limits : {};
  const request = {
    options: {
      ...options,
      limits: {
        ...optionLimits,
        maxInputBytes: Math.min(
          optionLimits.maxInputBytes ?? limits.maxInputBytes,
          limits.maxInputBytes,
        ),
        maxEventsPerFeed: Math.min(
          optionLimits.maxEventsPerFeed ?? limits.maxEventsPerFeed,
          limits.maxEventsPerFeed,
        ),
      },
    },
    feeds: value.feeds,
    finish: value.finish,
  };
  const inputBytes = value.feeds.flatMap((feed) => feed.bytes);
  if (inputBytes.length > limits.maxInputBytes)
    throw new Error(`fuzz case ${value.id} exceeds input bound`);
  if (value.feeds.some((feed) => feed.bytes.length > limits.maxInputBytes)) {
    throw new Error(`fuzz case ${value.id} has a feed over the input bound`);
  }
  return { request, inputBytes };
}

function runCase(value, fixture, sourceDigest) {
  const { request, inputBytes } = inputRequest(value, fixture.limits);
  const inputDigest = digestJson(request);
  const command = [
    process.execPath,
    "--import",
    TSX_IMPORT,
    "--input-type=module",
    "--eval",
    CHILD_SOURCE,
  ];
  const commandDigest = digestJson(command);
  const child = spawnSync(
    process.execPath,
    ["--import", TSX_IMPORT, "--input-type=module", "--eval", CHILD_SOURCE],
    {
      cwd: ROOT,
      encoding: "utf8",
      input: JSON.stringify(request),
      timeout: fixture.limits.caseTimeoutMs,
      maxBuffer: fixture.limits.maxOutputBytes,
      env: CHILD_ENV,
    },
  );
  const stdout = child.stdout ?? "";
  const stderr = child.stderr ?? "";
  const parsed = (() => {
    if (child.error !== undefined || child.status !== 0) return null;
    try {
      return JSON.parse(stdout);
    } catch {
      return null;
    }
  })();
  const outputWithinBound =
    isRecord(parsed) && Array.isArray(parsed.events)
      ? parsed.events.length <= fixture.limits.maxEventsPerFeed * Math.max(1, value.feeds.length)
      : false;
  const observed =
    outputWithinBound &&
    isRecord(parsed) &&
    Array.isArray(parsed.events) &&
    isRecord(parsed.snapshot)
      ? summarize(parsed.events, parsed.snapshot)
      : null;
  const timedOut = child.error?.code === "ETIMEDOUT";
  const execution = {
    status:
      timedOut || !outputWithinBound
        ? "blocked"
        : child.error !== undefined || child.status !== 0
          ? "failed"
          : observed === null
            ? "blocked"
            : "passed",
    reason:
      child.error?.message ??
      (child.status !== 0
        ? `parser boundary exited with ${child.status ?? "signal"}`
        : observed === null
          ? "parser boundary returned no JSON result"
          : "parser boundary executed"),
    command,
    commandDigest,
    inputDigest,
    implementationDigest: sourceDigest,
    implementationSources: [
      { path: "packages/sytui-host-node/src/index.ts", sha256: sourceDigest },
    ],
    inputBytes: inputBytes.length,
    eventBound: fixture.limits.maxEventsPerFeed * Math.max(1, value.feeds.length),
    outputWithinBound,
    timedOut,
    timeoutMs: fixture.limits.caseTimeoutMs,
    exitCode: child.status,
    signal: child.signal,
    stdout: bounded(stdout, 4096),
    stderr: bounded(stderr, 4096),
    environmentPolicy: EXECUTION_ENVIRONMENT_POLICY,
    environmentPolicyDigest: EXECUTION_ENVIRONMENT_POLICY_DIGEST,
    environmentKeys: Object.keys(CHILD_ENV).toSorted(),
    environmentDigest: CHILD_ENV_DIGEST,
  };
  const match = observed !== null && digestJson(observed) === digestJson(value.expected);
  const status =
    execution.status === "passed" && match
      ? "passed"
      : execution.status === "passed"
        ? "failed"
        : "blocked";
  return {
    id: value.id,
    seedId: value.seedId,
    mutation: value.mutation,
    expected: value.expected,
    observed,
    status,
    match,
    inputDigest,
    implementationDigest: sourceDigest,
    execution: { ...execution, status },
    executionDigest: digestJson({ ...execution, status }),
  };
}

export function runFuzzCorpus(fixture = loadFixture(), caseId) {
  const sourceDigest = sha256(readFileSync(PARSER_SOURCE));
  if (!SHA256_PATTERN.test(sourceDigest))
    throw new Error("parser implementation digest is malformed");
  const allCases = generatedCases(fixture);
  const cases = caseId === undefined ? allCases : allCases.filter((value) => value.id === caseId);
  if (caseId !== undefined && cases.length === 0) throw new Error(`unknown fuzz case ${caseId}`);
  const executions = cases.map((value) => runCase(value, fixture, sourceDigest));
  const status = executions.some((execution) => execution.status === "failed")
    ? "failed"
    : executions.some((execution) => execution.status === "blocked")
      ? "blocked"
      : "passed";
  return {
    schemaVersion: 1,
    contractRevision: fixture.contractRevision,
    fixtureDigest: digestJson(fixture),
    implementationDigest: sourceDigest,
    corpusSize: executions.length,
    bounds: fixture.limits,
    runner: {
      network: false,
      credentials: false,
      parser: "packages/sytui-host-node/src/index.ts",
      environmentPolicy: EXECUTION_ENVIRONMENT_POLICY,
      environmentPolicyDigest: EXECUTION_ENVIRONMENT_POLICY_DIGEST,
      environmentKeys: Object.keys(CHILD_ENV).toSorted(),
      environmentDigest: CHILD_ENV_DIGEST,
    },
    executions,
    status,
  };
}

function parseArguments(argv) {
  let fixturePath = DEFAULT_FIXTURE;
  let caseId;
  let output;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--fixture") {
      fixturePath = resolve(argv[index + 1] ?? "");
      index += 1;
    } else if (argument === "--case-id") {
      caseId = argv[index + 1];
      index += 1;
    } else if (argument === "--output") {
      output = resolve(argv[index + 1] ?? "");
      index += 1;
    } else if (argument !== "--") {
      throw new Error(`unknown option ${argument}`);
    }
  }
  return { fixturePath, caseId, output };
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  const fixture = loadFixture(options.fixturePath);
  const report = runFuzzCorpus(fixture, options.caseId);
  const result =
    options.caseId === undefined
      ? report
      : (() => {
          const execution = report.executions.find((candidate) => candidate.id === options.caseId);
          if (execution === undefined) throw new Error(`unknown fuzz case ${options.caseId}`);
          return {
            caseId: execution.id,
            expected: execution.expected,
            observed: execution.observed,
            execution,
          };
        })();
  const serialized = `${JSON.stringify(result, null, 2)}\n`;
  if (options.output !== undefined) writeFileSync(options.output, serialized);
  process.stdout.write(serialized);
  const resultStatus = options.caseId === undefined ? report.status : result.execution.status;
  if (resultStatus !== "passed") process.exitCode = resultStatus === "blocked" ? 2 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (error) {
    process.stderr.write(
      `sytui parser fuzz: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }
}
