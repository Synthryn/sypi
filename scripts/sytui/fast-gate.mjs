#!/usr/bin/env node

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve as resolvePath } from "node:path";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "../..");
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";

export const FAST_GATE_STAGE_DEADLINES = Object.freeze([
  Object.freeze({ name: "sytui:typecheck", timeoutMs: 120_000 }),
  Object.freeze({ name: "sytui:package:metadata", timeoutMs: 60_000 }),
  Object.freeze({ name: "sytui:package:build", timeoutMs: 180_000 }),
  Object.freeze({ name: "sytui:lint:fast", timeoutMs: 180_000 }),
  Object.freeze({ name: "sytui:format:check", timeoutMs: 120_000 }),
  Object.freeze({ name: "sytui:boundaries", timeoutMs: 60_000 }),
  Object.freeze({ name: "sytui:errors", timeoutMs: 60_000 }),
  Object.freeze({ name: "sytui:quality", timeoutMs: 120_000 }),
  Object.freeze({ name: "sytui:quality:test", timeoutMs: 120_000 }),
  Object.freeze({ name: "sytui:package:test", timeoutMs: 300_000 }),
  Object.freeze({ name: "sytui:example:runtime:check", timeoutMs: 300_000 }),
  Object.freeze({ name: "sytui:artifacts:check", timeoutMs: 120_000 }),
  Object.freeze({ name: "sytui:script:test:fast", timeoutMs: 300_000 }),
]);

export const FAST_GATE_STAGES = Object.freeze(FAST_GATE_STAGE_DEADLINES.map(({ name }) => name));
export const FAST_GATE_STAGE_TIMEOUTS_MS = Object.freeze(
  Object.fromEntries(FAST_GATE_STAGE_DEADLINES.map(({ name, timeoutMs }) => [name, timeoutMs])),
);
export const FAST_GATE_TOTAL_TIMEOUT_MS = 900_000;
export const FAST_GATE_KILL_GRACE_MS = 250;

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
  const timeoutMs = Number(value);
  return positiveInteger(timeoutMs, key);
}

function stageTimeout(stage, stageTimeouts) {
  if (stageTimeouts instanceof Map) return stageTimeouts.get(stage);
  if (typeof stageTimeouts === "object" && stageTimeouts !== null) {
    return stageTimeouts[stage];
  }
  return undefined;
}

function elapsedSince(startedAt) {
  return Math.round(performance.now() - startedAt);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function isMissingProcess(error) {
  return error instanceof Error && "code" in error && error.code === "ESRCH";
}

function signalProcess(kill, pid, signal) {
  try {
    kill(-pid, signal);
    return;
  } catch (error) {
    if (!isMissingProcess(error)) throw error;
  }

  try {
    kill(pid, signal);
  } catch (error) {
    if (!isMissingProcess(error)) throw error;
  }
}

function runTaskkill(pid) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const taskkill = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
    stdio: "ignore",
    windowsHide: true,
  });
  taskkill.once("error", reject);
  taskkill.once("close", (code) => {
    if (code === 0 || code === 128) resolve();
    else reject(new Error(`taskkill exited with code ${String(code)}`));
  });
  return promise;
}

/**
 * Terminate a child and every process in its detached process group.
 * Windows has no process-group signal equivalent, so taskkill's tree mode is
 * used there instead.
 */
export async function terminateProcessTree(
  pid,
  {
    platform = process.platform,
    kill = (targetPid, signal) => process.kill(targetPid, signal),
    graceMs = FAST_GATE_KILL_GRACE_MS,
  } = {},
) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  if (platform === "win32") {
    try {
      await runTaskkill(pid);
    } catch (error) {
      try {
        kill(pid, "SIGTERM");
      } catch (fallbackError) {
        if (!isMissingProcess(fallbackError)) {
          throw new Error(`${errorMessage(error)}; ${errorMessage(fallbackError)}`, {
            cause: fallbackError,
          });
        }
      }
    }
    return;
  }

  signalProcess(kill, pid, "SIGTERM");
  const delay = Promise.withResolvers();
  setTimeout(() => delay.resolve(), graceMs);
  await delay.promise;
  signalProcess(kill, pid, "SIGKILL");
}

function timeoutResult(stage, reason, timeoutMs, startedAt, pid, terminationError) {
  const reasonLabel = reason === "total-timeout" ? "total deadline" : "stage deadline";
  const message =
    reason === "total-timeout"
      ? `[sytui:fast] total deadline exceeded while running ${stage}`
      : `[sytui:fast] stage ${stage} timed out after ${timeoutMs}ms`;
  return {
    ok: false,
    status: reason === "total-timeout" ? "total-timeout" : "timed-out",
    reason,
    stage,
    failedStage: stage,
    pid,
    timeoutMs,
    elapsedMs: elapsedSince(startedAt),
    message:
      terminationError === undefined ? message : `${message}; ${reasonLabel}: ${terminationError}`,
  };
}

/**
 * Run one gate stage with its own deadline. The caller may abort the stage
 * with a total-deadline reason; both paths terminate the complete child tree.
 */
