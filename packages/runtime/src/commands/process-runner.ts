import { spawn, execFile, type ChildProcess } from "node:child_process";
import { constants as bufferConstants } from "node:buffer";
import { accessSync, constants as fsConstants, realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { constants as osConstants } from "node:os";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import {
  batchArguments,
  gitBashArguments,
  isBatchFile,
  runsWindows,
  startsWsl,
} from "./command-platform.ts";
import { registerSession } from "./session-registry.ts";
import { heldStdin, processJobs, type ProcessJob, type ProcessJobs } from "./windows-job.ts";
import { SESSION_ANCHOR } from "./session-anchor.ts";

const MAX_TIMER_DELAY_MS = 2_147_483_647;
const DEFAULT_TERM_GRACE_MS = 150;
const DEFAULT_CLEANUP_BUDGET_MS = 1_000;
const GROUP_POLL_MS = 20;
const CLOSE_GRACE_MS = 250;
const ERROR_TEXT_LIMIT = 512;
const MAX_BOOTSTRAP_ENV_ENTRIES = 1_024;
const MAX_BOOTSTRAP_BYTES = 65_536;
const listProcesses = promisify(execFile);
const NOT_STARTED = "The command was not started, because it could not be tied to a Windows job:";

export interface OwnedCommandInput {
  readonly executable: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
  // Whole invocation ceiling; cleanupBudgetMs is reserved within this deadline.
  readonly deadlineMs: number;
  /** Stop a command that writes nothing to stdout or stderr for this long; absent means no limit. */
  readonly idleMs?: number;
  readonly maxStdoutBytes: number;
  readonly maxStderrBytes: number;
  // Trusted runtime tuning only; defaults to at most 150ms.
  readonly terminationGraceMs?: number;
  // Trusted runtime tuning only; defaults to min(1000ms, floor(deadlineMs / 4)).
  readonly cleanupBudgetMs?: number;
  /** Lets a `.cmd` or `.bat` start through `cmd.exe` on Windows: for MCP servers, never commands. */
  readonly batchFiles?: boolean;
  /** Directory that lists this process group so a later runtime can reap it if this one dies. */
  readonly registry?: string;
  // Synchronous observers receive every byte; retained output remains separately capped.
  readonly onStdout?: (chunk: Buffer) => void;
  readonly onStderr?: (chunk: Buffer) => void;
  /** Opens a stdin pipe (otherwise none) and hands over its writer and closer; writes after the process ends are dropped. */
  readonly onStdin?: (write: (text: string) => void, end: () => void) => void;
}

interface OwnedCommandOutput {
  readonly stdout: Buffer;
  readonly stderr: Buffer;
  readonly stdoutTruncated: boolean;
  readonly stderrTruncated: boolean;
}

export type OwnedCommandCleanup =
  | {
      readonly status: "not_started";
      readonly scope: "none";
      readonly groupEmpty: null;
      readonly stdioClosed: true;
      readonly detachedDescendants: "not_certified";
      readonly signalSent: null;
    }
  | {
      readonly status: "complete";
      readonly scope: "posix-process-group-only";
      readonly groupEmpty: true;
      readonly stdioClosed: true;
      readonly detachedDescendants: "not_certified";
      readonly signalSent: "SIGTERM" | "SIGKILL" | null;
    }
  | {
      readonly status: "incomplete";
      readonly scope: "posix-process-group-only";
      readonly groupEmpty: boolean;
      readonly stdioClosed: boolean;
      readonly detachedDescendants: "not_certified";
      readonly signalSent: "SIGTERM" | "SIGKILL" | null;
    }
  | {
      readonly status: "unknown";
      readonly scope: "posix-process-group-only";
      readonly groupEmpty: null;
      readonly stdioClosed: boolean;
      readonly detachedDescendants: "not_certified";
      readonly signalSent: "SIGTERM" | "SIGKILL" | null;
    };

export interface OwnedCommandResult extends OwnedCommandOutput {
  readonly status:
    | "exited"
    | "cancelled"
    | "timed_out"
    | "rejected"
    | "unsupported"
    | "spawn_error"
    | "observer_error"
    | "incomplete";
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly cleanup: OwnedCommandCleanup;
  readonly reason?: string;
  readonly error?: string;
  readonly platform?: string;
  readonly cause?: StopCause;
}

type GroupState = "empty" | "present" | "unknown";
type GroupSignal = "sent" | "not_sent" | "unknown";
type StopCause = "exited" | "cancelled" | "timed_out" | "observer_error";
type ExitRecord = { readonly code: number | null; readonly signal: NodeJS.Signals | null };
/** The exit report the plugin launcher sends over IPC; a frame of any other shape is not one. */
function isExitRecord(message: object): message is ExitRecord {
  if (!("code" in message) || !("signal" in message)) return false;
  const { code, signal } = message;
  return (
    (code === null || typeof code === "number") &&
    (signal === null || (typeof signal === "string" && Object.hasOwn(osConstants.signals, signal)))
  );
}
type ValidatedInput = {
  readonly env: Record<string, string>;
  readonly cleanupBudgetMs: number;
  readonly terminationGraceMs: number;
};

function emptyOutput(): OwnedCommandOutput {
  return {
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
    stdoutTruncated: false,
    stderrTruncated: false,
  };
}

function notStartedCleanup(): OwnedCommandCleanup {
  return {
    status: "not_started",
    scope: "none",
    groupEmpty: null,
    stdioClosed: true,
    detachedDescendants: "not_certified",
    signalSent: null,
  };
}

/** The result of a command something refused before it could start; `message` is its error output. */
export function refusedResult(message: string): OwnedCommandResult {
  return {
    ...emptyOutput(),
    stderr: Buffer.from(message),
    status: "rejected",
    exitCode: null,
    signal: null,
    cleanup: notStartedCleanup(),
  };
}

function notStartedResult(
  status: "rejected" | "unsupported" | "spawn_error" | "cancelled" | "timed_out",
  details: { readonly reason?: string; readonly error?: string; readonly platform?: string } = {},
): OwnedCommandResult {
  return {
    ...emptyOutput(),
    status,
    ...details,
    exitCode: null,
    signal: null,
    cleanup: notStartedCleanup(),
  };
}

function isCanonicalAbsolutePath(path: string): boolean {
  return isAbsolute(path) && !path.includes("\0") && resolve(path) === path;
}

function copyEnvironment(
  value: unknown,
): { readonly value: Record<string, string> } | { readonly error: string } {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return { error: "env must be an object" };
  try {
    const copy = Object.create(null) as Record<string, string>;
    const descriptors = Object.getOwnPropertyDescriptors(value);
    if (Object.getOwnPropertySymbols(value).length > 0)
      return { error: "env keys must be strings" };
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (
        !("value" in descriptor) ||
        key.length === 0 ||
        key.includes("=") ||
        key.includes("\0") ||
        typeof descriptor.value !== "string" ||
        descriptor.value.includes("\0")
      ) {
        return { error: "env must contain only valid string entries" };
      }
      copy[key] = descriptor.value;
    }
    return { value: copy };
  } catch {
    return { error: "env could not be inspected" };
  }
}

