#!/usr/bin/env node

import { fileURLToPath } from "node:url";
import { resolve as resolvePath } from "node:path";

import {
  FAST_GATE_KILL_GRACE_MS,
  errorMessage,
  runStageProcess,
  terminateProcessTree,
} from "./fast-gate-process.mjs";

export { FAST_GATE_KILL_GRACE_MS, terminateProcessTree } from "./fast-gate-process.mjs";

export const FAST_GATE_STAGE_DEADLINES = Object.freeze([
  // The complete strict SyTUI graph includes every adapter and fixture. Keep
  // the gate bounded, but allow a cold TypeScript process to finish on the
  // supported CI runners before declaring the contract unavailable.
  // The full strict graph is intentionally broad. Keep enough headroom for a
  // cold Node/TypeScript process on the supported developer and CI hosts.
  Object.freeze({ name: "sytui:typecheck", timeoutMs: 240_000 }),
  Object.freeze({ name: "sytui:package:metadata", timeoutMs: 60_000 }),
  Object.freeze({ name: "sytui:package:build", timeoutMs: 180_000 }),
  Object.freeze({ name: "sytui:lint:fast", timeoutMs: 180_000 }),
  Object.freeze({ name: "sytui:format:check", timeoutMs: 120_000 }),
  Object.freeze({ name: "sytui:boundaries", timeoutMs: 60_000 }),
  Object.freeze({ name: "sytui:errors", timeoutMs: 60_000 }),
  Object.freeze({ name: "sytui:quality", timeoutMs: 120_000 }),
  Object.freeze({ name: "sytui:quality:test", timeoutMs: 120_000 }),
  // Testing includes the bounded-but-large content and dirty-equivalence
  // corpora; keep their package lane below the total gate deadline.
  // The package suite includes the complete testing/equivalence corpora and
  // packed starter checks; keep it bounded without making a clean cold run
  // depend on host scheduling luck.
  Object.freeze({ name: "sytui:package:test", timeoutMs: 540_000 }),
  Object.freeze({ name: "sytui:example:agent-console:build", timeoutMs: 25_000 }),
  Object.freeze({ name: "sytui:example:agent-console:test", timeoutMs: 25_000 }),
  Object.freeze({ name: "sytui:example:agent-console:pack-install", timeoutMs: 25_000 }),
  Object.freeze({ name: "sytui:example:agent-console:pty", timeoutMs: 25_000 }),
  Object.freeze({ name: "sytui:example:pty-smoke", timeoutMs: 25_000 }),
  Object.freeze({ name: "sytui:example:showcase", timeoutMs: 30_000 }),
  Object.freeze({ name: "sytui:example:runtime:check", timeoutMs: 300_000 }),
  Object.freeze({ name: "sytui:artifacts:check", timeoutMs: 120_000 }),
  Object.freeze({ name: "sytui:script:test:fast", timeoutMs: 300_000 }),
]);

export const FAST_GATE_STAGES = Object.freeze(FAST_GATE_STAGE_DEADLINES.map(({ name }) => name));
export const FAST_GATE_STAGE_TIMEOUTS_MS = Object.freeze(
  Object.fromEntries(FAST_GATE_STAGE_DEADLINES.map(({ name, timeoutMs }) => [name, timeoutMs])),
);
export const FAST_GATE_TOTAL_TIMEOUT_MS = 1_200_000;

export const FAST_GATE_CONDITIONAL_EVIDENCE = Object.freeze({
  "sytui:example:pty-smoke":
    "physical PTY evidence is conditional; unavailable primitives must report an explicit skip",
});

const DEFAULT_LOGGER = Object.freeze({
  info: (...args) => console.log(...args),
  error: (...args) => console.error(...args),
});

function positiveInteger(value, label) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return value;
}

function timeoutFromEnvironment(environment, key) {
  const value = environment[key];
  if (value === undefined) return undefined;
  return positiveInteger(Number(value), key);
}

function stageTimeout(stage, stageTimeouts) {
  if (stageTimeouts instanceof Map) return stageTimeouts.get(stage);
  if (typeof stageTimeouts === "object" && stageTimeouts !== null) return stageTimeouts[stage];
  return undefined;
}

function elapsedSince(startedAt) {
  return Math.round(performance.now() - startedAt);
}

/** Preserve the stage runner API while keeping process supervision isolated. */
export function runStage(stage, options = {}) {
  const timeoutMs = options.timeoutMs ?? FAST_GATE_STAGE_TIMEOUTS_MS[stage];
  return runStageProcess(stage, { ...options, timeoutMs });
}