export function runStage(
  stage,
  {
    command = NPM_COMMAND,
    args = ["run", stage],
    cwd = ROOT,
    env = process.env,
    timeoutMs = FAST_GATE_STAGE_TIMEOUTS_MS[stage],
    signal,
    spawnProcess = spawn,
    terminate = terminateProcessTree,
    killGraceMs = FAST_GATE_KILL_GRACE_MS,
    logger = DEFAULT_LOGGER,
  } = {},
) {
  positiveInteger(timeoutMs, `deadline for ${stage}`);
  if (signal?.aborted) {
    return Promise.resolve(
      timeoutResult(stage, "total-timeout", timeoutMs, performance.now(), undefined),
    );
  }

  const startedAt = performance.now();
  let child;
  try {
    child = spawnProcess(command, args, {
      cwd,
      env,
      stdio: "inherit",
      detached: process.platform !== "win32",
      shell: process.platform === "win32",
      windowsHide: true,
    });
  } catch (error) {
    const message = `[sytui:fast] stage ${stage} failed to start: ${errorMessage(error)}`;
    logger.error(message);
    return Promise.resolve({
      ok: false,
      status: "failed",
      reason: "spawn-failed",
      stage,
      failedStage: stage,
      elapsedMs: elapsedSince(startedAt),
      message,
    });
  }

  const deferred = Promise.withResolvers();
  const { promise, resolve } = deferred;
  const run = () => {
    const pid = child.pid;
    let settled = false;
    let stopPromise;
    let timeoutReason;
    let timer;

    const settle = (result) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };

    const stop = (reason) => {
      if (stopPromise !== undefined) return stopPromise;
      timeoutReason = reason;
      const timeout = reason === "total-timeout" ? undefined : timeoutMs;
      const timeoutMessage = `[sytui:fast] stage ${stage} timed out after ${timeoutMs}ms`;
      if (reason === "stage-timeout") logger.error(timeoutMessage);
      stopPromise = (async () => {
        let terminationError;
        try {
          await terminate(pid, { graceMs: killGraceMs });
        } catch (error) {
          terminationError = errorMessage(error);
        }
        settle(timeoutResult(stage, reason, timeout, startedAt, pid, terminationError));
      })();
      return stopPromise;
    };

    const onAbort = () => {
      void stop("total-timeout");
    };

    timer = setTimeout(() => {
      void stop("stage-timeout");
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });

    child.once("error", (error) => {
      if (timeoutReason !== undefined) return;
      const message = `[sytui:fast] stage ${stage} failed to start: ${errorMessage(error)}`;
      logger.error(message);
      settle({
        ok: false,
        status: "failed",
        reason: "spawn-failed",
        stage,
        failedStage: stage,
        pid,
        elapsedMs: elapsedSince(startedAt),
        message,
      });
    });
    child.once("close", (code, signalName) => {
      if (timeoutReason !== undefined) return;
      if (code === 0) {
        const elapsedMs = elapsedSince(startedAt);
        logger.info(`[sytui:fast] stage ${stage} passed in ${elapsedMs}ms`);
        settle({
          ok: true,
          status: "passed",
          reason: "passed",
          stage,
          pid,
          code,
          elapsedMs,
        });
        return;
      }
      const exit = signalName === null ? `exit code ${String(code)}` : `signal ${signalName}`;
      const message = `[sytui:fast] stage ${stage} failed with ${exit}`;
      logger.error(message);
      settle({
        ok: false,
        status: "failed",
        reason: "stage-failed",
        stage,
        failedStage: stage,
        pid,
        code,
        signal: signalName,
        elapsedMs: elapsedSince(startedAt),
        message,
      });
    });
  };
  run();
  return promise;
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
  command = NPM_COMMAND,
  argsForStage = (stage) => ["run", stage],
  cwd = ROOT,
  env = process.env,
  spawnProcess = spawn,
  terminate = terminateProcessTree,
  killGraceMs = FAST_GATE_KILL_GRACE_MS,
  logger = DEFAULT_LOGGER,
} = {}) {
  positiveInteger(totalTimeoutMs, "total deadline");
  const startedAt = performance.now();
  const controller = new AbortController();
  const results = [];
  let currentStage = "before stages";
  let totalTimer;

  const onTotalTimeout = () => {
    logger.error(
      `[sytui:fast] total deadline exceeded after ${totalTimeoutMs}ms while running ${currentStage}`,
    );
    controller.abort({ kind: "total-timeout", stage: currentStage });
  };
  totalTimer = setTimeout(onTotalTimeout, totalTimeoutMs);

  try {
    for (const stage of stages) {
      currentStage = stage;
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
    if (argument === "--stage-timeout-ms" || argument === "--total-timeout-ms") {
      const value = args[index + 1];
      if (value === undefined) throw new Error(`${argument} requires a value`);
      const timeoutMs = positiveInteger(Number(value), argument);
      if (argument === "--stage-timeout-ms") stageTimeoutMs = timeoutMs;
      else totalTimeoutMs = timeoutMs;
      index += 1;
      continue;
    }
    throw new Error(`unknown argument ${argument}`);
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