function validate(input: OwnedCommandInput): ValidatedInput | { readonly error: string } {
  if (input === null || typeof input !== "object") return { error: "input must be an object" };
  if (typeof input.executable !== "string" || !isCanonicalAbsolutePath(input.executable))
    return { error: "executable must be a canonical absolute path" };
  if (typeof input.cwd !== "string" || !isCanonicalAbsolutePath(input.cwd))
    return { error: "cwd must be a canonical absolute path" };
  if (!Array.isArray(input.argv)) return { error: "argv must be an array of strings without NUL" };
  for (const argument of input.argv) {
    if (typeof argument !== "string" || argument.includes("\0"))
      return { error: "argv must be an array of strings without NUL" };
  }
  const copiedEnvironment = copyEnvironment(input.env);
  if ("error" in copiedEnvironment) return { error: copiedEnvironment.error };
  if (
    !Number.isSafeInteger(input.deadlineMs) ||
    input.deadlineMs < 1 ||
    input.deadlineMs > MAX_TIMER_DELAY_MS
  ) {
    return { error: `deadlineMs must be an integer from 1 to ${MAX_TIMER_DELAY_MS}` };
  }
  if (
    !Number.isSafeInteger(input.maxStdoutBytes) ||
    input.maxStdoutBytes < 0 ||
    !Number.isSafeInteger(input.maxStderrBytes) ||
    input.maxStderrBytes < 0 ||
    input.maxStdoutBytes > bufferConstants.MAX_LENGTH ||
    input.maxStderrBytes > bufferConstants.MAX_LENGTH ||
    input.maxStdoutBytes + input.maxStderrBytes > bufferConstants.MAX_LENGTH
  ) {
    return { error: "stdout and stderr caps must be nonnegative representable byte counts" };
  }
  if (
    input.idleMs !== undefined &&
    (!Number.isSafeInteger(input.idleMs) || input.idleMs < 1 || input.idleMs > MAX_TIMER_DELAY_MS)
  )
    return { error: `idleMs must be an integer from 1 to ${MAX_TIMER_DELAY_MS}` };
  const cleanupBudgetMs =
    input.cleanupBudgetMs ?? Math.min(DEFAULT_CLEANUP_BUDGET_MS, Math.floor(input.deadlineMs / 4));
  const terminationGraceMs =
    input.terminationGraceMs ?? Math.min(DEFAULT_TERM_GRACE_MS, cleanupBudgetMs);
  if (
    !Number.isSafeInteger(cleanupBudgetMs) ||
    cleanupBudgetMs < 0 ||
    cleanupBudgetMs > MAX_TIMER_DELAY_MS ||
    cleanupBudgetMs > input.deadlineMs ||
    !Number.isSafeInteger(terminationGraceMs) ||
    terminationGraceMs < 0 ||
    terminationGraceMs > MAX_TIMER_DELAY_MS ||
    terminationGraceMs > cleanupBudgetMs
  ) {
    return {
      error: "cleanup budget and termination grace must be finite, representable, and ordered",
    };
  }
  if (
    input.signal !== undefined &&
    (typeof input.signal?.addEventListener !== "function" ||
      typeof input.signal.removeEventListener !== "function" ||
      typeof input.signal.aborted !== "boolean")
  ) {
    return { error: "signal must be an AbortSignal" };
  }
  if (input.onStdout !== undefined && typeof input.onStdout !== "function")
    return { error: "onStdout must be a function" };
  if (input.onStderr !== undefined && typeof input.onStderr !== "function")
    return { error: "onStderr must be a function" };

  if (input.onStdin !== undefined && typeof input.onStdin !== "function")
    return { error: "onStdin must be a function" };

  try {
    if (realpathSync(input.executable) !== input.executable)
      return { error: "executable must be resolved" };
    if (!statSync(input.executable).isFile()) return { error: "executable must be a file" };
    accessSync(input.executable, fsConstants.X_OK);
    if (realpathSync(input.cwd) !== input.cwd || !statSync(input.cwd).isDirectory())
      return { error: "cwd must be an existing resolved directory" };
  } catch {
    return { error: "executable or cwd is unavailable" };
  }
  return { env: copiedEnvironment.value, cleanupBudgetMs, terminationGraceMs };
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, ERROR_TEXT_LIMIT);
}

