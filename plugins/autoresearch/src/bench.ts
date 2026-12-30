import { spawn } from "node:child_process";
import { delimiter } from "node:path";

interface Run {
  /** Stdout of a run that exited 0 (the last 64 KiB). */
  readonly output: string;
  /** Why there is no usable output: could not run, non-zero exit, timeout or interrupt. Empty when it ran. */
  readonly failure: string;
}
export type Bench = (
  argv: readonly string[],
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
) => Promise<Run>;

const KEEP = 65536;
const PATH = ["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"];

/** Words split on spaces; quotes group a word, nothing else is interpreted (no shell, no expansion). */
export function argvOf(text: string): string[] {
  const words: string[] = [];
  for (const match of text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/gu))
    words.push(match[1] ?? match[2] ?? match[3] ?? "");
  return words;
}

/** The only environment a user-set command gets: a search path and HOME. */
export const childEnv = () => ({
  PATH: [...(process.env["PATH"] ?? "").split(delimiter).filter(Boolean), ...PATH].join(delimiter),
  HOME: process.env["HOME"] ?? "",
});

/** Runs `argv` directly, without a shell; killed on timeout or abort. Only stdout is kept: stderr may hold numbers too. */
export const runBench: Bench = (argv, cwd, timeoutMs, signal) => {
  if (signal.aborted) return Promise.resolve({ output: "", failure: "interrupted" });
  const { promise, resolve } = Promise.withResolvers<Run>();
  const [program = "", ...rest] = argv;
  let output = "";
  const done = (failure: string) => {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    resolve({ output, failure });
  };
  const child = spawn(program, rest, {
    cwd,
    env: childEnv(),
    stdio: ["ignore", "pipe", "ignore"],
    detached: true, // its own process group, so the whole tree can be killed
    shell: false,
  });
  const killTree = () => {
    // No pid means the spawn failed; `-0` would be kill(0), our own process group.
    if (child.pid === undefined) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  };
  const timer = setTimeout(() => {
    killTree();
    done(`timed out after ${Math.round(timeoutMs / 1000)}s`);
  }, timeoutMs);
  const abort = () => {
    killTree();
    done("interrupted");
  };
  signal.addEventListener("abort", abort, { once: true });
  child.stdout.on("data", (bytes: Buffer) => {
    output = (output + bytes.toString("utf8")).slice(-KEEP);
  });
  child.on("error", (error) =>
    done(signal.aborted ? "interrupted" : `could not run: ${error.message}`.slice(0, 200)),
  );
  child.on("close", (code) => done(code === 0 ? "" : `exit ${code ?? "signal"}`));
  return promise;
};