function totalTimeoutResult(startedAt, timeoutMs, stage, results) {
  const elapsedMs = elapsedSince(startedAt);
  return {
    ok: false,
    status: "total-timeout",
    reason: "total-timeout",
    stage,
    failedStage: stage,
    timeoutMs,
    elapsedMs,
    results,
    message: `[sytui:fast] total deadline exceeded after ${timeoutMs}ms while running ${stage}`,
  };
}

export async function runFastGate({
  stages = FAST_GATE_STAGES,
  stageTimeoutsMs = FAST_GATE_STAGE_TIMEOUTS_MS,
  stageTimeoutMs,
  totalTimeoutMs = FAST_GATE_TOTAL_TIMEOUT_MS,
  command,
  argsForStage = (stage) => ["run", stage],
  cwd,
  env = process.env,
  spawnProcess,
  terminate = terminateProcessTree,
  killGraceMs = FAST_GATE_KILL_GRACE_MS,
  logger = DEFAULT_LOGGER,
} = {}) {
  positiveInteger(totalTimeoutMs, "total deadline");
  const startedAt = performance.now();
  const controller = new AbortController();
  const results = [];
  let currentStage = "before stages";
  const totalTimer = setTimeout(() => {
    logger.error(
      `[sytui:fast] total deadline exceeded after ${totalTimeoutMs}ms while running ${currentStage}`,
    );
    controller.abort({ kind: "total-timeout", stage: currentStage });
  }, totalTimeoutMs);

  try {
    for (const stage of stages) {
      currentStage = stage;
      const evidenceNote = FAST_GATE_CONDITIONAL_EVIDENCE[stage];
      if (evidenceNote !== undefined) logger.info(`[sytui:fast] ${stage}: ${evidenceNote}`);
      if (controller.signal.aborted) {
        return totalTimeoutResult(startedAt, totalTimeoutMs, currentStage, results);
      }
      const configuredTimeout =
        stageTimeoutMs ??
        stageTimeout(stage, stageTimeoutsMs) ??
        (() => {
          throw new Error(`missing deadline for ${stage}`);
        })();
      const result = await runStage(stage, {
        command,
        args: argsForStage(stage),
        cwd,
        env,
        timeoutMs: configuredTimeout,
        signal: controller.signal,
        spawnProcess,
        terminate,
        killGraceMs,
        logger,
      });
      results.push(result);
      if (!result.ok) {
        return {
          ok: false,
          status: result.status,
          reason: result.reason,
          stage: result.stage,
          failedStage: result.stage,
          timeoutMs: result.reason === "total-timeout" ? totalTimeoutMs : result.timeoutMs,
          elapsedMs: elapsedSince(startedAt),
          results,
          message: result.message,
        };
      }
    }
    return {
      ok: true,
      status: "passed",
      reason: "passed",
      elapsedMs: elapsedSince(startedAt),
      results,
    };
  } finally {
    clearTimeout(totalTimer);
  }
}

export function parseFastGateArguments(args) {
  let stageTimeoutMs;
  let totalTimeoutMs;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument !== "--stage-timeout-ms" && argument !== "--total-timeout-ms") {
      throw new Error(`unknown argument ${argument}`);
    }
    const value = args[index + 1];
    if (value === undefined) throw new Error(`${argument} requires a value`);
    const timeoutMs = positiveInteger(Number(value), argument);
    if (argument === "--stage-timeout-ms") stageTimeoutMs = timeoutMs;
    else totalTimeoutMs = timeoutMs;
    index += 1;
  }
  return { stageTimeoutMs, totalTimeoutMs };
}

export async function main(args = process.argv.slice(2), environment = process.env) {
  const cli = parseFastGateArguments(args);
  const stageTimeoutMs =
    cli.stageTimeoutMs ?? timeoutFromEnvironment(environment, "SYTUI_FAST_GATE_STAGE_TIMEOUT_MS");
  const totalTimeoutMs =
    cli.totalTimeoutMs ??
    timeoutFromEnvironment(environment, "SYTUI_FAST_GATE_TOTAL_TIMEOUT_MS") ??
    FAST_GATE_TOTAL_TIMEOUT_MS;
  const result = await runFastGate({ stageTimeoutMs, totalTimeoutMs, env: environment });
  if (!result.ok) process.exitCode = 1;
  return result;
}

if (
  process.argv[1] !== undefined &&
  resolvePath(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    await main();
  } catch (error) {
    console.error(`[sytui:fast] gate failed: ${errorMessage(error)}`);
    process.exitCode = 1;
  }
}
