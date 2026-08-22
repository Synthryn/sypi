#!/usr/bin/env node

import { spawn } from "node:child_process";
import { dirname, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolvePath(dirname(fileURLToPath(import.meta.url)), "../..");
const NPM_COMMAND = process.platform === "win32" ? "npm.cmd" : "npm";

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

export function errorMessage(error) {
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

function elapsedSince(startedAt) {
  return Math.round(performance.now() - startedAt);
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
 * Run one gate stage with its own deadline. The scheduler supplies the stage
 * deadline; this module owns child lifecycle and process-tree supervision.
 */
export function runStageProcess(
  stage,
  {
    command = NPM_COMMAND,
    args = ["run", stage],
    cwd = ROOT,
    env = process.env,
    timeoutMs,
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