async function groupState(pid: number): Promise<GroupState> {
  try {
    // A census cannot signal a recycled PGID. After the anchor dies, even signal
    // zero is forbidden; a reused group conservatively prevents certification.
    const { stdout: rows } = await listProcesses("/bin/ps", ["-axo", "pgid=,stat="], {
      encoding: "utf8",
      timeout: 500,
      maxBuffer: 4 * 1024 * 1024,
    });
    // A live system always lists at least ps itself; under host load ps can exit 0 with no rows,
    // which says nothing about the group and must not certify it empty.
    if (rows.trim() === "") return "unknown";
    // A zombie runs no code. Where nothing reaps it (a container without an init) it stays listed.
    return rows.split("\n").some((row) => {
      const [group, state] = row.trim().split(/\s+/);
      return Number(group) === pid && !state?.startsWith("Z");
    })
      ? "present"
      : "empty";
  } catch {
    return "unknown";
  }
}

function leaderIsLive(child: ChildProcess): boolean {
  return child.pid !== undefined && child.exitCode === null && child.signalCode === null;
}

function signalOwnedGroup(child: ChildProcess, signal: NodeJS.Signals): GroupSignal {
  const pid = child.pid;
  if (pid === undefined || !leaderIsLive(child)) return "not_sent";
  try {
    process.kill(-pid, signal);
    return "sent";
  } catch (error) {
    return error !== null && typeof error === "object" && "code" in error && error.code === "ESRCH"
      ? "not_sent"
      : "unknown";
  }
}

async function waitForClose(
  closed: Promise<ExitRecord>,
  waitMs: number,
): Promise<ExitRecord | undefined> {
  const wait = async (ms: number) => {
    const timeout = new AbortController();
    return Promise.race([
      closed,
      delay(Math.max(0, ms), undefined, { signal: timeout.signal })
        .then(() => undefined)
        .catch(() => undefined),
    ]).finally(() => timeout.abort());
  };
  // A loop blocked past the deadline runs the expired timer before the child's close, which then
  // needs a few more turns; this grace only elapses once the loop is running again.
  return (await wait(waitMs)) ?? wait(CLOSE_GRACE_MS);
}

