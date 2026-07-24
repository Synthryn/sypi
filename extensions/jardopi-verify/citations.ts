/**
 * jardopi-verify/citations: deterministic `file:line` staleness catcher.
 *
 * After edits shift line numbers, a `path:line` reference the model wrote in a
 * prior/current message may no longer point at a real line. This module answers
 * that with no LLM: scan text for citations, resolve each path INSIDE the
 * project (out-of-cwd paths are ignored; we only vouch for this repo), read the
 * file, and flag the ones that are missing or cite a line past EOF.
 *
 * Deliberately narrow to stay low-noise: a citation must carry a recognizable
 * source/doc extension, so URLs (`site.com:8080`), clock times (`9:45`) and
 * version numbers (`1.2:3`) never register. Leading-slash absolute paths are
 * skipped too; the project-relative `file:line` convention is what the model
 * (and this repo's tooling) actually emits.
 */
import { basename, isAbsolute, resolve, sep } from "node:path";
import { readFileSync, statSync } from "node:fs";

export interface Citation {
  /** The path exactly as written (project-relative or absolute). */
  path: string;
  /** The cited 1-based line number. */
  line: number;
}

export type CitationProblem =
  | { citation: Citation; kind: "missing" }
  | { citation: Citation; kind: "out-of-range"; lineCount: number };

/** A file's existence and line count, for citation checking (injectable for tests). */
export type FileProbe = (absPath: string) => { exists: boolean; lineCount: number };

/**
 * Match a `path:line` (optionally `:col`) where the path ends in a known
 * source/doc extension. The leading negative lookbehind rejects a start that
 * sits mid-path/mid-URL (`//`, `:`, `@`), so `https://host/a.js:10` and email
 * locals never match; the extension allowlist rejects domains, times, versions.
 */
const CITATION_RE =
  /(?<![\w./:@-])((?:[\w.-]+\/)*[\w.-]+\.(?:tsx?|mts|cts|jsx?|mjs|cjs|json|mdx?|py|go|rs|java|rb|c|h|cc|cpp|hpp|cs|txt|toml|ya?ml|sh|bash|css|scss|less|html?|sql)):(\d{1,6})(?::\d{1,6})?/gi;

/** Hard cap on citations parsed from one text: bounds a pathological message. */
const MAX_CITATIONS = 200;
/** Byte ceiling above which a file's lines are not counted (treated as all in-range). */
const MAX_PROBE_BYTES = 5_000_000;
/** Distinct files probed per scan: bounds filesystem reads. */
const MAX_PROBE_FILES = 25;
/** Stale citations listed before the tail collapses into a count. */
const MAX_LISTED = 12;

/**
 * Extract distinct `path:line` citations from `text`, in first-seen order.
 * A `path:line:col` form keeps the line and drops the column. Line 0 and
 * malformed numbers are skipped.
 */
