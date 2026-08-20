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
const MAX_FUZZ_INPUT_BYTES = 1_048_576;
const MAX_FUZZ_OUTPUT_BYTES = 1_048_576;
const MAX_CASE_TIMEOUT_MS = 10_000;
const MAX_FUZZ_EVENTS_PER_FEED = 4_096;
const MAX_FUZZ_FEEDS_PER_CASE = 1_024;
const SUPERVISOR_GRACE_MS = 2_000;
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
const GENERATOR_ALGORITHM = "sytui.seeded-xorshift32.v1";
const MAX_SPLIT_CHUNKS = 1_024;
const MAX_ENUMERATED_SPLITS = 256;
const MAX_ENUMERATED_INPUT_BYTES = 16;
const SUPERVISOR_SOURCE = `
import { spawn } from "node:child_process";

const input = JSON.parse(await new Promise((resolve, reject) => {
  let value = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { value += chunk; });
  process.stdin.on("end", () => resolve(value));
  process.stdin.on("error", reject);
}));
const maxOutputBytes = input.maxOutputBytes;
const output = { stdout: "", stderr: "", outputBytes: 0, outputLimitExceeded: false, timedOut: false, treeKilled: false };
let child;
let finished = false;
let timer;

function killTree() {
  if (child?.pid === undefined) return;
  output.treeKilled = true;
  try { process.kill(-child.pid, "SIGKILL"); } catch (error) { output.treeKilled = error !== undefined; }
  try { process.kill(child.pid, "SIGKILL"); } catch (error) { output.treeKilled = error !== undefined; }
}

function finish(result) {
  if (finished) return;
  finished = true;
  if (timer !== undefined) clearTimeout(timer);
  process.stdout.write(JSON.stringify({ ...output, ...result }));
}

function collect(name, chunk) {
  const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
  output.outputBytes += Buffer.byteLength(text);
  if (output.outputBytes > maxOutputBytes) {
    output.outputLimitExceeded = true;
    killTree();
    return;
  }
  output[name] += text;
}

try {
  child = spawn(input.command[0], input.command.slice(1), {
    cwd: input.cwd,
    env: input.env,
    detached: true,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => collect("stdout", chunk));
  child.stderr.on("data", (chunk) => collect("stderr", chunk));
  child.on("error", (error) => finish({ status: null, signal: null, error: { code: error.code, message: error.message } }));
  child.on("close", (status, signal) => finish({ status, signal, error: null }));
  if (input.input !== undefined) child.stdin.end(input.input);
  else child.stdin.end();
  timer = setTimeout(() => {
    output.timedOut = true;
    killTree();
  }, input.timeoutMs);
  const stop = () => { killTree(); finish({ status: null, signal: "SIGTERM", error: { message: "supervisor terminated" } }); };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
} catch (error) {
  finish({ status: null, signal: null, error: { message: error instanceof Error ? error.message : String(error) } });
}
`;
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

function seedState(seed) {
  const bytes = createHash("sha256").update(seed).digest();
  let state = bytes.readUInt32LE(0);
  if (state === 0) state = 0x9e3779b9;
  return state >>> 0;
}

function nextSeedByte(state) {
  let value = state >>> 0;
  value ^= value << 13;
  value ^= value >>> 17;
  value ^= value << 5;
  return { state: value >>> 0, byte: value & 0xff };
}

function seededCaseIdentity(seed, value) {
  let state = seedState(`${seed}\u0000${value.id}`);
  const random = [];
  for (let index = 0; index < 8; index += 1) {
    const next = nextSeedByte(state);
    state = next.state;
    random.push(next.byte);
  }
  return {
    algorithm: GENERATOR_ALGORITHM,
    seedDigest: sha256(seed),
    nonce: Buffer.from(random).toString("hex"),
    identity: digestJson({ algorithm: GENERATOR_ALGORITHM, seed, id: value.id, nonce: random }),
  };
}

function splitVariantCount(byteLength) {
  if (!Number.isSafeInteger(byteLength) || byteLength < 0) {
    throw new Error("byte split length must be a non-negative safe integer");
  }
  const exponent = Math.max(0, byteLength - 1);
  return exponent < 53
    ? 2 ** exponent
    : Object.freeze({ representation: "power-of-two", exponent });
}

