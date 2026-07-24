/**
 * Deterministic `file:line` staleness catcher: after edits shift line numbers,
 * a citation the model wrote may no longer point at a real line. Scans text
 * for citations, resolves each path inside the project, reads the file, and
 * flags ones that are missing or cite a line past EOF. No LLM involved.
 */
import { basename, isAbsolute, resolve, sep } from "node:path";
import { readFileSync, statSync } from "node:fs";

export interface Citation {
  path: string; // as written (project-relative or absolute)
  line: number; // 1-based
}

export type CitationProblem =
  | { citation: Citation; kind: "missing" }
  | { citation: Citation; kind: "out-of-range"; lineCount: number };

/** A file's existence and line count, for citation checking (injectable for tests). */
export type FileProbe = (absPath: string) => { exists: boolean; lineCount: number };

/**
 * Match `path:line` (optionally `:col`) where path ends in a known source/doc
 * extension. The lookbehind rejects mid-path/mid-URL starts (`//`, `:`, `@`),
 * so `https://host/a.js:10` never matches; the extension allowlist rejects
 * domains, clock times (`9:45`), and version numbers (`1.2:3`).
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

/** Extract distinct `path:line` citations from `text`, in first-seen order. */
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

/** Resolve `path` to an absolute path inside `root`, or `undefined` if it points outside. */
function resolveInProject(path: string, root: string): string | undefined {
  const base = resolve(root);
  const abs = isAbsolute(path) ? resolve(path) : resolve(base, path);
  if (abs !== base && !abs.startsWith(base + sep)) return undefined;
  return abs;
}

/**
 * Extra scopes a citation may resolve against beyond the session cwd: every
 * known gate root, plus a basename match against the changed files.
 */
export interface CitationScope {
  roots?: readonly string[]; // absolute gate roots to also resolve against
  changedFiles?: readonly string[]; // matched by basename against bare citations
}

/**
 * Every distinct absolute candidate a citation could refer to. `inProject` is
 * true when at least one candidate resolved inside a known scope.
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

/** Default disk probe. A file over the byte ceiling reports an infinite line count. */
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
 * ones. If any candidate exists on disk the citation is valid. Each distinct
 * file is probed at most once, capped at `MAX_PROBE_FILES`.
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
      // Only flag missing if we checked every candidate; a hit probe cap could hide a real file.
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
