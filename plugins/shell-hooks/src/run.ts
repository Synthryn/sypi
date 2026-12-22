import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { Redactor } from "@synthryn/sypi/sdk/redaction";

/** Plugin processes get no inherited environment, so PATH is usually absent. */
const DEFAULT_PATH = "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/snap/bin";
/** Each stream is read up to this much; the rest is dropped so a chatty command cannot fill memory. */
const CAPTURE = 64 * 1024;

export interface Outcome {
  /** Exit code; null when the command never ran to its end. */
  readonly exit: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly ms: number;
  readonly timedOut: boolean;
  /** Why it could not run at all (program not found, not executable). */
  readonly error?: string;
}

export interface Invocation {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly stdin: string;
  readonly timeoutMs: number;
  readonly env: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
}

/** The fixed environment a hook gets: no inherited secrets, plus where and why it runs. */
export function environment(extra: Readonly<Record<string, string>>): Record<string, string> {
  const search = [process.env["PATH"], DEFAULT_PATH].filter(Boolean).join(":");
  const tmp = process.env["TMPDIR"];
  return {
    PATH: search,
    HOME: homedir(),
    LANG: "C.UTF-8",
    TERM: "dumb",
    NO_COLOR: "1",
    ...(tmp === undefined ? {} : { TMPDIR: tmp }),
    ...extra,
  };
}

/** Runs the command without a shell, feeds it `stdin`, and kills its whole process group at the deadline. */
export function runCommand(call: Invocation): Promise<Outcome> {
  const started = Date.now();
  const { promise, resolve } = Promise.withResolvers<Outcome>();
  const [program, ...args] = call.argv;
  if (program === undefined) {
    resolve({ exit: null, stdout: "", stderr: "", ms: 0, timedOut: false, error: "no command" });
    return promise;
  }
  const streams: Record<"stdout" | "stderr", Buffer[]> = { stdout: [], stderr: [] };
  const sizes = { stdout: 0, stderr: 0 };
  let timedOut = false;
  let failed: string | undefined;
  const child = spawn(program, args, {
    cwd: call.cwd,
    env: { ...call.env },
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  const stop = () => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, call.timeoutMs);
  call.signal?.addEventListener("abort", stop, { once: true });
  for (const name of ["stdout", "stderr"] as const)
    child[name].on("data", (chunk: Buffer) => {
      const piece = chunk.subarray(0, Math.max(0, CAPTURE - sizes[name]));
      sizes[name] += piece.length;
      streams[name].push(piece);
    });
  child.stdin.on("error", () => {});
  child.stdin.end(call.stdin);
  child.on("error", (error) => {
    failed = error.message;
  });
  child.on("close", (code) => {
    clearTimeout(timer);
    call.signal?.removeEventListener("abort", stop);
    resolve({
      exit: timedOut || failed !== undefined ? null : code,
      stdout: Buffer.concat(streams.stdout).toString("utf8"),
      stderr: Buffer.concat(streams.stderr).toString("utf8"),
      ms: Date.now() - started,
      timedOut,
      ...(failed === undefined ? {} : { error: failed }),
    });
  });
  return promise;
}

const redactor = new Redactor();

/** `text` with secrets masked and cut to `limit` bytes on a character boundary. */
export function bounded(text: string, limit: number): string {
  const masked = redactor.text("transcript", text).trim();
  const bytes = Buffer.from(masked, "utf8");
  if (bytes.length <= limit) return masked;
  let end = limit;
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
  return `${bytes.subarray(0, end).toString("utf8")}…`;
}

/** What a hook said: its words and, for hooks that run before something, whether it may go on. */
export interface Verdict {
  readonly allow: boolean;
  readonly text: string;
}

/**
 * Reads a finished command. Exit 2 refuses with what the command wrote. On exit 0 a JSON object
 * `{"decision":"deny"|"allow","message":"…"}` (or `reason`/`context`) decides; any other output is
 * plain text, except that a `guard` refuses output that starts like JSON and does not parse: a
 * decision followed by a log line, or cut off, must not allow the call. Any other exit code carries its output but does not refuse: the caller applies the
 * hook's `failure` setting.
 */
export function verdictOf(outcome: Outcome, limit: number, guard = false): Verdict {
  const stdout = outcome.stdout.trim();
  const stderr = outcome.stderr.trim();
  if (outcome.exit === 2) return { allow: false, text: bounded(stderr || stdout, limit) };
  if (outcome.exit === 0 && stdout.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(stdout);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
        throw new Error("not an object");
      const body: Record<string, unknown> = Object.fromEntries(Object.entries(parsed));
      const said = [body["message"], body["reason"], body["context"]].find(
        (value): value is string => typeof value === "string",
      );
      const decision = body["decision"] ?? body["block"];
      return {
        allow: !(decision === "deny" || decision === "block" || decision === true),
        text: bounded(said ?? "", limit),
      };
    } catch {
      if (guard)
        return {
          allow: false,
          text: "the hook's output starts like JSON but does not parse, so the call is refused",
        };
      // Not JSON after all: it is plain text.
    }
  }
  return {
    allow: true,
    text: bounded([stdout, outcome.exit === 0 ? "" : stderr].filter(Boolean).join("\n"), limit),
  };
}