function splitCoverage(bytes, boundaries, mode) {
  const totalVariants = splitVariantCount(bytes.length);
  const selectedBoundaries = boundaries.toSorted((left, right) => left - right);
  return {
    mode,
    exhaustive:
      mode === "not-applicable" || (typeof totalVariants === "number" && totalVariants === 1),
    totalVariants,
    executedVariants: 1,
    selected: {
      boundaryIndices: selectedBoundaries,
      boundaryDigest: digestJson(selectedBoundaries),
      chunkCount: selectedBoundaries.length + 1,
    },
  };
}

function splitBoundariesForChunks(chunks) {
  const boundaries = [];
  let offset = 0;
  for (let index = 0; index < chunks.length - 1; index += 1) {
    offset += chunks[index].length;
    boundaries.push(offset - 1);
  }
  return boundaries;
}

function seededSplit(bytes, seed, id) {
  if (bytes.length === 0) {
    return {
      chunks: [[]],
      coverage: splitCoverage(bytes, [], "sampled"),
    };
  }
  const boundaryCount = bytes.length - 1;
  const maxCuts = Math.min(boundaryCount, MAX_SPLIT_CHUNKS - 1);
  let state = seedState(`${seed}\u0000${id}\u0000split`);
  const first = nextSeedByte(state);
  state = first.state;
  if (boundaryCount <= 32) {
    const mask = state % 2 ** boundaryCount;
    const selectedBoundaries = [];
    for (let index = 0; index < boundaryCount; index += 1) {
      if (Math.floor(mask / 2 ** index) % 2 === 1) selectedBoundaries.push(index);
    }
    const chunks = [];
    let start = 0;
    for (const boundary of selectedBoundaries) {
      chunks.push(bytes.slice(start, boundary + 1));
      start = boundary + 1;
    }
    chunks.push(bytes.slice(start));
    return {
      chunks,
      coverage: splitCoverage(bytes, selectedBoundaries, "sampled"),
    };
  }
  const cutCount = first.byte % (maxCuts + 1);
  const boundaries = new Set();
  while (boundaries.size < cutCount) {
    const next = nextSeedByte(state);
    state = next.state;
    boundaries.add(next.state % boundaryCount);
  }
  const selectedBoundaries = [...boundaries].toSorted((left, right) => left - right);
  const chunks = [];
  let start = 0;
  for (const boundary of selectedBoundaries) {
    chunks.push(bytes.slice(start, boundary + 1));
    start = boundary + 1;
  }
  chunks.push(bytes.slice(start));
  return {
    chunks,
    coverage: splitCoverage(bytes, selectedBoundaries, "sampled"),
  };
}

export function enumerateByteSplits(bytes, limit = MAX_ENUMERATED_SPLITS) {
  if (!Array.isArray(bytes)) throw new Error("byte split input must be an array");
  bytes.forEach((byte, index) => requireByte(byte, `byte split input[${index}]`));
  if (!Number.isSafeInteger(limit) || limit <= 0)
    throw new Error("byte split limit must be positive");
  if (limit > MAX_ENUMERATED_SPLITS)
    throw new Error(`byte split limit exceeds ${MAX_ENUMERATED_SPLITS}`);
  if (bytes.length > MAX_ENUMERATED_INPUT_BYTES) {
    throw new Error(
      `byte split enumeration input exceeds ${MAX_ENUMERATED_INPUT_BYTES} bytes; use seeded sampling`,
    );
  }
  const total = splitVariantCount(bytes.length);
  const variants = Math.min(total, limit);
  const splits = [];
  for (let mask = 0; mask < variants; mask += 1) {
    const boundaries = [];
    for (let index = 0; index < bytes.length - 1; index += 1) {
      if ((mask & (2 ** index)) !== 0) boundaries.push(index);
    }
    const chunks = [];
    let start = 0;
    for (const boundary of boundaries) {
      chunks.push(bytes.slice(start, boundary + 1));
      start = boundary + 1;
    }
    chunks.push(bytes.slice(start));
    splits.push(chunks);
  }
  return splits;
}

