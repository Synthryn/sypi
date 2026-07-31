/**
 * The truncation spill store. A genuinely oversized truncated original is
 * written verbatim to sypi's global toolresult state dir (never the user
 * repo), and the truncation note names that path so the model greps it or
 * reads a line range instead of losing it. Filename is a content hash
 * (idempotent, self-deduping, cache-safe). Best-effort: a failed write yields
 * a note without a path, never a thrown result.
 */
import { createHash } from "node:crypto";
import {
  lstatSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { stateDir } from "../../core/paths.ts";

/**
 * Only an original at least this large spills to disk. Below it the head+tail a
 * truncation already keeps is most of the output, and re-running the command with
 * a narrower range is cheaper than a file round-trip.
 */
export const SPILL_MIN_CHARS = 20_000;

/** Spills hold raw (possibly secret-bearing) output; don't retain them forever. */
export const SPILL_TTL_MS = 24 * 60 * 60 * 1000;
const PRUNE_THROTTLE_MS = 5 * 60 * 1000;
let lastPruneMs: number | undefined;

/** Evict spill files older than the TTL. A real root and `lstat` entries keep
 * symlinks outside deletion authority. Throttled; errors are ignored. */
export function pruneSpills(nowMs: number = Date.now()): void {
  if (!Number.isFinite(nowMs)) return;
  if (
    lastPruneMs !== undefined &&
    nowMs >= lastPruneMs &&
    nowMs - lastPruneMs < PRUNE_THROTTLE_MS
  ) {
    return;
  }
  let dir: string;
  let names: string[];
  try {
    const requestedDir = stateDir("toolresult");
    if (!lstatSync(requestedDir).isDirectory()) return;
    dir = realpathSync(requestedDir);
    if (!lstatSync(dir).isDirectory()) return;
    names = readdirSync(dir);
  } catch {
    return;
  }
  lastPruneMs = nowMs;
  const cutoff = nowMs - SPILL_TTL_MS;
  for (const name of names) {
    if (!name.endsWith(".txt")) continue;
    const path = join(dir, name);
    try {
      const stat = lstatSync(path);
      if (!stat.isFile()) continue;
      const realPath = realpathSync(path);
      if (dirname(realPath) !== dir) continue;
      if (stat.mtimeMs < cutoff) unlinkSync(realPath);
    } catch {
      // vanished / unreadable, skip
    }
  }
}

/** Reset the prune throttle so a test's first spill sweeps the temp home. */
export function resetSpillThrottle(): void {
  lastPruneMs = undefined;
}

/**
 * Write `original` verbatim to the spill store and return its absolute path, or
 * `undefined` when the write fails (the caller then omits the path from its
 * note). Written to a temp name and renamed, so a reader never sees a torn file.
 */
export function spillOriginal(original: string): string | undefined {
  try {
    pruneSpills();
    const id = createHash("sha256").update(original).digest("hex").slice(0, 12);
    const path = join(stateDir("toolresult"), `${id}.txt`);
    const tmp = `${path}.${process.pid}.tmp`;
    // Spills hold raw tool output, which may carry secrets — owner-only.
    writeFileSync(tmp, original, { mode: 0o600 });
    renameSync(tmp, path);
    return path;
  } catch {
    return undefined;
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function countLines(text: string): number {
  return text.split("\n").length;
}

/**
 * The path a tool that streams through the host's output accumulator already
 * wrote its full output to, and named in the text we are about to condense.
 * Bash is the one that does this today.
 */
const HOST_SPILL_PATH = /\bFull output: (\S+?)\]/;

/**
 * Reuse the host's own spill file when the result already names one. Writing a
 * second copy of bytes the host has already persisted doubles the disk cost and
 * gives the model two paths to the same output.
 */
export function existingSpillPath(original: string): string | undefined {
  return HOST_SPILL_PATH.exec(original)?.[1];
}

/**
 * Return an exact ranged-read selector only when a condenser kept an unbroken
 * head and tail. Summaries and surfaced error lines are deliberately excluded:
 * claiming one contiguous gap there could make the recovery instruction lie.
 */
function recoverySelector(original: string, condensed: string, path: string): string | undefined {
  const originalLines = original.split("\n");
  const condensedLines = condensed.split("\n");
  const marker = condensedLines.findIndex((line) => /^… \d+ lines elided …$/.test(line));
  if (marker < 1) return undefined;
  const markerLine = condensedLines[marker];
  if (markerLine === undefined) return undefined;
  const removed = /^… (\d+) lines elided …$/.exec(markerLine)?.[1];
  if (removed === undefined) return undefined;
  const missing = Number(removed);
  const head = condensedLines.slice(0, marker);
  const tail = condensedLines.slice(marker + 1);
  if (
    head.some((line, index) => originalLines[index] !== line) ||
    tail.some(
      (line, index) => originalLines[originalLines.length - tail.length + index] !== line,
    ) ||
    originalLines.length !== head.length + missing + tail.length
  ) {
    return undefined;
  }
  return `re-read needed range: ${path}:${head.length + 1}-${head.length + missing}`;
}

/**
 * The one-line note appended to a truncated result: what was dropped, how much
 * survived, and where the rest is. A genuinely oversized original spills first so
 * the note can name a real path; anything smaller points back at the command.
 */
export function truncationNote(
  original: string,
  condensed: string,
  notes: readonly string[],
): string {
  const what = notes.length === 0 ? "output truncated" : notes.join("; ");
  const kept =
    `kept ${countLines(condensed)} of ${countLines(original)} lines, ` +
    `${formatBytes(Buffer.byteLength(condensed))} of ${formatBytes(Buffer.byteLength(original))}`;
  const path =
    existingSpillPath(original) ??
    (original.length >= SPILL_MIN_CHARS ? spillOriginal(original) : undefined);
  const how =
    path === undefined
      ? "re-run with a narrower range or filter to see the rest"
      : `${recoverySelector(original, condensed, path) ?? `full output: ${path} - grep it or read a line range from that file`}`;
  return `[sypi: ${what} - ${kept} - ${how}]`;
}

/** The distinctive stats clause every {@link truncationNote} carries. */
const TRUNCATION_NOTE = /\[sypi: [^\n]* - kept \d+ of \d+ lines, /;

/**
 * Whether `text` already carries a sypi truncation note from a prior pass.
 * The condense pass consults this to refuse re-truncating an already-truncated
 * result, so the pass stays idempotent and its output stable.
 */
export function hasTruncationNote(text: string): boolean {
  return TRUNCATION_NOTE.test(text);
}
