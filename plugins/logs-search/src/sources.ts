import { closeSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { glob } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { cliEnv, exec, need, Refusal, sinceOf } from "./cli.ts";
import type { Configuration, Source } from "./config.ts";

/** Lines read from one place: a file, or what a program printed. */
export interface Chunk {
  /** What the person sees: the source name, with the file when a glob matched several. */
  readonly label: string;
  readonly style: "plain" | "macos";
  readonly lines: readonly string[];
}
export interface Gathered {
  readonly chunks: Chunk[];
  /** Whether more existed than the byte budget let through. */
  readonly truncated: boolean;
  /** Why a source gave nothing, or a remark on how it was read. */
  readonly notes: string[];
}

export interface Reading {
  readonly config: Configuration;
  readonly workspace: string;
  readonly now: number;
  /** The moment to look back to, when the call or the setting names one. */
  readonly sinceAt: number | undefined;
  readonly remainingMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

const GLOB_CHARS = /[*?[\]{}]/u;
/** Headroom the host keeps for its own reply, so a waiting call answers before its deadline. */
const MARGIN_MS = 2000;

/** Files a file source names, newest first, each inside the workspace unless the setting is an absolute path. */
export async function filesOf(
  source: Source,
  config: Configuration,
  workspace: string,
): Promise<string[]> {
  const absolute = isAbsolute(source.target);
  const base = absolute ? "/" : workspace;
  const pattern = absolute ? source.target.slice(1) : source.target;
  const skip = new Set(config.excludeFolders);
  const found: string[] = [];
  const root = realpathSync(workspace);
  const names = GLOB_CHARS.test(pattern)
    ? glob(pattern, {
        cwd: base, // The runtime hands this a Dirent although the types say a path.
        exclude: (entry: unknown) =>
          skip.has(
            typeof entry === "string"
              ? (entry.split("/").pop() ?? "")
              : ((entry as { name?: string }).name ?? ""),
          ),
      })
    : [pattern];
  for await (const name of names) {
    const full = resolve(base, name);
    try {
      const real = realpathSync(full);
      if (!statSync(real).isFile()) continue;
      const back = relative(root, real);
      if (!absolute && (isAbsolute(back) || back === ".." || back.startsWith(`..${sep}`))) continue;
      found.push(full);
    } catch {
      // A broken link or a file that vanished is not a log to read.
    }
  }
  return found
    .map((path) => ({ path, mtime: statSync(path).mtimeMs }))
    .toSorted((a, b) => b.mtime - a.mtime || a.path.localeCompare(b.path))
    .map((item) => item.path);
}

/** The last `bytes` bytes of a file as lines (a cut first line is dropped); undefined for a binary file. */
export function tailOf(path: string, bytes: number): { lines: string[]; cut: boolean } | undefined {
  const fd = openSync(path, "r");
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - bytes);
    const buffer = Buffer.alloc(size - start);
    readSync(fd, buffer, 0, buffer.length, start);
    if (buffer.subarray(0, 4096).includes(0)) return undefined;
    const lines = buffer.toString("utf8").split(/\r?\n/u);
    if (start > 0) lines.shift();
    if (lines.at(-1) === "") lines.pop();
    return { lines, cut: start > 0 };
  } finally {
    closeSync(fd);
  }
}

const shortPath = (workspace: string, path: string) =>
  path.startsWith(`${workspace}${sep}`) ? relative(workspace, path) : path;