export function runBoundedProcess(
  command,
  { cwd = ROOT, env = {}, input, timeoutMs, maxOutputBytes } = {},
) {
  if (!Array.isArray(command) || command.length === 0) throw new Error("bounded command is empty");
  const boundedTimeoutMs = requireBoundedPositiveInteger(
    timeoutMs,
    "bounded process timeoutMs",
    MAX_CASE_TIMEOUT_MS,
  );
  const boundedOutputBytes = requireBoundedPositiveInteger(
    maxOutputBytes,
    "bounded process maxOutputBytes",
    MAX_FUZZ_OUTPUT_BYTES,
  );
  const supervisorTimeoutMs = checkedAdd(
    boundedTimeoutMs,
    SUPERVISOR_GRACE_MS,
    "bounded supervisor timeout",
  );
  const supervisor = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", SUPERVISOR_SOURCE],
    {
      cwd,
      encoding: "utf8",
      input: JSON.stringify({
        command,
        cwd,
        env,
        input,
        timeoutMs: boundedTimeoutMs,
        maxOutputBytes: boundedOutputBytes,
      }),
      timeout: supervisorTimeoutMs,
      maxBuffer: Math.max(65_536, checkedMultiply(boundedOutputBytes, 2, "bounded output buffer")),
      windowsHide: true,
    },
  );
  const parsed = (() => {
    try {
      const value = JSON.parse(supervisor.stdout ?? "");
      return isRecord(value) ? value : null;
    } catch {
      return null;
    }
  })();
  if (parsed === null) {
    return {
      status: null,
      signal: supervisor.signal,
      stdout: "",
      stderr: bounded(supervisor.stderr ?? "", 4096),
      outputBytes: 0,
      outputLimitExceeded: false,
      timedOut: supervisor.error?.code === "ETIMEDOUT",
      treeKilled: false,
      error:
        supervisor.error === undefined
          ? { message: "bounded supervisor returned no result" }
          : {
              code: supervisor.error.code,
              message: supervisor.error.message,
            },
    };
  }
  return {
    status: Number.isSafeInteger(parsed.status) ? parsed.status : null,
    signal: typeof parsed.signal === "string" ? parsed.signal : null,
    stdout: typeof parsed.stdout === "string" ? parsed.stdout : "",
    stderr: typeof parsed.stderr === "string" ? parsed.stderr : "",
    outputBytes: Number.isSafeInteger(parsed.outputBytes) ? parsed.outputBytes : 0,
    outputLimitExceeded: parsed.outputLimitExceeded === true,
    timedOut: parsed.timedOut === true || supervisor.error?.code === "ETIMEDOUT",
    treeKilled: parsed.treeKilled === true,
    error: isRecord(parsed.error) ? parsed.error : null,
  };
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

function requireBoundedPositiveInteger(value, label, maximum) {
  const integer = requirePositiveInteger(value, label);
  if (integer > maximum) throw new Error(`${label} exceeds ${maximum} hard ceiling`);
  return integer;
}

function checkedAdd(left, right, label) {
  if (!Number.isSafeInteger(left) || !Number.isSafeInteger(right)) {
    throw new Error(`${label} operands must be safe integers`);
  }
  const result = left + right;
  if (!Number.isSafeInteger(result)) throw new Error(`${label} exceeds safe integer range`);
  return result;
}

