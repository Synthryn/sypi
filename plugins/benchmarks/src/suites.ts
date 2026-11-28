import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { Refusal, words } from "../../profiler/src/run.ts";
import type { Configuration } from "./config.ts";

/** A command that runs benchmarks and prints their results. */
export interface Suite {
  readonly id: string;
  readonly title: string;
  readonly argv: readonly string[];
}

/** Plugin processes get no inherited environment, so PATH is usually absent: where tools usually live. */
const DEFAULT_PATH = [
  join(homedir(), ".local/bin"),
  join(homedir(), ".local/share/mise/shims"),
  join(homedir(), ".cargo/bin"),
  join(homedir(), "go/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/local/go/bin",
  "/usr/bin",
  "/bin",
];

/** The environment a suite gets: a fixed one, not the runtime's own variables. */
export function commandEnv(workspace: string, config: Configuration): NodeJS.ProcessEnv {
  const tmp = process.env["TMPDIR"];
  return {
    PATH: [
      join(workspace, "node_modules", ".bin"),
      ...config.path,
      dirname(process.execPath),
      process.env["PATH"],
      ...DEFAULT_PATH,
    ]
      .filter(Boolean)
      .join(delimiter),
    HOME: homedir(),
    LANG: "C.UTF-8",
    TERM: "dumb",
    NO_COLOR: "1",
    FORCE_COLOR: "0",
    ...(tmp === undefined ? {} : { TMPDIR: tmp }),
  };
}

const text = (workspace: string, file: string): string => {
  try {
    return readFileSync(join(workspace, file), "utf8");
  } catch {
    return "";
  }
};

const PYTHON_FILES = [
  "pyproject.toml",
  "requirements.txt",
  "requirements-dev.txt",
  "setup.cfg",
  "tox.ini",
  "setup.py",
  "Pipfile",
];

function onPath(program: string, env: NodeJS.ProcessEnv): boolean {
  return (env["PATH"] ?? "").split(delimiter).some((folder) => {
    try {
      return statSync(join(folder, program)).isFile();
    } catch {
      return false;
    }
  });
}

/** The suites of a workspace: the configured command, package.json bench scripts, cargo, go, pytest-benchmark, hyperfine. */
export function discover(workspace: string, config: Configuration): Suite[] {
  const out: Suite[] = [];
  if (config.command !== "")
    out.push({ id: "custom", title: config.command, argv: words(config.command) });
  try {
    const scripts =
      (JSON.parse(text(workspace, "package.json")) as { scripts?: Record<string, unknown> })
        .scripts ?? {};
    const pm = existsSync(join(workspace, "pnpm-lock.yaml"))
      ? "pnpm"
      : existsSync(join(workspace, "yarn.lock"))
        ? "yarn"
        : existsSync(join(workspace, "bun.lock")) || existsSync(join(workspace, "bun.lockb"))
          ? "bun"
          : "npm";
    for (const key of Object.keys(scripts).filter((name) => /^bench/iu.test(name)))
      out.push({ id: `script:${key}`, title: `${pm} run ${key}`, argv: [pm, "run", key] });
  } catch {
    // No package.json, or one that is not JSON: nothing to offer from it.
  }
  if (existsSync(join(workspace, "Cargo.toml")))
    out.push({ id: "cargo", title: "cargo bench", argv: ["cargo", "bench"] });
  if (existsSync(join(workspace, "go.mod")))
    out.push({
      id: "go",
      title: "go test -bench=.",
      argv: ["go", "test", "-run=^$", "-bench=.", "-benchmem", "./..."],
    });
  if (PYTHON_FILES.some((file) => /pytest[-_]benchmark/u.test(text(workspace, file))))
    out.push({
      id: "pytest",
      title: "pytest --benchmark-only",
      argv: ["pytest", "--benchmark-only"],
    });
  if (config.hyperfine.length > 0 && onPath("hyperfine", commandEnv(workspace, config)))
    out.push({
      id: "hyperfine",
      title: `hyperfine (${config.hyperfine.length})`,
      argv: ["hyperfine", "--warmup", "1", ...config.hyperfine],
    });
  return out;
}

/** The suite named `wanted` (its id, or what follows the colon of a script id), or the first one. */
export function choose(suites: readonly Suite[], wanted: string | undefined): Suite {
  if (suites.length === 0)
    throw new Refusal(
      "No benchmarks found: no bench script in package.json, no Cargo.toml, go.mod or pytest-benchmark, and no command in the settings.",
    );
  if (wanted === undefined) return suites[0] as Suite;
  const found = suites.find((suite) => suite.id === wanted || suite.id.endsWith(`:${wanted}`));
  if (!found)
    throw new Refusal(
      `No suite ${wanted}. Available: ${suites.map((suite) => suite.id).join(", ")}.`,
    );
  return found;
}

export interface Ended {
  readonly code: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly stopped: boolean;
  /** Everything the command printed (bounded) for the parser, and its tail for the report. */
  readonly output: string;
  readonly missing: string | undefined;
}

export interface Context {
  readonly workspace: string;
  readonly config: Configuration;
  readonly signal: AbortSignal;
  readonly budgetMs: number;
  readonly onOutput: (text: string) => void;
}

const GRACE_MS = 2000;
const MAX_CAPTURE = 4_000_000;

function kill(child: ChildProcess, signal: NodeJS.Signals) {
  if (!child.pid) return;
  try {
    // A negative pid is the whole process group, so what the command started stops with it.
    process.kill(process.platform === "win32" ? child.pid : -child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

/** Runs a suite to its end; it is stopped when the time is up or the call is cancelled. */
export function execute(suite: Suite, ctx: Context): Promise<Ended> {
  const [program = "", ...rest] = suite.argv;
  const child = spawn(program, rest, {
    cwd: ctx.workspace,
    env: commandEnv(ctx.workspace, ctx.config),
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  let captured = "";
  const take = (chunk: Buffer) => {
    const piece = stripVTControlCharacters(chunk.toString("utf8"));
    if (captured.length < MAX_CAPTURE) captured += piece;
    ctx.onOutput(piece);
  };
  child.stdout?.on("data", take);
  child.stderr?.on("data", take);
  let timedOut = false;
  let stopped = false;
  let escalate: NodeJS.Timeout | undefined;
  const stop = (why: "time" | "cancel") => {
    timedOut ||= why === "time";
    stopped ||= why === "cancel";
    kill(child, "SIGTERM");
    escalate = setTimeout(() => kill(child, "SIGKILL"), GRACE_MS);
    escalate.unref();
  };
  const timer = setTimeout(() => stop("time"), ctx.budgetMs);
  const abort = () => stop("cancel");
  if (ctx.signal.aborted) abort();
  else ctx.signal.addEventListener("abort", abort, { once: true });
  const { promise, resolve } = Promise.withResolvers<Ended>();
  const finish = (code: number | null, signal: string | null, missing?: string) => {
    clearTimeout(timer);
    clearTimeout(escalate);
    ctx.signal.removeEventListener("abort", abort);
    resolve({ code, signal, timedOut, stopped, output: captured, missing });
  };
  child.once("error", (error: NodeJS.ErrnoException) =>
    finish(null, null, error.code === "ENOENT" ? program : error.message),
  );
  child.once("close", (code, signal) => finish(code, signal));
  return promise;
}
