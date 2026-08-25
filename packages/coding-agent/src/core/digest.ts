import { spawn } from "node:child_process";
import { join } from "node:path";
import { readAtomicStateObject, updateAtomicStateObject } from "./atomic-state.ts";
import { readProfileBlock, type EffectiveProfileOptions } from "./profile.ts";
import { projectStateKey } from "./state-paths.ts";

const DEFAULT_GIT_TIMEOUT_MS = 2_000;
const DEFAULT_MAX_SHOWN = 10;
const DEFAULT_SUBJECT_MAX = 72;
const MAX_GIT_OUTPUT_BYTES = 128 * 1024;
const COMMIT_HASH = /^[0-9a-f]{40,64}$/i;
const DISPLAY_COMMIT_HASH = /^[0-9a-f]{4,64}$/i;

export interface DigestConfig {
  readonly gitTimeoutMs: number;
  readonly maxShown: number;
  readonly subjectMax: number;
}

export interface DigestCommit {
  readonly hash: string;
  readonly subject: string;
}

export interface DigestState {
  readonly lastCommit: string;
  readonly lastSeenAt: number;
}

interface GitResult {
  readonly code: number;
  readonly stdout: string;
}

type GitRunner = (args: readonly string[], cwd: string, timeoutMs: number) => Promise<GitResult>;

export interface SessionDigestOptions extends EffectiveProfileOptions {
  readonly notify: (message: string) => void;
  readonly now?: () => number;
  readonly runGit?: GitRunner;
}

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function readDigestConfig(options: EffectiveProfileOptions): DigestConfig {
  const block = readProfileBlock(options, "digest");
  return {
    gitTimeoutMs: positiveInteger(block?.["gitTimeoutMs"], DEFAULT_GIT_TIMEOUT_MS),
    maxShown: positiveInteger(block?.["maxShown"], DEFAULT_MAX_SHOWN),
    subjectMax: positiveInteger(block?.["subjectMax"], DEFAULT_SUBJECT_MAX),
  };
}

export function digestStatePath(agentDir: string, cwd: string): string {
  return join(agentDir, "digest", projectStateKey(cwd), "state.json");
}

function decodeState(value: Record<string, unknown> | undefined): DigestState | undefined {
  const lastCommit = value?.["lastCommit"];
  const lastSeenAt = value?.["lastSeenAt"];
  if (typeof lastCommit !== "string" || !COMMIT_HASH.test(lastCommit)) return undefined;
  if (typeof lastSeenAt !== "number" || !Number.isFinite(lastSeenAt) || lastSeenAt < 0)
    return undefined;
  return { lastCommit, lastSeenAt };
}

function readDigestState(path: string): DigestState | undefined {
  try {
    return decodeState(readAtomicStateObject(path));
  } catch {
    return undefined;
  }
}

function writeDigestState(path: string, state: DigestState): void {
  updateAtomicStateObject(path, () => ({ ...state }));
}

function parseGitLog(out: string): DigestCommit[] {
  const commits: DigestCommit[] = [];
  for (const line of out.split("\n")) {
    const separator = line.indexOf("\x1f");
    if (separator < 0) continue;
    const hash = line.slice(0, separator).trim();
    const subject = line.slice(separator + 1).trim();
    if (!DISPLAY_COMMIT_HASH.test(hash)) continue;
    commits.push({ hash, subject });
  }
  return commits;
}

export function formatDigest(
  commits: readonly DigestCommit[],
  count: number,
  config: DigestConfig,
): string {
  const header = `${count} commit${count === 1 ? "" : "s"} since last session:`;
  const shown = commits.slice(0, config.maxShown).map(({ hash, subject }) => {
    const clipped =
      subject.length > config.subjectMax ? `${subject.slice(0, config.subjectMax - 1)}…` : subject;
    return `  - ${clipped} (${hash})`;
  });
  const overflowCount = count - Math.min(commits.length, config.maxShown);
  const overflow = overflowCount > 0 ? [`  ...and ${overflowCount} more`] : [];
  return [header, ...shown, ...overflow].join("\n");
}

function runGit(args: readonly string[], cwd: string, timeoutMs: number): Promise<GitResult> {
  return new Promise((resolveResult) => {
    let stdout = "";
    let bytes = 0;
    let settled = false;
    let process: ReturnType<typeof spawn>;
    let timeout: ReturnType<typeof setTimeout>;
    const finish = (result: GitResult): void => {
      if (settled) return;
      settled = true;
      resolveResult(result);
    };
    try {
      process = spawn("git", args, { cwd, shell: false, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      finish({ code: 1, stdout: "" });
      return;
    }

    timeout = setTimeout(() => {
      process.kill("SIGTERM");
      finish({ code: 1, stdout: "" });
    }, timeoutMs);
    const stdoutStream = process.stdout;
    if (stdoutStream) {
      stdoutStream.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_GIT_OUTPUT_BYTES) {
          clearTimeout(timeout);
          process.kill("SIGTERM");
          finish({ code: 1, stdout: "" });
          return;
        }
        stdout += chunk.toString("utf8");
      });
    }
    process.once("error", () => {
      clearTimeout(timeout);
      finish({ code: 1, stdout: "" });
    });
    process.once("close", (code) => {
      clearTimeout(timeout);
      finish({ code: code ?? 1, stdout });
    });
  });
}

async function gitHead(
  run: GitRunner,
  cwd: string,
  timeoutMs: number,
): Promise<string | undefined> {
  const result = await run(["-C", cwd, "rev-parse", "--verify", "HEAD"], cwd, timeoutMs);
  const head = result.stdout.trim();
  return result.code === 0 && COMMIT_HASH.test(head) ? head : undefined;
}

async function gitCount(
  run: GitRunner,
  cwd: string,
  since: string,
  timeoutMs: number,
): Promise<number | undefined> {
  const result = await run(["-C", cwd, "rev-list", "--count", `${since}..HEAD`], cwd, timeoutMs);
  const count = Number(result.stdout.trim());
  return result.code === 0 && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

async function gitLog(
  run: GitRunner,
  cwd: string,
  since: string,
  maxShown: number,
  timeoutMs: number,
): Promise<DigestCommit[] | undefined> {
  const result = await run(
    ["-C", cwd, "log", `--max-count=${maxShown}`, "--pretty=format:%h%x1f%s", `${since}..HEAD`],
    cwd,
    timeoutMs,
  );
  return result.code === 0 ? parseGitLog(result.stdout) : undefined;
}

export async function runSessionDigest(options: SessionDigestOptions): Promise<void> {
  const run = options.runGit ?? runGit;
  const now = options.now ?? Date.now;
  try {
    const config = readDigestConfig(options);
    const head = await gitHead(run, options.cwd, config.gitTimeoutMs);
    if (head === undefined) return;

    const path = digestStatePath(options.agentDir, options.cwd);
    const previous = readDigestState(path);
    if (previous === undefined || previous.lastCommit === head) {
      writeDigestState(path, { lastCommit: head, lastSeenAt: now() });
      return;
    }

    const count = await gitCount(run, options.cwd, previous.lastCommit, config.gitTimeoutMs);
    if (count === undefined || count === 0) {
      writeDigestState(path, { lastCommit: head, lastSeenAt: now() });
      return;
    }
    const commits = await gitLog(
      run,
      options.cwd,
      previous.lastCommit,
      config.maxShown,
      config.gitTimeoutMs,
    );
    writeDigestState(path, { lastCommit: head, lastSeenAt: now() });
    if (commits === undefined || commits.length === 0) return;
    options.notify(formatDigest(commits, count, config));
  } catch {
    return;
  }
}