function checkedMultiply(left, right, label) {
  if (!Number.isSafeInteger(left) || !Number.isSafeInteger(right)) {
    throw new Error(`${label} operands must be safe integers`);
  }
  const result = left * right;
  if (!Number.isSafeInteger(result)) throw new Error(`${label} exceeds safe integer range`);
  return result;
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
  if (limits.maxInputBytes > MAX_FUZZ_INPUT_BYTES)
    throw new Error(`fuzz fixture maxInputBytes exceeds ${MAX_FUZZ_INPUT_BYTES} byte hard ceiling`);
  if (limits.maxOutputBytes > MAX_FUZZ_OUTPUT_BYTES)
    throw new Error(
      `fuzz fixture maxOutputBytes exceeds ${MAX_FUZZ_OUTPUT_BYTES} byte hard ceiling`,
    );
  if (limits.caseTimeoutMs > MAX_CASE_TIMEOUT_MS)
    throw new Error(`fuzz fixture caseTimeoutMs exceeds ${MAX_CASE_TIMEOUT_MS} ms hard ceiling`);
  if (limits.maxEventsPerFeed > MAX_FUZZ_EVENTS_PER_FEED)
    throw new Error(
      `fuzz fixture maxEventsPerFeed exceeds ${MAX_FUZZ_EVENTS_PER_FEED} event hard ceiling`,
    );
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
    if (
      ![
        "byte-split",
        "invalid-escape",
        "append-bytes",
        "truncate",
        "malformed-combination",
        "state-combination",
        "limit-combination",
        "timeout-combination",
        "route-tail-combination",
      ].includes(kind)
    ) {
      throw new Error(`fuzz mutation ${id} has unsupported kind ${kind}`);
    }
    if (kind === "byte-split") {
      if (!Array.isArray(valueMutation.chunkLengths) || valueMutation.chunkLengths.length === 0) {
        throw new Error(`fuzz mutation ${id}.chunkLengths must be non-empty`);
      }
      if (valueMutation.chunkLengths.length > MAX_FUZZ_FEEDS_PER_CASE) {
        throw new Error(
          `fuzz mutation ${id}.chunkLengths exceeds ${MAX_FUZZ_FEEDS_PER_CASE} feed hard ceiling`,
        );
      }
      valueMutation.chunkLengths.forEach((length, lengthIndex) =>
        requirePositiveInteger(length, `fuzz mutation ${id}.chunkLengths[${lengthIndex}]`),
      );
    }
    if (kind === "invalid-escape" || kind === "malformed-combination") {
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
    if (kind.endsWith("-combination")) {
      if (valueMutation.options !== undefined)
        requireRecord(valueMutation.options, `fuzz mutation ${id}.options`);
      if (valueMutation.feed !== undefined)
        requireRecord(valueMutation.feed, `fuzz mutation ${id}.feed`);
      if (valueMutation.secondFeed !== undefined)
        requireRecord(valueMutation.secondFeed, `fuzz mutation ${id}.secondFeed`);
      if (valueMutation.bytes !== undefined) {
        if (!Array.isArray(valueMutation.bytes))
          throw new Error(`fuzz mutation ${id}.bytes must be an array`);
        valueMutation.bytes.forEach((byte, byteIndex) =>
          requireByte(byte, `fuzz mutation ${id}.bytes[${byteIndex}]`),
        );
      }
    }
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
    if (chunks.length >= MAX_FUZZ_FEEDS_PER_CASE) {
      throw new Error(`fuzz case exceeds ${MAX_FUZZ_FEEDS_PER_CASE} feed hard ceiling`);
    }
    chunks.push(bytes.slice(offset, offset + length));
    offset += length;
  }
  if (offset < bytes.length) {
    if (chunks.length >= MAX_FUZZ_FEEDS_PER_CASE) {
      throw new Error(`fuzz case exceeds ${MAX_FUZZ_FEEDS_PER_CASE} feed hard ceiling`);
    }
    chunks.push(bytes.slice(offset));
  }
  return chunks;
}

