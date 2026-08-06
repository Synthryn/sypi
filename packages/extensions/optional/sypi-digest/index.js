import { closeSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { projectStateDir } from "@synthryn/sypi-coding-agent/extension-api";

export const DEFAULT_CONFIG = Object.freeze({
  gitTimeoutMs: 2000,
  maxShown: 10,
  subjectMax: 72,
});
const COMMIT_HASH = /^[0-9a-f]{40,64}$/iu;
const DISPLAY_COMMIT_HASH = /^[0-9a-f]{4,64}$/iu;
let writeSequence = 0;

function positiveInteger(value, fallback) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function readDigestConfig(ctx) {
  const settings = ctx.readScopedSettings("digest");
  return {
    gitTimeoutMs: positiveInteger(settings?.gitTimeoutMs, DEFAULT_CONFIG.gitTimeoutMs),
    maxShown: positiveInteger(settings?.maxShown, DEFAULT_CONFIG.maxShown),
    subjectMax: positiveInteger(settings?.subjectMax, DEFAULT_CONFIG.subjectMax),
  };
}

export function digestStatePath(cwd) {
  return join(projectStateDir("digest", cwd), "state.json");
}

function decodeState(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const lastCommit = value.lastCommit;
  const lastSeenAt = value.lastSeenAt;
  if (typeof lastCommit !== "string" || !COMMIT_HASH.test(lastCommit)) return undefined;
  if (typeof lastSeenAt !== "number" || !Number.isFinite(lastSeenAt) || lastSeenAt < 0)
    return undefined;
  return { lastCommit, lastSeenAt };
}

export function readDigestState(path) {
  try {
    return decodeState(JSON.parse(readFileSync(path, "utf8")));
  } catch {
    return undefined;
  }
}

export function writeDigestState(path, state) {
  const temporary = `${path}.${process.pid}.${writeSequence++}.tmp`;
  const file = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(file, `${JSON.stringify(state)}\n`, "utf8");
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(temporary, path);
}

export function parseGitLog(output) {
  const commits = [];
  for (const line of output.split("\n")) {
    const separator = line.indexOf("\x1f");
    if (separator < 0) continue;
    const hash = line.slice(0, separator).trim();
    const subject = line.slice(separator + 1).trim();
    if (!DISPLAY_COMMIT_HASH.test(hash)) continue;
    commits.push({ hash, subject });
  }
  return commits;
}

export function formatDigest(commits, count, config) {
  const header = `${count} commit${count === 1 ? "" : "s"} since last session:`;
  const shown = commits.slice(0, config.maxShown).map(({ hash, subject }) => {
    const clipped =
      subject.length > config.subjectMax ? `${subject.slice(0, config.subjectMax - 1)}…` : subject;
    return `  - ${clipped} (${hash})`;
  });
  const overflow = count - Math.min(commits.length, config.maxShown);
  return [header, ...shown, ...(overflow > 0 ? [`  ...and ${overflow} more`] : [])].join("\n");
}

async function git(api, cwd, args, timeout) {
  try {
    const result = await api.exec("git", ["-C", cwd, ...args], { timeout });
    return { code: result.code, stdout: result.stdout };
  } catch {
    return { code: 1, stdout: "" };
  }
}

async function gitHead(api, cwd, timeout) {
  const result = await git(api, cwd, ["rev-parse", "--verify", "HEAD"], timeout);
  const head = result.stdout.trim();
  return result.code === 0 && COMMIT_HASH.test(head) ? head : undefined;
}

async function gitCount(api, cwd, previous, timeout) {
  const result = await git(api, cwd, ["rev-list", "--count", `${previous}..HEAD`], timeout);
  const count = Number(result.stdout.trim());
  return result.code === 0 && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}

async function gitLog(api, cwd, previous, config) {
  const result = await git(
    api,
    cwd,
    ["log", `--max-count=${config.maxShown}`, "--pretty=format:%h%x1f%s", `${previous}..HEAD`],
    config.gitTimeoutMs,
  );
  return result.code === 0 ? parseGitLog(result.stdout) : undefined;
}

export async function runDigest(api, ctx) {
  const config = readDigestConfig(ctx);
  const head = await gitHead(api, ctx.cwd, config.gitTimeoutMs);
  if (head === undefined) return;
  const path = digestStatePath(ctx.cwd);
  const previous = readDigestState(path);
  if (previous === undefined || previous.lastCommit === head) {
    writeDigestState(path, { lastCommit: head, lastSeenAt: Date.now() });
    return;
  }
  const count = await gitCount(api, ctx.cwd, previous.lastCommit, config.gitTimeoutMs);
  if (count === undefined || count === 0) {
    writeDigestState(path, { lastCommit: head, lastSeenAt: Date.now() });
    return;
  }
  const commits = await gitLog(api, ctx.cwd, previous.lastCommit, config);
  writeDigestState(path, { lastCommit: head, lastSeenAt: Date.now() });
  if (commits === undefined || commits.length === 0) return;
  ctx.ui.notify(formatDigest(commits, count, config), "info");
}

export function registerDigest(api) {
  let ran = false;
  api.on("session_start", async (_event, ctx) => {
    if (ran) return;
    ran = true;
    try {
      await runDigest(api, ctx);
    } catch (error) {
      ctx.ui.notify(
        error instanceof Error ? `digest: ${error.message}` : "digest: unavailable",
        "warning",
      );
    }
  });
}

export default function digest(api) {
  registerDigest(api);
}