async function readFiles(source: Source, reading: Reading): Promise<Gathered> {
  const { config, workspace } = reading;
  const all = await filesOf(source, config, workspace);
  const fresh = all.filter(
    (path) => reading.sinceAt === undefined || statSync(path).mtimeMs >= reading.sinceAt,
  );
  const files = fresh.slice(0, config.maxFiles);
  const notes: string[] = [];
  if (all.length === 0) notes.push(`${source.name}: no file matches ${source.target}`);
  else if (fresh.length === 0) notes.push(`${source.name}: no file changed since then`);
  if (fresh.length > files.length)
    notes.push(`${source.name}: ${fresh.length - files.length} older files skipped (maxFiles)`);
  const chunks: Chunk[] = [];
  let budget = config.maxBytes;
  let truncated = false;
  for (const path of files) {
    if (budget <= 0) {
      truncated = true;
      break;
    }
    const read = tailOf(path, budget);
    if (!read) continue;
    budget -= Math.min(budget, statSync(path).size);
    truncated ||= read.cut;
    const label = files.length > 1 ? `${source.name}:${shortPath(workspace, path)}` : source.name;
    chunks.push({ label, style: "plain", lines: read.lines });
  }
  return { chunks, truncated, notes };
}

/** The `log show`, `journalctl`, `docker logs` command a source reads with. */
export function readArgv(
  source: Source,
  config: Configuration,
  sinceAt: number,
  now: number,
): string[] {
  switch (source.kind) {
    case "macos":
      if (process.platform !== "darwin")
        throw new Refusal(`${source.name}: macOS logs exist only on macOS.`);
      return [
        need("log", config),
        "show",
        "--style",
        "compact",
        "--predicate",
        source.target,
        "--last",
        `${Math.max(1, Math.ceil((now - sinceAt) / 60_000))}m`,
      ];
    case "journal":
      return [
        need("journalctl", config),
        "-u",
        source.target,
        "--no-pager",
        "-o",
        "short-iso",
        "--since",
        `@${Math.floor(sinceAt / 1000)}`,
      ];
    default:
      return [
        need(source.kind, config),
        "logs",
        "--timestamps",
        "--since",
        new Date(sinceAt).toISOString(),
        source.target,
      ];
  }
}

/** The command that follows a source as it grows. */
export function followArgv(
  source: Source,
  config: Configuration,
  files: readonly string[],
): string[] {
  const lines = String(config.tailLines);
  switch (source.kind) {
    case "macos":
      if (process.platform !== "darwin")
        throw new Refusal(`${source.name}: macOS logs exist only on macOS.`);
      return [need("log", config), "stream", "--style", "compact", "--predicate", source.target];
    case "journal":
      return [
        need("journalctl", config),
        "-u",
        source.target,
        "-f",
        "--no-pager",
        "-o",
        "short-iso",
        "-n",
        lines,
      ];
    case "file":
      return [need("tail", config), "-F", "-n", lines, "--", ...files];
    default:
      return [
        need(source.kind, config),
        "logs",
        "-f",
        "--timestamps",
        "--tail",
        lines,
        source.target,
      ];
  }
}

export async function gather(source: Source, reading: Reading): Promise<Gathered> {
  if (source.kind === "file") return readFiles(source, reading);
  const { config } = reading;
  const argv = readArgv(
    source,
    config,
    reading.sinceAt ?? sinceOf(config.since, reading.now),
    reading.now,
  );
  const outcome = await exec(argv, {
    cwd: reading.workspace,
    env: cliEnv(config),
    timeoutMs: Math.min(
      config.timeoutSeconds * 1000,
      Math.max(1000, (reading.remainingMs ?? Infinity) - MARGIN_MS),
    ),
    maxBytes: config.maxBytes,
    signal: reading.signal,
  });
  if (outcome.code !== 0 || outcome.timedOut || outcome.aborted) {
    const said = outcome.timedOut
      ? "timed out"
      : outcome.aborted
        ? "was cancelled"
        : `exited ${outcome.code ?? "without a code"}`;
    const first = outcome.stdout.trim().split("\n")[0] ?? "";
    return {
      chunks: [],
      truncated: false,
      notes: [
        `${source.name}: ${source.kind} ${said}${first === "" ? "" : `: ${first.slice(0, 200)}`}`,
      ],
    };
  }
  const lines = outcome.stdout.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return {
    chunks: [{ label: source.name, style: source.kind === "macos" ? "macos" : "plain", lines }],
    truncated: outcome.truncated,
    notes: [],
  };
}
