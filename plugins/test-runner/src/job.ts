import { rmSync } from "node:fs";
import type { Settings } from "./config.ts";
import { type Run } from "./model.ts";
import type { Plan } from "./plan.ts";
import { execute, type Tally } from "./run.ts";
import { clip } from "@synthryn/sypi/sdk/host";

/** A run that is going: callers join it by waiting for `done`. */
export interface Job {
  readonly key: string;
  readonly plan: Plan;
  readonly trigger: Run["trigger"];
  readonly startedAt: number;
  readonly tally: Tally;
  readonly controller: AbortController;
  readonly done: Promise<Run>;
}

/** A timer as a promise that resolves undefined, with a way to cancel it. */
export const after = (ms: number): { promise: Promise<undefined>; cancel(): void } => {
  const { promise, resolve: done } = Promise.withResolvers<undefined>();
  const timer = setTimeout(() => done(undefined), ms);
  return { promise, cancel: () => clearTimeout(timer) };
};

/** Runs `chosen` to its end and tells how it went; a problem of the run itself is an error line, never a throw. */
export async function runPlan(
  chosen: Plan,
  root: string,
  command: () => Promise<readonly string[]>,
  config: Settings,
  controller: AbortController,
  tally: Tally,
  dir: string,
  trigger: Run["trigger"],
  startedAt: number,
): Promise<Run> {
  const base = {
    framework: chosen.framework,
    scope: chosen.scope,
    command: chosen.command,
    trigger,
    startedAt,
  };
  try {
    const done = await execute(chosen, root, command, config, controller.signal, tally, dir);
    const errors = [...done.parsed.errors];
    const tail = clip(done.stderr.trim().split("\n").slice(-6).join("\n"), 600);
    if (done.timedOut)
      errors.push(`Timed out after ${config.timeoutSeconds} s; the run was killed.`);
    else if (done.cancelled) errors.push("Stopped before it finished.");
    else if (done.exitCode === null) errors.push(`The runner could not start: ${tail}`);
    else if (done.exitCode !== 0 && done.parsed.tests.length === 0 && errors.length === 0)
      errors.push(
        `The runner exited with code ${done.exitCode} and reported no tests.${tail === "" ? "" : `\n${tail}`}`,
      );
    return {
      ...base,
      durationMs: Date.now() - startedAt,
      exitCode: done.exitCode,
      timedOut: done.timedOut,
      cancelled: done.cancelled,
      truncated: done.truncated,
      tests: done.parsed.tests,
      errors,
    };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    return {
      ...base,
      durationMs: Date.now() - startedAt,
      exitCode: null,
      timedOut: false,
      cancelled: false,
      truncated: false,
      tests: [],
      errors: [clip(String(error), 600)],
    };
  }
}
