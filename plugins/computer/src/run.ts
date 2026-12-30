import { spawn } from "node:child_process";

export interface Outcome {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly aborted: boolean;
}
interface RunOptions {
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
  /** Written to the program's standard input. */
  readonly input?: string | undefined;
}
/** Runs one program by absolute path. The seam tests replace, so no test ever sends real input. */
export type Run = (argv: readonly string[], options: RunOptions) => Promise<Outcome>;

/** Why a program may have failed: set where SyPi runs this package in the command sandbox. */
export const sandboxNote = (): string => {
  const note = process.env["SYPI_PLUGIN_SANDBOX_NOTE"];
  return note === undefined ? "" : ` ${note}`;
};

const LIMIT = 4 * 1024 * 1024;

export const run: Run = (argv, { timeoutMs, signal, input }) =>
  new Promise((resolve) => {
    const [program = "", ...args] = argv;
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let done = false;
    const child = spawn(program, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        HOME: process.env["HOME"] ?? "",
        LANG: "en_US.UTF-8",
        PATH: "/usr/bin:/bin:/usr/sbin",
      },
    });
    const finish = (code: number | null, extra = "") => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      // oxlint-disable-next-line promise/no-multiple-resolved -- the done flag lets error and close race safely
      resolve({
        code,
        stdout,
        stderr: stderr + extra,
        timedOut,
        aborted: signal?.aborted === true,
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    const onAbort = () => child.kill("SIGKILL");
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < LIMIT) stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < 65536) stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => finish(null, String(error)));
    child.on("close", (code) => finish(code));
    child.stdin.on("error", () => undefined);
    child.stdin.end(input ?? "");
  });
