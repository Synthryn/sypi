import { spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";

export interface BenchResult {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly durationMs: number;
  /** The end of stdout and stderr together, terminal escapes removed. */
  readonly output: string;
  /** Every `METRIC name=value` line; a repeated name keeps its last value. */
  readonly metrics: ReadonlyMap<string, number>;
  /** Every `ASI key=value` line, in order. */
  readonly asi: readonly string[];
}

const METRIC = /^METRIC\s+([\w./-]{1,64})=(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*$/u;
const ASI = /^ASI\s+([\w./-]{1,64})=(.*)$/u;
const GRACE_MS = 2000;

export interface BenchOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
  readonly outputBytes: number;
  readonly signal?: AbortSignal | undefined;
  readonly clock?: () => number;
}

const running = new Set<(signal: NodeJS.Signals) => void>();

/** Kills every benchmark still running; the plugin is going away. */
export const stopAll = () => {
  for (const kill of running) kill("SIGKILL");
};

/** Runs the benchmark command through the shell, in its own process group, and reads its METRIC lines. */
export function runBench(command: string, options: BenchOptions): Promise<BenchResult> {
  const clock = options.clock ?? Date.now;
  const started = clock();
  const metrics = new Map<string, number>();
  const asi: string[] = [];
  let tail = Buffer.alloc(0);
  let carry = "";
  const read = (line: string) => {
    const plain = stripVTControlCharacters(line).trim();
    const metric = METRIC.exec(plain);
    if (metric?.[1] && metric[2]) metrics.set(metric[1], Number(metric[2]));
    const note = ASI.exec(plain);
    if (note?.[1] && asi.length < 32)
      asi.push(`${note[1]}=${(note[2] ?? "").trim().slice(0, 200)}`);
  };
  const { promise, resolve } = Promise.withResolvers<BenchResult>();
  const child = spawn("/bin/sh", ["-c", command], {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  const kill = (signal: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      // A negative pid is the whole process group, so the benchmark's own children stop with it.
      process.kill(-child.pid, signal);
    } catch {
      child.kill(signal);
    }
  };
  running.add(kill);
  const stop = () => {
    kill("SIGTERM");
    setTimeout(() => kill("SIGKILL"), GRACE_MS).unref();
  };
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, options.timeoutMs);
  options.signal?.addEventListener("abort", stop, { once: true });
  const take = (chunk: Buffer) => {
    tail = Buffer.concat([tail, chunk]).subarray(-options.outputBytes);
    const lines = (carry + chunk.toString("utf8")).split("\n");
    carry = lines.pop() ?? "";
    for (const line of lines) read(line);
  };
  child.stdout.on("data", take);
  child.stderr.on("data", take);
  let done = false;
  const finish = (exitCode: number | null, extra = "") => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    running.delete(kill);
    options.signal?.removeEventListener("abort", stop);
    read(carry);
    resolve({
      exitCode,
      timedOut,
      durationMs: Math.max(0, clock() - started),
      output: `${stripVTControlCharacters(tail.toString("utf8")).replace(/^\uFFFD+/u, "")}${extra}`,
      metrics,
      asi,
    });
  };
  child.once("error", (error) => finish(null, error.message));
  child.once("close", (code) => finish(code));
  return promise;
}
