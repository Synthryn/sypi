import { spawn } from "node:child_process";

export interface Verdict {
  /** True only when the program ran and exited 0. */
  readonly passed: boolean;
  readonly reason: string;
}
export type Check = (
  argv: readonly string[],
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
) => Promise<Verdict>;

/** Words split on spaces; quotes group a word, nothing else is interpreted (no shell, no expansion). */
export function argvOf(text: string): string[] {
  const words: string[] = [];
  for (const match of text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/gu))
    words.push(match[1] ?? match[2] ?? match[3] ?? "");
  return words;
}

const PATH = ["/usr/bin", "/bin", "/usr/local/bin", "/opt/homebrew/bin"];

/** The only environment a user-set command gets: a search path and HOME. */
export const childEnv = () => ({
  PATH: [...(process.env["PATH"] ?? "").split(":").filter(Boolean), ...PATH].join(":"),
  HOME: process.env["HOME"] ?? "",
});

/** Runs `argv` directly, without a shell; the program is killed on timeout or abort. */
export const runCheck: Check = (argv, cwd, timeoutMs, signal) => {
  const { promise, resolve } = Promise.withResolvers<Verdict>();
  const [program = "", ...rest] = argv;
  const env = childEnv();
  // The first verdict wins; resolving an already settled promise changes nothing.
  const done = (verdict: Verdict) => {
    clearTimeout(timer);
    resolve(verdict);
  };
  const child = spawn(program, rest, { cwd, env, stdio: "ignore", signal, shell: false });
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
    done({ passed: false, reason: `timed out after ${Math.round(timeoutMs / 1000)}s` });
  }, timeoutMs);
  child.on("error", (error) =>
    done({
      passed: false,
      reason: signal.aborted ? "interrupted" : `could not run: ${error.message}`.slice(0, 200),
    }),
  );
  child.on("close", (code) =>
    done({ passed: code === 0, reason: code === 0 ? "exit 0" : `exit ${code ?? "signal"}` }),
  );
  return promise;
};