function generatedCases(fixture) {
  const seeds = new Map(fixture.seeds.map((seed) => [seed.id, seed]));
  const generationSeedDigest = sha256(fixture.seed);
  const cases = fixture.seeds.map((seed) => {
    const splitEligible =
      seed.secondFeed === undefined &&
      seed.finish === undefined &&
      seed.feed?.routeGeneration === undefined &&
      seed.options?.routeGeneration === undefined;
    const split = splitEligible
      ? seededSplit(seed.bytes, fixture.seed, seed.id)
      : {
          chunks: [seed.bytes],
          coverage: splitCoverage(seed.bytes, [], "not-applicable"),
        };
    return {
      id: seed.id,
      seedId: seed.id,
      mutation: "seed",
      bytes: seed.bytes,
      expected: seed.expected,
      options: seed.options ?? {},
      feeds: split.chunks
        .map((bytes, index) => ({
          bytes,
          options: { atMs: index + 1, ...(index === 0 ? seed.feed : {}) },
        }))
        .concat(
          seed.secondFeed === undefined
            ? []
            : [{ bytes: seed.secondFeed.bytes, options: { atMs: seed.secondFeed.atMs } }],
        ),
      finish: seed.finish,
      generation: {
        ...seededCaseIdentity(fixture.seed, seed),
        splitVariants: split.coverage.totalVariants,
        splitCoverage: split.coverage,
      },
    };
  });
  for (const mutation of fixture.mutations) {
    const seed = seeds.get(mutation.seedId);
    if (seed === undefined) throw new Error(`fuzz mutation ${mutation.id} references unknown seed`);
    let bytes = seed.bytes;
    if (mutation.kind === "invalid-escape" || mutation.kind === "malformed-combination") {
      bytes = [...bytes];
      if (mutation.index !== undefined) bytes[mutation.index] = mutation.byte;
    } else if (mutation.kind === "append-bytes") {
      bytes = [...bytes, ...mutation.bytes];
    } else if (mutation.kind === "truncate") {
      bytes = bytes.slice(0, mutation.length);
    }
    const chunks =
      mutation.kind === "byte-split" ? chunksFor(bytes, mutation.chunkLengths) : [bytes];
    const splitCoverageValue =
      mutation.kind === "byte-split"
        ? splitCoverage(bytes, splitBoundariesForChunks(chunks), "explicit")
        : splitCoverage(bytes, [], "not-applicable");
    const options = {
      ...seed.options,
      ...mutation.options,
      limits: {
        ...(isRecord(seed.options?.limits) ? seed.options.limits : {}),
        ...(isRecord(mutation.options?.limits) ? mutation.options.limits : {}),
      },
    };
    const secondFeed = mutation.secondFeed ?? seed.secondFeed;
    const feeds = chunks.map((chunk, index) => ({
      bytes: chunk,
      options: {
        atMs: index + 1,
        ...(index === 0 ? (seed.feed ?? {}) : {}),
        ...(index === 0 ? (mutation.feed ?? {}) : {}),
      },
    }));
    if (secondFeed !== undefined && mutation.kind !== "byte-split") {
      feeds.push({ bytes: secondFeed.bytes, options: { atMs: secondFeed.atMs } });
    }
    cases.push({
      id: mutation.id,
      seedId: seed.id,
      mutation: mutation.kind,
      bytes,
      expected: mutation.expected ?? seed.expected,
      options,
      feeds,
      finish: mutation.finish ?? seed.finish,
      generation: {
        ...seededCaseIdentity(fixture.seed, mutation),
        seedDigest: generationSeedDigest,
        splitVariants:
          mutation.kind === "byte-split" ? splitCoverageValue.totalVariants : undefined,
        splitCoverage: mutation.kind === "byte-split" ? splitCoverageValue : undefined,
      },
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

function minimizedFailure(value, fixture, expected, sourceDigest) {
  let bytes = value.feeds.flatMap((feed) => feed.bytes);
  let attempts = 0;
  while (bytes.length > 1 && attempts < 8) {
    const candidate = bytes.slice(0, Math.ceil(bytes.length / 2));
    const candidateValue = {
      ...value,
      feeds: [{ bytes: candidate, options: value.feeds[0]?.options ?? {} }],
    };
    const { request } = inputRequest(candidateValue, fixture.limits);
    const child = runBoundedProcess(
      [process.execPath, "--import", TSX_IMPORT, "--input-type=module", "--eval", CHILD_SOURCE],
      {
        cwd: ROOT,
        input: JSON.stringify(request),
        timeoutMs: fixture.limits.caseTimeoutMs,
        maxOutputBytes: fixture.limits.maxOutputBytes,
        env: CHILD_ENV,
      },
    );
    let observed = null;
    if (child.status === 0 && child.error === null) {
      try {
        const parsed = JSON.parse(child.stdout);
        if (isRecord(parsed) && Array.isArray(parsed.events) && isRecord(parsed.snapshot)) {
          observed = summarize(parsed.events, parsed.snapshot);
        }
      } catch {
        observed = null;
      }
    }
    if (observed === null || digestJson(observed) !== digestJson(expected)) bytes = candidate;
    else break;
    attempts += 1;
  }
  return {
    algorithm: "sytui.prefix-ddmin.v1",
    attempts,
    bytes,
    inputDigest: digestJson({ request: { feeds: [{ bytes }] }, sourceDigest }),
    byteCount: bytes.length,
  };
}

function inputRequest(value, limits) {
  if (!Array.isArray(value.feeds) || value.feeds.length === 0) {
    throw new Error(`fuzz case ${value.id} must contain feeds`);
  }
  if (value.feeds.length > MAX_FUZZ_FEEDS_PER_CASE) {
    throw new Error(`fuzz case ${value.id} exceeds ${MAX_FUZZ_FEEDS_PER_CASE} feed hard ceiling`);
  }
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
  const eventBound = checkedMultiply(
    fixture.limits.maxEventsPerFeed,
    Math.max(1, value.feeds.length),
    `fuzz case ${value.id} event bound`,
  );
  const inputDigest = digestJson({ request, generation: value.generation });
  const command = [
    process.execPath,
    "--import",
    TSX_IMPORT,
    "--input-type=module",
    "--eval",
    CHILD_SOURCE,
  ];
  const commandDigest = digestJson(command);
  const child = runBoundedProcess(
    [process.execPath, "--import", TSX_IMPORT, "--input-type=module", "--eval", CHILD_SOURCE],
    {
      cwd: ROOT,
      input: JSON.stringify(request),
      timeoutMs: fixture.limits.caseTimeoutMs,
      maxOutputBytes: fixture.limits.maxOutputBytes,
      env: CHILD_ENV,
    },
  );
  const stdout = child.stdout;
  const stderr = child.stderr;
  const parsed = (() => {
    if (child.error !== null || child.status !== 0) return null;
    try {
      return JSON.parse(stdout);
    } catch {
      return null;
    }
  })();
  const outputWithinBound =
    isRecord(parsed) && Array.isArray(parsed.events) ? parsed.events.length <= eventBound : false;
  const observed =
    outputWithinBound &&
    isRecord(parsed) &&
    Array.isArray(parsed.events) &&
    isRecord(parsed.snapshot)
      ? summarize(parsed.events, parsed.snapshot)
      : null;
  const timedOut = child.timedOut;
  const outputLimitExceeded = child.outputLimitExceeded;
  const execution = {
    status:
      timedOut || !outputWithinBound
        ? "blocked"
        : child.error !== null || child.status !== 0
          ? "failed"
          : observed === null
            ? "blocked"
            : "passed",
    reason: timedOut
      ? "parser boundary exceeded its hard timeout"
      : outputLimitExceeded
        ? "parser boundary exceeded its hard output limit"
        : (child.error?.message ??
          (child.status !== 0
            ? `parser boundary exited with ${child.status ?? "signal"}`
            : observed === null
              ? "parser boundary returned no JSON result"
              : "parser boundary executed")),
    command,
    commandDigest,
    inputDigest,
    implementationDigest: sourceDigest,
    implementationSources: [
      { path: "packages/sytui-host-node/src/index.ts", sha256: sourceDigest },
    ],
    inputBytes: inputBytes.length,
    eventBound,
    outputWithinBound,
    outputLimitExceeded,
    outputBytes: child.outputBytes,
    timedOut,
    treeKilled: child.treeKilled,
    timeoutMs: fixture.limits.caseTimeoutMs,
    exitCode: child.status,
    signal: child.signal,
    error: child.error,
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
  const failure =
    status === "failed"
      ? {
          caseIdentity: value.generation?.identity ?? null,
          seedDigest: value.generation?.seedDigest ?? null,
          minimized: minimizedFailure(value, fixture, value.expected, sourceDigest),
        }
      : null;
  return {
    id: value.id,
    seedId: value.seedId,
    mutation: value.mutation,
    caseIdentity: value.generation?.identity ?? null,
    generation: value.generation,
    expected: value.expected,
    observed,
    status,
    match,
    inputDigest,
    implementationDigest: sourceDigest,
    execution: { ...execution, status },
    executionDigest: digestJson({ ...execution, status }),
    failure,
  };
}

export function runFuzzCorpus(fixture = loadFixture(), caseId) {
  validateFixture(fixture);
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
    generation: {
      algorithm: GENERATOR_ALGORITHM,
      seed: fixture.seed,
      seedDigest: sha256(fixture.seed),
      boundedCaseCount: fixture.limits.maxCases,
      splitChunkLimit: MAX_SPLIT_CHUNKS,
      splitEnumerationLimit: MAX_ENUMERATED_SPLITS,
    },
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
