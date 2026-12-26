import { spawn } from "node:child_process";
import { safeGit } from "@synthryn/sypi/sdk/process";
import { parseReferences, settings } from "./config.ts";

/** A refusal or git failure; `effects` says whether the repository may already have changed. */
export class GitError extends Error {
  readonly effects: "none" | "known" | "unknown";
  constructor(message: string, effects: "none" | "known" | "unknown" = "none") {
    super(message);
    this.effects = effects;
  }
}

export interface Ran {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  /** Output hit the byte cap and git was stopped. */
  readonly truncated: boolean;
  /** Filter drivers that were not run. */
  readonly skipped: readonly string[];
}
export interface RunOptions {
  readonly input?: string;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
  /** Let the repository's hooks run; only for the commit the user approved. */
  readonly trusted?: boolean;
}

/** Inherited GIT_* variables (GIT_DIR, GIT_EXTERNAL_DIFF, ...) would redirect or hijack the command. */
function environment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env))
    if (!key.startsWith("GIT_")) env[key] = value;
  return {
    ...env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_PAGER: "cat",
    GIT_EDITOR: "true",
    LC_ALL: "C.UTF-8",
  };
}

/** Runs one git subcommand with an argv array (never a shell) in the workspace. */
export async function run(
  cwd: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<Ran> {
  const {
    input,
    timeoutMs = settings().timeoutSeconds * 1000,
    maxBytes = settings().maxOutputBytes,
    trusted = false,
  } = options;
  const safe = await safeGit(cwd, ["-c", "core.quotepath=false", ...args], {
    env: environment(),
    hooks: trusted,
  }).catch((error: Error) => {
    throw new GitError(`Cannot run git: ${error.message}`);
  });
  return new Promise((resolve, reject) => {
    const child = spawn("git", safe.args, {
      cwd,
      env: safe.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let truncated = false;
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      if (truncated) return;
      const room = maxBytes - size;
      out.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
      size += Math.min(chunk.length, room);
      if (chunk.length >= room) {
        truncated = true;
        child.kill("SIGKILL");
      }
    });
    let errSize = 0;
    child.stderr.on("data", (chunk: Buffer) => {
      if (errSize < 16_000) err.push(chunk);
      errSize += chunk.length;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new GitError(`Cannot run git: ${error.message}`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (signal && !truncated) return reject(new GitError("git timed out", "unknown"));
      resolve({
        code: truncated ? 0 : (code ?? 1),
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        truncated,
        skipped: safe.skipped,
      });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

/** Like `run`, but a failing exit becomes a GitError carrying git's own message. */
export async function git(
  cwd: string,
  args: readonly string[],
  options?: RunOptions,
): Promise<Ran> {
  const ran = await run(cwd, args, options);
  if (ran.code !== 0) {
    const said = (ran.stderr || ran.stdout).trim();
    throw new GitError(
      /not a git repository/u.test(said)
        ? "This folder is not inside a git repository."
        : said.slice(0, 2000) || `git ${args[0]} failed`,
    );
  }
  return ran;
}

// Revisions and ranges: no option-looking text, no whitespace, no shell or glob characters.
const REV = /^[A-Za-z0-9_][A-Za-z0-9._/~^@{}+-]{0,199}$/u;
function revision(value: unknown, label = "revision"): string {
  if (typeof value !== "string" || !REV.test(value))
    throw new GitError(`Invalid ${label}: use a branch, tag, commit or a..b range`);
  return value;
}
/** A workspace-relative path: no absolute path, no `..` segment, no NUL. */
function relativePath(value: unknown): string {
  if (
    typeof value !== "string" ||
    value === "" ||
    Buffer.byteLength(value) > 512 ||
    value.includes("\0") ||
    value.startsWith("/") ||
    value.split(/[\\/]/u).includes("..")
  )
    throw new GitError("Invalid path: use a workspace-relative path without '..'");
  return value;
}
const integer = (value: unknown, label: string, min: number, max: number, fallback?: number) => {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
    throw new GitError(`Invalid ${label}: an integer from ${min} to ${max}`);
  return value;
};
const flag = (value: unknown, label: string) => {
  if (value !== undefined && typeof value !== "boolean")
    throw new GitError(`Invalid ${label}: true or false`);
  return value === true;
};
const only = (input: Record<string, unknown>, keys: readonly string[]) => {
  const extra = Object.keys(input).find((key) => !keys.includes(key));
  if (extra) throw new GitError(`Unknown argument ${extra}`);
};

const NO_EXTERNAL = ["--no-ext-diff", "--no-textconv", "--no-color"];

/** The fixed read-only argv for one model tool call. */
function toolArguments(tool: string, input: Record<string, unknown>): string[] {
  switch (tool) {
    case "git.status":
      only(input, []);
      return ["status", "--porcelain=v1", "--branch", "--untracked-files=normal"];
    case "git.diff": {
      only(input, ["staged", "stat", "range", "path"]);
      const staged = flag(input["staged"], "staged");
      if (staged && input["range"] !== undefined)
        throw new GitError("Use either staged or range, not both");
      return [
        "diff",
        ...NO_EXTERNAL,
        ...(staged ? ["--cached"] : []),
        ...(flag(input["stat"], "stat") ? ["--stat"] : []),
        ...(input["range"] === undefined ? [] : [revision(input["range"], "range")]),
        "--",
        ...(input["path"] === undefined ? [] : [relativePath(input["path"])]),
      ];
    }
    case "git.log":
      only(input, ["n", "path"]);
      return [
        "log",
        `-n${integer(input["n"], "n", 1, 200, 20)}`,
        "--no-color",
        "--date=short",
        "--format=%h  %ad  %an  %s",
        "--",
        ...(input["path"] === undefined ? [] : [relativePath(input["path"])]),
      ];
    case "git.show":
      only(input, ["rev", "path"]);
      return [
        "show",
        ...NO_EXTERNAL,
        revision(input["rev"] ?? "HEAD", "rev"),
        "--",
        ...(input["path"] === undefined ? [] : [relativePath(input["path"])]),
      ];
    case "git.blame": {
      only(input, ["path", "startLine", "endLine"]);
      const start = integer(input["startLine"], "startLine", 1, 1_000_000, 1);
      const end = integer(input["endLine"], "endLine", start, 1_000_000, start + 199);
      return [
        "blame",
        "--no-textconv",
        "--date=short",
        "-L",
        `${start},${end}`,
        "--",
        relativePath(input["path"]),
      ];
    }
    case "git.branch": {
      only(input, ["mode"]);
      const mode = input["mode"] ?? "list";
      if (mode === "current") return ["branch", "--show-current"];
      if (mode !== "list") throw new GitError("Invalid mode: list or current");
      return [
        "branch",
        "--list",
        "--no-color",
        "--format=%(HEAD) %(refname:short)  %(upstream:short)",
      ];
    }
    default:
      throw new GitError("Unknown tool");
  }
}

const REF_ADDRESS = /^@ref\/([^/]+)(?:\/(.*))?$/u;
/** `git.ref`: a committed file or folder of a named repository from the `references` setting, never its working tree. */
function refTarget(input: Record<string, unknown>): {
  cwd: string;
  args: string[];
} {
  only(input, ["address", "rev"]);
  const address = input["address"];
  const match = typeof address === "string" ? REF_ADDRESS.exec(address) : null;
  if (!match) throw new GitError("Invalid address: use @ref/<name>/<path>");
  const name = match[1] ?? "";
  const known = parseReferences(settings().references);
  const cwd = known.get(name);
  if (cwd === undefined)
    throw new GitError(
      `No reference named ${name}; configured: ${[...known.keys()].join(", ") || "none"}`,
    );
  const path = (match[2] ?? "").replace(/\/+$/u, "");
  return {
    cwd,
    args: [
      "show",
      ...NO_EXTERNAL,
      `${revision(input["rev"] ?? "HEAD", "rev")}:${path === "" ? "" : relativePath(path)}`,
    ],
  };
}

const FRAME_BUDGET = 56_000;
type ToolOutput = { text: string; truncated: boolean };
/** Runs a model tool; the result always fits one host frame. */
export async function runTool(
  cwd: string,
  tool: string,
  input: Record<string, unknown>,
): Promise<ToolOutput> {
  const target = tool === "git.ref" ? refTarget(input) : { cwd, args: toolArguments(tool, input) };
  const ran = await git(target.cwd, target.args);
  let text = ran.stdout;
  if (tool === "git.branch" && text.trim() === "" && target.args.includes("--show-current")) {
    const head = await run(cwd, ["rev-parse", "--short", "HEAD"]);
    text = head.code === 0 ? `(detached at ${head.stdout.trim()})\n` : "(no commits yet)\n";
  }
  if (text === "") text = "(no output)";
  // A repository's filter is a program it names, so it was not run: say what that leaves.
  if (ran.skipped.length > 0 && /^git\.(?:status|diff|show|blame)$/u.test(tool)) {
    const names = ran.skipped.join(", ").slice(0, 200);
    text = `Note: the git filters ${names} were not run; files they cover show unfiltered content.\n${text}`;
  }
  const output: ToolOutput = { text, truncated: ran.truncated };
  // Multi-byte or escaped text can outgrow the 64 KiB frame even under the byte cap.
  while (Buffer.byteLength(JSON.stringify(output)) > FRAME_BUDGET && output.text.length > 0) {
    output.text = output.text.slice(0, Math.floor(output.text.length * 0.8));
    output.truncated = true;
  }
  return output;
}
