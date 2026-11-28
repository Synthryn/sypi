import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdirSync, openSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Configuration } from "./config.ts";

/** A refusal before anything started. */
export class Refusal extends Error {}

export const KINDS = ["node-cpu", "node-heap", "python", "sample", "perf", "go"] as const;
export type Kind = (typeof KINDS)[number];

/** The command line split like a shell would for quotes and backslashes; nothing else is interpreted. */
export function words(command: string): string[] {
  const out: string[] = [];
  let word = "";
  let started = false;
  let quote = "";
  for (let at = 0; at < command.length; at += 1) {
    const char = command.charAt(at);
    if (quote !== "") {
      if (char === quote) quote = "";
      else if (char === "\\" && quote === '"' && at + 1 < command.length)
        word += command.charAt(++at);
      else word += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (char === "\\" && at + 1 < command.length) {
      word += command.charAt(++at);
      started = true;
    } else if (/\s/u.test(char)) {
      if (started) out.push(word);
      word = "";
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (quote !== "") throw new Refusal("The command has an unclosed quote.");
  if (started) out.push(word);
  return out;
}

/** The profiler a command most likely wants, from the program it starts. */
export function infer(argv: readonly string[], platform: NodeJS.Platform = process.platform): Kind {
  const program = (argv[0] ?? "").split("/").at(-1) ?? "";
  if (/^(node|nodejs|npm|npx|pnpm|yarn|bun|tsx|vitest|jest|ts-node)$/u.test(program))
    return "node-cpu";
  if (/^(python|python3|py)(\d|\.|$)/u.test(program)) return "python";
  if (program === "go") return "go";
  return platform === "darwin" ? "sample" : "perf";
}

/** Plugin processes get no inherited environment, so PATH is usually absent: where tools usually live. */
const DEFAULT_PATH = [
  join(homedir(), ".local/bin"),
  join(homedir(), ".local/share/mise/shims"),
  join(homedir(), "go/bin"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/local/go/bin",
  "/usr/bin",
  "/bin",
];

/** The environment a profiled command gets: a fixed one, not the runtime's own variables. */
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

interface Step {
  readonly argv: readonly string[];
  readonly env?: Record<string, string>;
  /** Standard output goes to this file instead of the run's output. */
  readonly stdoutTo?: string;
}

export interface Ended {
  readonly code: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly stopped: boolean;
  /** The tail of what the command printed. */
  readonly output: string;
  readonly missing: string | undefined;
}

export interface Launch {
  readonly ended: Ended;
  /** Profile files the run wrote, and how long one sample of a text profile stands for. */
  readonly files: readonly string[];
  readonly sampleUs: number | undefined;
}

interface Context {
  readonly workspace: string;
  readonly directory: string;
  readonly config: Configuration;
  readonly signal: AbortSignal;
  readonly budgetMs: number;
  readonly onOutput: (text: string) => void;
}

const GRACE_MS = 2000;
const SAMPLE_DELAY_MS = 200;
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function kill(child: ChildProcess, signal: NodeJS.Signals) {
  if (!child.pid) return;
  try {
    // A negative pid is the whole process group, so what the command started stops with it.
    process.kill(process.platform === "win32" ? child.pid : -child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

/** Runs one program to its end; it is stopped when the time is up or the call is cancelled. */
function exec(step: Step, ctx: Context, onStart?: (child: ChildProcess) => void): Promise<Ended> {
  const [program = "", ...rest] = step.argv;
  const out = step.stdoutTo === undefined ? undefined : openSync(step.stdoutTo, "w");
  const child = spawn(program, rest, {
    cwd: ctx.workspace,
    env: { ...commandEnv(ctx.workspace, ctx.config), ...step.env },
    stdio: ["ignore", out ?? "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  const keep = ctx.config.outputBytes;
  let tail = Buffer.alloc(0);
  const take = (chunk: Buffer) => {
    tail = Buffer.concat([tail, chunk]).subarray(-Math.max(keep, 1));
    ctx.onOutput(stripVTControlCharacters(chunk.toString("utf8")));
  };
  child.stdout?.on("data", take);
  child.stderr?.on("data", take);
  onStart?.(child);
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
    if (out !== undefined) closeSync(out);
    const text = stripVTControlCharacters(tail.toString("utf8")).replace(/^\uFFFD+/u, "");
    resolve({ code, signal, timedOut, stopped, output: keep === 0 ? "" : text, missing });
  };
  child.once("error", (error: NodeJS.ErrnoException) =>
    finish(null, null, error.code === "ENOENT" ? program : error.message),
  );
  child.once("close", (code, signal) => finish(code, signal));
  return promise;
}

const found = (directory: string, ending: string): string[] =>
  readdirSync(directory)
    .filter((name) => name.endsWith(ending))
    .toSorted((a, b) => statSync(join(directory, b)).size - statSync(join(directory, a)).size)
    .map((name) => join(directory, name));

const NODE_OPTION: Readonly<Record<"node-cpu" | "node-heap", string>> = {
  "node-cpu": "cpu",
  "node-heap": "heap",
};

const plain = (ended: Ended, files: readonly string[], sampleUs?: number): Launch => ({
  ended,
  files,
  sampleUs,
});

/** Starts `argv` under the profiler `kind` and returns how it ended and the profile files it wrote. */
export async function launch(kind: Kind, argv: readonly string[], ctx: Context): Promise<Launch> {
  mkdirSync(ctx.directory, { recursive: true, mode: 0o700 });
  const dir = ctx.directory;
  if (kind === "node-cpu" || kind === "node-heap") {
    const name = NODE_OPTION[kind];
    const flags = [`--${name}-prof`, `--${name}-prof-dir=${dir}`];
    if (kind === "node-cpu") flags.push(`--cpu-prof-interval=${ctx.config.intervalUs}`);
    const ended = await exec({ argv, env: { NODE_OPTIONS: flags.join(" ") } }, ctx);
    return plain(ended, found(dir, kind === "node-cpu" ? ".cpuprofile" : ".heapprofile"));
  }
  if (kind === "python") {
    const file = join(dir, "py-spy.txt");
    const ended = await exec(
      { argv: ["py-spy", "record", "--format", "raw", "--rate", "100", "-o", file, "--", ...argv] },
      ctx,
    );
    return plain(ended, statSafe(file) ? [file] : [], 10000);
  }
  if (kind === "go") {
    if (argv[0] !== "go" || argv[1] !== "test")
      throw new Refusal(
        "Kind go profiles a `go test` command. For another program, write a pprof file and read it with profile.read.",
      );
    const file = join(dir, "cpu.pprof");
    const ended = await exec(
      { argv: ["go", "test", "-o", `${dir}/`, `-cpuprofile=${file}`, ...argv.slice(2)] },
      ctx,
    );
    return plain(ended, statSafe(file) ? [file] : []);
  }
  if (kind === "perf") {
    const data = join(dir, "perf.data");
    const ended = await exec(
      { argv: ["perf", "record", "-F", "1000", "-g", "-o", data, "--", ...argv] },
      ctx,
    );
    if (!statSafe(data)) return plain(ended, []);
    const file = join(dir, "perf.txt");
    await exec({ argv: ["perf", "script", "-i", data], stdoutTo: file }, ctx);
    return plain(ended, [file], 1000);
  }
  if (process.platform !== "darwin")
    throw new Refusal("Kind sample uses the macOS sample tool; use perf on this system.");
  const file = join(dir, "sample.txt");
  const sampler: { run?: Promise<Ended> } = {};
  const ended = await exec({ argv }, ctx, (child) => {
    // The sampler needs the command's process id; it attaches after a moment so the program has
    // started running rather than loading.
    if (child.pid)
      sampler.run = delay(SAMPLE_DELAY_MS).then(() =>
        exec(
          {
            argv: [
              "sample",
              String(child.pid),
              String(ctx.config.sampleSeconds),
              "1",
              "-file",
              file,
            ],
          },
          ctx,
        ),
      );
  });
  await sampler.run;
  return plain(ended, statSafe(file) ? [file] : []);
}

function statSafe(file: string): boolean {
  try {
    return statSync(file).size > 0;
  } catch {
    return false;
  }
}