/** One stream's capture: the first half of the cap and a rolling last half, so a flood keeps its start and its end. */
class StreamCapture {
  readonly #head: Buffer[] = [];
  readonly #tail: Buffer[] = [];
  #headBytes = 0;
  #tailBytes = 0;
  #dropped = 0;
  readonly #headCap: number;
  readonly #tailCap: number;

  constructor(cap: number) {
    this.#headCap = Math.ceil(cap / 2);
    this.#tailCap = cap - this.#headCap;
  }

  get truncated(): boolean {
    return this.#dropped > 0;
  }

  push(chunk: Buffer): void {
    const head = chunk.subarray(0, Math.max(0, this.#headCap - this.#headBytes));
    if (head.length > 0) {
      this.#head.push(Buffer.from(head));
      this.#headBytes += head.length;
    }
    const rest = chunk.subarray(head.length);
    if (rest.length === 0) return;
    this.#tail.push(Buffer.from(rest));
    this.#tailBytes += rest.length;
    while (this.#tailBytes > this.#tailCap) {
      const first = this.#tail[0] as Buffer;
      const drop = Math.min(first.length, this.#tailBytes - this.#tailCap);
      this.#dropped += drop;
      this.#tailBytes -= drop;
      if (drop === first.length) this.#tail.shift();
      else this.#tail[0] = first.subarray(drop);
    }
  }

  bytes(): Buffer {
    const marker =
      this.#dropped > 0 && this.#tailCap > 0
        ? [Buffer.from(`\n[output truncated: ${this.#dropped} bytes omitted]\n`)]
        : [];
    return Buffer.concat([...this.#head, ...marker, ...this.#tail]);
  }
}

// A census that timed out or listed nothing under host load is transient; a definite answer
// ("present"/"empty") is never retried here.
async function retryUnknownGroup(pid: number, until: number): Promise<GroupState> {
  let state = await groupState(pid);
  while (state === "unknown" && performance.now() < until) {
    await delay(GROUP_POLL_MS);
    state = await groupState(pid);
  }
  return state;
}

async function waitForEmpty(state: () => Promise<GroupState>, until: number): Promise<GroupState> {
  let current = await state();
  // Neither a POSIX group nor a job has a close event; poll only within the reserved cleanup window.
  while (current !== "empty" && performance.now() < until) {
    await new Promise<void>((resolveWait) => {
      setTimeout(resolveWait, Math.min(GROUP_POLL_MS, Math.max(1, until - performance.now())));
    });
    current = await state();
  }
  return current;
}

function cleanupResult(
  group: GroupState,
  stdioClosed: boolean,
  signalSent: "SIGTERM" | "SIGKILL" | null,
): OwnedCommandCleanup {
  if (group === "unknown") {
    return {
      status: "unknown",
      scope: "posix-process-group-only",
      groupEmpty: null,
      stdioClosed,
      detachedDescendants: "not_certified",
      signalSent,
    };
  }
  if (group === "empty" && stdioClosed) {
    return {
      status: "complete",
      scope: "posix-process-group-only",
      groupEmpty: true,
      stdioClosed: true,
      detachedDescendants: "not_certified",
      signalSent,
    };
  }
  return {
    status: "incomplete",
    scope: "posix-process-group-only",
    groupEmpty: group === "empty",
    stdioClosed,
    detachedDescendants: "not_certified",
    signalSent,
  };
}

function result(
  status: OwnedCommandResult["status"],
  output: OwnedCommandOutput,
  exit: ExitRecord,
  cleanup: OwnedCommandCleanup,
  details: {
    readonly reason?: string;
    readonly error?: string;
    readonly cause?: StopCause;
  } = {},
): OwnedCommandResult {
  return { ...output, status, exitCode: exit.code, signal: exit.signal, cleanup, ...details };
}

/** Runs a direct process; reported cleanup covers its owned process group, or its job on Windows. */
export async function runOwnedCommand(input: OwnedCommandInput): Promise<OwnedCommandResult> {
  return runOwnedProcess(input);
}

interface SessionControl {
  attach(child: ChildProcess, stop: () => void): void;
  /** Stopped before there was a child to stop. */
  stopped(): boolean;
  exited(exit: ExitRecord): void;
}

async function runOwnedProcess(
  input: OwnedCommandInput,
  session?: SessionControl,
): Promise<OwnedCommandResult> {
  let unregister: (() => void) | undefined;
  try {
    return await runTree(input, session, (pid) => {
      // A session registers itself once its transport is attached.
      if (!session && input.registry !== undefined)
        unregister = registerSession(input.registry, pid, true);
    });
  } finally {
    unregister?.();
  }
}

async function runTree(
  input: OwnedCommandInput,
  session: SessionControl | undefined,
  spawned: (pid: number) => void,
): Promise<OwnedCommandResult> {
  if (!runsWindows()) return runProcess(input, session, spawned);
  if (startsWsl(input.executable))
    return refusedResult("WSL does not run here: its processes could not be ended. Use Git bash.");
  // The process starts only once the job helper is up, but its stdin is handed over at once.
  const held = typeof input.onStdin === "function" ? heldStdin(input, input.onStdin) : input;
  const jobs = processJobs();
  try {
    await jobs.ready();
  } catch (error) {
    return refusedResult(`${NOT_STARTED} ${errorMessage(error)}`);
  }
  const owned: { job?: ProcessJob } = {};
  try {
    return await runProcess(held, session, spawned, { jobs, owned });
  } finally {
    owned.job?.close();
  }
}

/** The Windows job that stands for a command's process group. */
interface JobTree {
  readonly jobs: ProcessJobs;
  readonly owned: { job?: ProcessJob };
}

async function jobState(job: ProcessJob): Promise<GroupState> {
  try {
    return (await job.count()) === 0 ? "empty" : "present";
  } catch {
    return "unknown";
  }
}

async function runProcess(
  input: OwnedCommandInput,
  session: SessionControl | undefined,
  spawned: (pid: number) => void,
  tree?: JobTree,
): Promise<OwnedCommandResult> {
  const startedAt = performance.now();
  const validation = validate(input);
  if ("error" in validation) return notStartedResult("rejected", { reason: validation.error });
  // Windows puts the anchor in the job before it starts anything, so a one-shot command has one too.
  const anchored = session !== undefined || tree !== undefined;
  let bootstrap:
    | {
        readonly type: "sypi.anchor.bootstrap";
        readonly env: Record<string, string>;
        /** The arguments are already quoted for the program that reads them. */
        readonly quoted: boolean;
      }
    | undefined;
  if (session) {
    const entries = Object.entries(validation.env);
    if (entries.length > MAX_BOOTSTRAP_ENV_ENTRIES)
      return notStartedResult("rejected", { reason: "bootstrap env exceeds 1024 entries" });
    let bytes = 0;
    for (const [key, value] of entries) {
      bytes += Buffer.byteLength(key) + Buffer.byteLength(value);
      if (bytes > MAX_BOOTSTRAP_BYTES)
        return notStartedResult("rejected", { reason: "bootstrap exceeds 65536 bytes" });
    }
  }
  const quoted =
    input.batchFiles === true && runsWindows() && isBatchFile(input.executable)
      ? batchArguments(input.executable, input.argv)
      : gitBashArguments(input.executable, input.argv);
  if (quoted && "why" in quoted) return refusedResult(quoted.why);
  if (anchored)
    bootstrap = {
      type: "sypi.anchor.bootstrap",
      env: quoted?.env ? { ...validation.env, ...quoted.env } : validation.env,
      quoted: quoted !== undefined,
    };
  if (session && Buffer.byteLength(JSON.stringify(bootstrap)) > MAX_BOOTSTRAP_BYTES)
    return notStartedResult("rejected", { reason: "bootstrap exceeds 65536 bytes" });
  const { signal: abortSignal, maxStdoutBytes, maxStderrBytes, onStdout, onStderr } = input;
  if (abortSignal?.aborted || session?.stopped()) return notStartedResult("cancelled");
  const { env, cleanupBudgetMs, terminationGraceMs } = validation;

  const deadlineAt = startedAt + input.deadlineMs;
  const executionDeadlineAt = deadlineAt - cleanupBudgetMs;
  if (performance.now() >= executionDeadlineAt) return notStartedResult("timed_out");
  let child: ChildProcess;
  try {
    child = spawn(
      anchored ? process.execPath : input.executable,
      anchored
        ? // The anchor only spawns and relays exit: one V8 worker and no SIGUSR1 watchdog are enough.
          [
            "--v8-pool-size=1",
            "--disable-sigusr1",
            "-e",
            SESSION_ANCHOR,
            quoted?.executable ?? input.executable,
            ...(quoted?.argv ?? input.argv),
          ]
        : [...input.argv],
      {
        cwd: input.cwd,
        // The anchor must install its watchdog before plugin-controlled Node startup.
        env: anchored ? {} : env,
        // On Windows `detached` would open a console and leave libuv's own kill-on-close job.
        detached: tree === undefined,
        shell: false,
        stdio: anchored
          ? [session || input.onStdin ? "pipe" : "ignore", "pipe", "pipe", "ipc"]
          : [input.onStdin ? "pipe" : "ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
  } catch (error) {
    return notStartedResult("spawn_error", { error: errorMessage(error) });
  }
  if (child.pid !== undefined) spawned(child.pid);
  const stdin = session ? undefined : child.stdin;
  if (stdin) {
    // A write to a process that already ended is not an error the job has to answer for.
    stdin.on("error", () => {});
    input.onStdin?.(
      (text) => {
        if (stdin.writable) stdin.write(text);
      },
      () => {
        if (stdin.writable) stdin.end();
      },
    );
  }

  const stdoutCapture = new StreamCapture(maxStdoutBytes);
  const stderrCapture = new StreamCapture(maxStderrBytes);
  let exit: ExitRecord = { code: null, signal: null };
  let spawnError: Error | undefined;
  let observerError: string | undefined;
  let stopCause: StopCause | undefined;
  let stopAt: number | undefined;
  let closeAt: number | undefined;
  let signalSent: "SIGTERM" | "SIGKILL" | null = null;
  let stdioClosed = false;
  let resolveStop: ((cause: StopCause) => void) | undefined;
  const stopRequested = new Promise<StopCause>((resolveStopRequested) => {
    resolveStop = resolveStopRequested;
  });
  let pluginExit: ExitRecord | undefined;
  let killed = false;
  const killJob = async (): Promise<boolean> => {
    const job = tree?.owned.job;
    if (job === undefined) return false;
    killed = true;
    try {
      await job.kill();
      return true;
    } catch {
      // The helper is gone, and its jobs with it; the census then reports unknown.
      return false;
    }
  };
  // The anchor holds the output pipes, so the job says when the command has ended.
  const drain = async (job: ProcessJob): Promise<void> => {
    try {
      while ((await job.count(child.pid)) > 0) {
        if (stopCause !== undefined) return;
        await delay(GROUP_POLL_MS);
      }
    } catch {
      requestStop("exited");
      return;
    }
    if (stopCause === undefined) await killJob();
  };
  const reported = (value: ExitRecord): void => {
    pluginExit = value;
    exit = value;
    session?.exited(value);
  };
  if (anchored)
    child.on("message", (message: unknown) => {
      if (!message || typeof message !== "object") return;
      if ("error" in message) {
        spawnError = new Error(String(message.error));
        reported({ code: null, signal: null });
        requestStop("exited");
      } else if (isExitRecord(message)) {
        reported({ code: message.code, signal: message.signal });
        if (!session && tree?.owned.job) void drain(tree.owned.job);
        else requestStop("exited");
      }
    });
  const ended = (code: number | null, signal: NodeJS.Signals | null): ExitRecord =>
    pluginExit ?? (killed ? { code: null, signal: "SIGKILL" } : { code, signal });
  const closed = new Promise<ExitRecord>((resolveClosed) => {
    child.once("exit", (code, signal) => {
      exit = ended(code, signal);
      if (!pluginExit) session?.exited(exit);
      if (session) requestStop("exited");
    });
    child.once("close", (code, signal) => {
      exit = ended(code, signal);
      closeAt = performance.now();
      stdioClosed = true;
      resolveClosed(exit);
    });
  });
  const requestStop = (cause: StopCause): void => {
    if (stopCause !== undefined) return;
    stopAt = performance.now();
    stopCause = stopAt >= executionDeadlineAt ? "timed_out" : cause;
    resolveStop?.(stopCause);
  };
  const observe = (callback: ((chunk: Buffer) => void) | undefined, chunk: Buffer): void => {
    if (!callback || observerError !== undefined) return;
    try {
      callback(Buffer.from(chunk));
    } catch (error) {
      observerError = errorMessage(error);
      requestStop("observer_error");
    }
  };

  const idleMs = input.idleMs;
  let idleStopped = false;
  let idleTimer: NodeJS.Timeout | undefined;
  const armIdle = (): void => {
    if (idleMs === undefined) return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (stopCause !== undefined) return;
      idleStopped = true;
      requestStop("timed_out");
    }, idleMs);
  };
  child.stdout?.on("data", (chunk: Buffer) => {
    armIdle();
    stdoutCapture.push(chunk);
    observe(onStdout, chunk);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    armIdle();
    stderrCapture.push(chunk);
    observe(onStderr, chunk);
  });
  armIdle();
  child.once("error", (error) => {
    spawnError = error;
  });

  session?.attach(child, () => requestStop("cancelled"));
  const onAbort = (): void => requestStop("cancelled");
  abortSignal?.addEventListener("abort", onAbort, { once: true });
  const deadlineTimer = setTimeout(
    () => requestStop("timed_out"),
    Math.max(0, executionDeadlineAt - performance.now()),
  );
  if (abortSignal?.aborted) requestStop("cancelled");
  if (tree && child.pid !== undefined) {
    try {
      tree.owned.job = await tree.jobs.add(child.pid);
    } catch (error) {
      clearTimeout(deadlineTimer);
      clearTimeout(idleTimer);
      abortSignal?.removeEventListener("abort", onAbort);
      child.kill();
      return refusedResult(`${NOT_STARTED} ${errorMessage(error)}`);
    }
  }
  if (bootstrap && child.pid !== undefined && stopCause === undefined) {
    const sendFailed = (error: Error | null): void => {
      if (!error) return;
      spawnError = error;
      requestStop("exited");
    };
    try {
      child.send(bootstrap, sendFailed);
    } catch (error) {
      sendFailed(error instanceof Error ? error : new Error(errorMessage(error)));
    }
  }

  const output = (): OwnedCommandOutput => ({
    stdout: stdoutCapture.bytes(),
    stderr: stderrCapture.bytes(),
    stdoutTruncated: stdoutCapture.truncated,
    stderrTruncated: stderrCapture.truncated,
  });
  const first = await Promise.race([
    closed.then((value) => ({ kind: "closed" as const, value })),
    stopRequested.then((cause) => ({ kind: "stop" as const, cause })),
  ]);

  const closedBeforeStop =
    closeAt !== undefined &&
    (stopAt === undefined || closeAt < stopAt) &&
    closeAt < executionDeadlineAt;
  if (first.kind === "closed" && closedBeforeStop) {
    clearTimeout(deadlineTimer);
    clearTimeout(idleTimer);
    abortSignal?.removeEventListener("abort", onAbort);
    if (child.pid === undefined && spawnError)
      return notStartedResult("spawn_error", { error: errorMessage(spawnError) });
    const until = performance.now() + Math.min(cleanupBudgetMs, 1_000);
    const group =
      child.pid === undefined
        ? "unknown"
        : tree?.owned.job
          ? await jobState(tree.owned.job)
          : await retryUnknownGroup(child.pid, until);
    const cleanup = cleanupResult(group, stdioClosed, signalSent);
    if (cleanup.status !== "complete")
      return result("incomplete", output(), first.value, cleanup, { cause: "exited" });
    if (spawnError)
      return result("spawn_error", output(), first.value, cleanup, {
        error: errorMessage(spawnError),
      });
    if (observerError !== undefined)
      return result("observer_error", output(), first.value, cleanup, { error: observerError });
    return result("exited", output(), first.value, cleanup);
  }

  const stoppedBy = stopCause ?? "timed_out";
  const job = tree?.owned.job;
  if (job) {
    // A job has no polite signal: everything in it ends at once.
    if (await killJob()) signalSent = "SIGKILL";
  } else if (signalOwnedGroup(child, "SIGTERM") === "sent") signalSent = "SIGTERM";
  const cleanupUntil = Math.min(deadlineAt, performance.now() + cleanupBudgetMs);
  const termUntil = Math.min(cleanupUntil, performance.now() + terminationGraceMs);
  // The close wait runs beside the group census: a slow census must not spend the window for it.
  const closeCompletion = stdioClosed
    ? Promise.resolve<ExitRecord | undefined>(exit)
    : waitForClose(closed, Math.max(0, cleanupUntil - performance.now()));
  const { pid } = child;
  const census = (until: number): Promise<GroupState> =>
    pid === undefined
      ? Promise.resolve<GroupState>("unknown")
      : job
        ? waitForEmpty(() => jobState(job), until)
        : waitForEmpty(() => groupState(pid), until);
  // Stdio closure is not group quiescence, and must not shorten TERM's grace.
  let group = await census(termUntil);
  let exitAfterStop: ExitRecord | undefined;
  if (!job && group !== "empty" && leaderIsLive(child)) {
    if (signalOwnedGroup(child, "SIGKILL") === "sent") signalSent = "SIGKILL";
  }
  const groupCompletion = census(cleanupUntil);
  [group, exitAfterStop] = await Promise.all([groupCompletion, closeCompletion]);
  if (exitAfterStop === undefined) {
    child.stdout?.destroy();
    child.stderr?.destroy();
  }

  clearTimeout(deadlineTimer);
  clearTimeout(idleTimer);
  abortSignal?.removeEventListener("abort", onAbort);
  stdioClosed = exitAfterStop !== undefined;
  const cleanup = cleanupResult(group, stdioClosed, signalSent);
  if (cleanup.status !== "complete")
    return result("incomplete", output(), exitAfterStop ?? exit, cleanup, {
      cause: stoppedBy,
      ...(spawnError === undefined
        ? observerError === undefined
          ? {}
          : { error: observerError }
        : { error: errorMessage(spawnError) }),
    });
  if (spawnError)
    return result("spawn_error", output(), exitAfterStop ?? exit, cleanup, {
      error: errorMessage(spawnError),
    });
  if (stoppedBy === "exited") return result("exited", output(), exitAfterStop ?? exit, cleanup);
  if (stoppedBy === "cancelled")
    return result("cancelled", output(), exitAfterStop ?? exit, cleanup);
  if (stoppedBy === "timed_out")
    return result(
      "timed_out",
      output(),
      exitAfterStop ?? exit,
      cleanup,
      idleStopped ? { reason: `stopped: no output for ${Math.round((idleMs ?? 0) / 1000)} s` } : {},
    );
  return result("observer_error", output(), exitAfterStop ?? exit, cleanup, {
    error: observerError ?? "output observer failed",
  });
}

interface OwnedSessionInput extends OwnedCommandInput {
  readonly maxPendingStdinBytes: number;
}

export interface OwnedSession {
  /** The anchor's pid, which is also the process group of the plugin and its children. */
  readonly pid: number | undefined;
  readonly exited: Promise<ExitRecord>;
  readonly completed: Promise<OwnedCommandResult>;
  write(bytes: Uint8Array): Promise<void>;
  closeInput(): void;
  stop(): Promise<OwnedCommandResult>;
}

/**
 * Bounded duplex transport with a PID-reserving POSIX session anchor.
 * The anchor starts with an empty environment; only the plugin receives input.env.
 * Bootstrap accepts at most 1024 env entries and 65536 UTF-8 JSON bytes, envelope included.
 * exited describes the plugin (null code/signal on spawn failure), not the anchor;
 * retirement reconciles the group via /bin/ps. Unavailable census is unknown.
 * Detached descendants remain outside this boundary; this is not a sandbox.
 */
export function startOwnedSession(input: OwnedSessionInput): OwnedSession {
  if (!Number.isSafeInteger(input.maxPendingStdinBytes) || input.maxPendingStdinBytes < 1)
    throw new TypeError("invalid stdin capacity");
  let child: ChildProcess | undefined;
  let requestStop: (() => void) | undefined;
  let pendingBytes = 0;
  let inputClosed = false;
  let stopped = false;
  let ended = false;
  // Writes made before the process exists, which on Windows waits for the job helper.
  const queued: (() => void)[] = [];
  const flush = (): void => {
    for (const send of queued.splice(0)) send();
  };
  let resolveExit!: (exit: ExitRecord) => void;
  const exited = new Promise<ExitRecord>((accept) => {
    resolveExit = accept;
  });
  let unregister: (() => void) | undefined;
  const completed = runOwnedProcess(input, {
    attach(process, stop) {
      child = process;
      requestStop = stop;
      process.stdin?.on("error", () => {
        stop();
      });
      if (input.registry !== undefined && process.pid !== undefined)
        unregister = registerSession(input.registry, process.pid);
      flush();
      if (inputClosed) process.stdin?.end();
    },
    stopped: () => stopped,
    exited: resolveExit,
  });
  void completed.then((value) => {
    ended = true;
    flush();
    unregister?.();
    return resolveExit({ code: value.exitCode, signal: value.signal });
  });
  return {
    get pid() {
      return child?.pid;
    },
    exited,
    completed,
    write(bytes) {
      const gone = child ? !child.stdin || child.stdin.destroyed : ended || stopped;
      if (inputClosed || gone || bytes.length + pendingBytes > input.maxPendingStdinBytes)
        return Promise.reject(new Error("stdin closed or capacity exceeded"));
      pendingBytes += bytes.length;
      return new Promise<void>((accept, reject) => {
        const done = (error?: Error | null): void => {
          pendingBytes -= bytes.length;
          if (error) reject(error);
          else accept();
        };
        const send = (): void => {
          const stdin = child?.stdin;
          if (!stdin || stdin.destroyed) done(new Error("stdin closed or capacity exceeded"));
          else stdin.write(bytes, done);
        };
        if (child) send();
        else queued.push(send);
      });
    },
    closeInput() {
      inputClosed = true;
      child?.stdin?.end();
    },
    stop() {
      inputClosed = true;
      stopped = true;
      child?.stdin?.destroy();
      requestStop?.();
      return completed;
    },
  };
}