export function extractCitations(text: string): Citation[] {
  const out: Citation[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(CITATION_RE)) {
    const path = match[1];
    const lineText = match[2];
    if (path === undefined || lineText === undefined) continue;
    const line = Number.parseInt(lineText, 10);
    if (!Number.isFinite(line) || line < 1) continue;
    const key = `${path}:${line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path, line });
    if (out.length >= MAX_CITATIONS) break;
  }
  return out;
}

/**
 * Resolve `path` to an absolute path INSIDE `root`, or `undefined` when it points
 * outside (absolute elsewhere, or escaping via `..`). We only vouch for files
 * under a known root; anything else is out of scope, not stale.
 */
function resolveInProject(path: string, root: string): string | undefined {
  const base = resolve(root);
  const abs = isAbsolute(path) ? resolve(path) : resolve(base, path);
  if (abs !== base && !abs.startsWith(base + sep)) return undefined;
  return abs;
}

/**
 * Extra scopes a citation may resolve against beyond the session cwd (T-389):
 * every known gate root, plus a basename match against the changed files. A file
 * that lives in a sub-repo but is cited by a bare basename resolves via one of
 * these, so it is never falsely reported missing.
 */
export interface CitationScope {
  /** Known gate roots (absolute) to also resolve project-relative citations against. */
  roots?: readonly string[];
  /** Absolute paths of changed files, matched by basename against bare citations. */
  changedFiles?: readonly string[];
}

/**
 * Every distinct absolute candidate a citation could refer to: as-given under
 * `cwd`, under each extra root, and any changed file sharing its basename. The
 * `inProject` flag is true when at least one candidate resolved inside a known
 * scope (so an out-of-project citation is skipped, never probed).
 */
function candidatesFor(
  path: string,
  cwd: string,
  scope: CitationScope,
): { inProject: boolean; paths: string[] } {
  const paths = new Set<string>();
  const primary = resolveInProject(path, cwd);
  if (primary !== undefined) paths.add(primary);
  for (const root of scope.roots ?? []) {
    const inRoot = resolveInProject(path, root);
    if (inRoot !== undefined) paths.add(inRoot);
  }
  const base = basename(path);
  for (const changed of scope.changedFiles ?? []) {
    if (basename(changed) === base) paths.add(resolve(changed));
  }
  return { inProject: paths.size > 0, paths: [...paths] };
}

/**
 * The default disk probe: a missing/unreadable path or non-file reads as absent;
 * a file over the byte ceiling reports an effectively-infinite line count (so it
 * is never flagged out-of-range; existence is still verified, cost stays bounded).
 */
export function probeFileOnDisk(absPath: string): { exists: boolean; lineCount: number } {
  let size: number;
  try {
    const stat = statSync(absPath);
    if (!stat.isFile()) return { exists: false, lineCount: 0 };
    size = stat.size;
  } catch {
    return { exists: false, lineCount: 0 };
  }
  if (size > MAX_PROBE_BYTES) return { exists: true, lineCount: Number.MAX_SAFE_INTEGER };
  try {
    return { exists: true, lineCount: readFileSync(absPath, "utf8").split("\n").length };
  } catch {
    return { exists: false, lineCount: 0 };
  }
}

/**
 * Check each citation against the filesystem via `probe`, returning the stale
 * ones. A citation is resolved against the session cwd, each known gate root,
 * and by basename against the changed files (T-389): if ANY candidate exists on
 * disk the citation is valid. Each distinct file is probed at most once, and no
 * more than `MAX_PROBE_FILES` files are read; citations resolving outside every
 * known scope are skipped, never probed.
 */
export function checkCitations(
  citations: readonly Citation[],
  cwd: string,
  probe: FileProbe,
  scope: CitationScope = {},
): CitationProblem[] {
  const problems: CitationProblem[] = [];
  const probed = new Map<string, { exists: boolean; lineCount: number }>();
  for (const citation of citations) {
    const { inProject, paths } = candidatesFor(citation.path, cwd, scope);
    if (!inProject) continue;

    let maxLines = -1;
    let capped = false;
    for (const abs of paths) {
      let info = probed.get(abs);
      if (info === undefined) {
        if (probed.size >= MAX_PROBE_FILES) {
          capped = true;
          continue;
        }
        info = probe(abs);
        probed.set(abs, info);
      }
      if (info.exists) maxLines = Math.max(maxLines, info.lineCount);
    }

    if (maxLines < 0) {
      // No candidate exists. A probe cap we hit could hide a real file, so only
      // flag missing when we actually got to check every candidate.
      if (!capped) problems.push({ citation, kind: "missing" });
    } else if (citation.line > maxLines) {
      problems.push({ citation, kind: "out-of-range", lineCount: maxLines });
    }
  }
  return problems;
}

export function buildCitationNudge(problems: readonly CitationProblem[]): string {
  const lines = [
    `citation check: ${problems.length} file:line reference(s) may be stale after your edits — re-check before relying on them:`,
  ];
  for (const problem of problems.slice(0, MAX_LISTED)) {
    const where = `${problem.citation.path}:${problem.citation.line}`;
    lines.push(
      problem.kind === "missing"
        ? `  ${where} — file not found`
        : `  ${where} — file has only ${problem.lineCount} line(s) (line out of range)`,
    );
  }
  if (problems.length > MAX_LISTED) lines.push(`  …${problems.length - MAX_LISTED} more`);
  return lines.join("\n");
}
