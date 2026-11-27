import { spawn } from "node:child_process";
import { homedir } from "node:os";
import type { Host } from "./hosts.ts";
import type { Settings } from "./state.ts";

export const STDERR_BYTES = 4000;

/** ssh could not be started at all (missing binary, permissions): nothing ran anywhere. */
export class SpawnFailure extends Error {}
// The plugin does not inherit the shell environment, so ssh gets a fixed, minimal one.
const SYSTEM_PATH = "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin";

export const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
/** A plain word stays readable; anything else is single-quoted. */
export const word = (value: string) =>
  /^[A-Za-z0-9_./:=@%+,-]+$/u.test(value) ? value : quote(value);

export interface Remote {
  /** Command text the remote login shell receives. */
  text: string;
  /** What to show people instead of the wrapper (`sh -c ...`). */
  display: string;
}

/** Wraps a POSIX script so any login shell (fish, csh) runs it the same way. */
export const script = (body: string, display: string): Remote => ({
  text: `sh -c ${quote(body)}`,
  display,
});

export function execRemote(input: { command?: string; argv?: string[]; cwd?: string }): Remote {
  if ((input.command === undefined) === (input.argv === undefined))
    throw new Error("Give exactly one of command or argv");
  const body = input.command ?? (input.argv ?? []).map(word).join(" ");
  if (body.trim() === "") throw new Error("Empty command");
  const display = input.cwd ? `cd ${word(input.cwd)} && ${body}` : body;
  return {
    text: input.cwd ? `cd -- ${quote(input.cwd)} && ${body}` : body,
    display,
  };
}

export function readRemote(input: {
  path: string;
  startLine?: number;
  lineCount?: number;
  maxBytes: number;
}): Remote {
  const path = quote(input.path);
  const ranged = input.startLine !== undefined || input.lineCount !== undefined;
  const pipeline = ranged
    ? `tail -n +${input.startLine ?? 1} -- ${path}${input.lineCount === undefined ? "" : ` | head -n ${input.lineCount}`} | head -c ${input.maxBytes + 1}`
    : `head -c ${input.maxBytes + 1} -- ${path}`;
  return script(
    `[ -f ${path} ] && [ -r ${path} ] || { echo "cannot read regular file: "${path} >&2; exit 66; }; ${pipeline}`,
    `read ${word(input.path)}`,
  );
}

export function lsRemote(path: string): Remote {
  return script(`cd -- ${quote(path)} && LC_ALL=C ls -1Ap`, `ls ${word(path)}`);
}

export interface RunResult {
  exitCode: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  /** Output beyond the caps was dropped. */
  truncated: boolean;
  stderrTruncated: boolean;
  timedOut: boolean;
  durationMs: number;
}

export function sshArgs(host: Host, settings: Settings, remote: string): string[] {
  return [
    "-T",
    "-o",
    "BatchMode=yes",
    "-o",
    `ConnectTimeout=${settings.connectTimeout}`,
    "-o",
    "ClearAllForwardings=yes",
    ...(host.port === null ? [] : ["-p", String(host.port)]),
    "--",
    host.destination,
    remote,
  ];
}

function limited(chunks: Buffer[], cap: number): { text: string; truncated: boolean } {
  const all = Buffer.concat(chunks);
  const truncated = all.length > cap;
  const text = all.subarray(0, cap).toString("utf8");
  return { text: truncated ? text.replace(/\uFFFD$/u, "") : text, truncated };
}

/**
 * Runs `ssh` once. Output is capped while reading, the child is killed on timeout or abort, and the
 * promise settles when ssh exits even if a lingering control-master keeps the pipes open.
 */
export function runSsh(
  host: Host,
  settings: Settings,
  remote: string,
  options: { timeoutMs: number; outputBytes: number; signal?: AbortSignal },
): Promise<RunResult> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const env: Record<string, string> = { PATH: SYSTEM_PATH, HOME: homedir() };
    if (settings.agentSocket !== "") env["SSH_AUTH_SOCK"] = settings.agentSocket;
    const child = spawn(settings.sshPath, sshArgs(host, settings, remote), {
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    // Keep one byte past the cap so truncation is detectable without buffering unbounded output.
    child.stdout.on("data", (chunk: Buffer) => {
      if (outBytes <= options.outputBytes) out.push(chunk);
      outBytes += chunk.length;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (errBytes <= STDERR_BYTES) err.push(chunk);
      errBytes += chunk.length;
    });
    let timedOut = false;
    let settled = false;
    const kill = () => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 2000).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, options.timeoutMs);
    options.signal?.addEventListener("abort", kill, { once: true });
    if (options.signal?.aborted) kill();
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", kill);
      const stdout = limited(out, options.outputBytes);
      const stderr = limited(err, STDERR_BYTES);
      resolve({
        exitCode: code,
        signal,
        stdout: stdout.text,
        stderr: stderr.text,
        truncated: stdout.truncated,
        stderrTruncated: stderr.truncated,
        timedOut,
        durationMs: Date.now() - started,
      });
      child.stdout.destroy();
      child.stderr.destroy();
    };
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const message = `Cannot run ${settings.sshPath}: ${error.message}`;
      reject(child.pid === undefined ? new SpawnFailure(message) : new Error(message));
    });
    // `close` waits for the pipes; after `exit` give trailing output a moment, then settle.
    child.on("close", finish);
    child.on("exit", (code, signal) => setTimeout(() => finish(code, signal), 150).unref());
  });
}
