import { spawn } from "node:child_process";
import { childEnv } from "./check.ts";

export interface Measured {
  /** Combined output (the last 64 KiB) when the program ran and exited 0. */
  readonly output: string;
  /** Why there is no output: not run, non-zero exit, timeout or interrupt. Empty when it ran. */
  readonly failure: string;
}
export type Metric = (
  argv: readonly string[],
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
) => Promise<Measured>;

const KEEP = 65536;

/** Runs `argv` directly, without a shell, and collects what it prints; killed on timeout or abort. */
export const runMetric: Metric = (argv, cwd, timeoutMs, signal) => {
  const { promise, resolve } = Promise.withResolvers<Measured>();
  const [program = "", ...rest] = argv;
  let output = "";
  const done = (failure: string) => {
    clearTimeout(timer);
    resolve({ output, failure });
  };
  const child = spawn(program, rest, {
    cwd,
    env: childEnv(),
    stdio: ["ignore", "pipe", "pipe"],
    signal,
    shell: false,
  });
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
    done(`timed out after ${Math.round(timeoutMs / 1000)}s`);
  }, timeoutMs);
  const take = (bytes: Buffer) => void (output = (output + bytes.toString("utf8")).slice(-KEEP));
  child.stdout.on("data", take);
  child.stderr.on("data", take);
  child.on("error", (error) =>
    done(signal.aborted ? "interrupted" : `could not run: ${error.message}`.slice(0, 200)),
  );
  child.on("close", (code) => done(code === 0 ? "" : `exit ${code ?? "signal"}`));
  return promise;
};

const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/gu;
const LINE = /^\s*METRIC[\s:=]+([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*$/gmu;

/** The last `METRIC <n>` line, else the last number on the last non-empty line; undefined when there is none. */
export function numberOf(output: string): number | undefined {
  const tagged = [...output.matchAll(LINE)].at(-1)?.[1];
  const text =
    tagged ??
    [...(output.split("\n").findLast((line) => line.trim() !== "") ?? "").matchAll(NUMBER)].at(
      -1,
    )?.[0];
  const value = text === undefined ? NaN : Number(text);
  return Number.isFinite(value) ? value : undefined;
}
