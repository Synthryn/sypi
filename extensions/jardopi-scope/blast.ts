/**
 * jardopi-scope/blast — deterministic, zero-LLM blast-radius accounting for a
 * single pending tool call. Pure functions only: given a tool name and its raw
 * input, work out which files it touches, roughly how many lines it changes, and
 * whether any of those files sit in a sensitive area (auth / db / config /
 * secrets). `overBudget` turns that into the file-count + diff-size gate; the
 * apply_patch envelope is parsed with a tiny local scanner (L1 forbids importing
 * jardopi-applypatch).
 */
import { isAbsolute, join, relative } from "node:path";

/** A pending call's estimated blast radius. */
export interface Blast {
  /** Repo-root-relative paths the call touches (for display / scope compare). */
  files: string[];
  /** Absolute paths the call touches. */
  abs: string[];
  /** Estimated changed lines (added/written/patched). Best-effort, never negative. */
  lines: number;
  /** Sensitive categories any touched file falls into. */
  categories: string[];
  /** The touched files that matched a sensitive category. */
  sensitiveFiles: string[];
}

function strField(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return typeof value === "string" ? value : undefined;
}

function strArrayField(input: Record<string, unknown>, key: string): string[] {
  const value = input[key];
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

/** Non-empty line count of a block of text (0 for empty/whitespace). */
function lineCount(text: string): number {
  if (text === "") return 0;
  return text.split("\n").length;
}

/** File section paths in an apply_patch envelope (Add/Update/Delete File: X). */
function patchFiles(patch: string): string[] {
  const out: string[] = [];
  for (const line of patch.split("\n")) {
    for (const prefix of ["*** Add File: ", "*** Update File: ", "*** Delete File: "]) {
      if (line.startsWith(prefix)) {
        const path = line.slice(prefix.length).trim();
        if (path !== "") out.push(path);
      }
    }
  }
  return out;
}

/** Added + removed body lines in an apply_patch envelope. */
function patchLines(patch: string): number {
  let count = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("***") || line.startsWith("@@")) continue;
    if (line.startsWith("+") || line.startsWith("-")) count += 1;
  }
  return count;
}

/**
 * The (possibly-relative) file paths a mutating tool call touches, as written in
 * its input. Covers the four edit surfaces jardopi exposes: `edit`/`write`
 * (single `path`), `ast_edit` (`op:apply` over `paths`), and `apply_patch`
 * (a parsed envelope). Anything else touches no files.
 */
export function touchedPaths(toolName: string, input: Record<string, unknown>): string[] {
  if (toolName === "edit" || toolName === "write") {
    const path = strField(input, "path");
    return path !== undefined ? [path] : [];
  }
  if (toolName === "ast_edit") {
    if (input["op"] !== "apply") return [];
    return strArrayField(input, "paths");
  }
  if (toolName === "apply_patch") {
    const patch = strField(input, "patch");
    return patch !== undefined ? patchFiles(patch) : [];
  }
  return [];
}

/** Estimated changed-line count for a mutating call (added/written/patched). */
export function estimateLines(toolName: string, input: Record<string, unknown>): number {
  if (toolName === "edit") return lineCount(strField(input, "text") ?? "");
  if (toolName === "write")
    return lineCount(strField(input, "content") ?? strField(input, "text") ?? "");
  if (toolName === "apply_patch") {
    const patch = strField(input, "patch");
    return patch !== undefined ? patchLines(patch) : 0;
  }
  // ast_edit is structural — no reliable pre-execution line count; rely on the
  // file-count budget instead.
  return 0;
}

/** Sensitive-area classifier: category → matcher on a repo-relative path. */
const SENSITIVE: ReadonlyArray<readonly [string, RegExp]> = [
  [
    "auth",
    /(^|\/)(auth|login|session|oauth|token|password|passwd|credential|permission|acl|rbac)/i,
  ],
  ["db", /(^|\/)(db|database|schema|migrations?|models?|repository|dao|prisma|drizzle)|\.sql$/i],
  [
    "config",
    /(^|\/)(config|settings|tsconfig|package\.json|Dockerfile|\.env)|\.(ya?ml|toml|ini)$/i,
  ],
  ["secrets", /(secret|\.pem$|\.key$|\.p12$|id_rsa|credentials)/i],
];

/** Which sensitive categories a repo-relative path falls into (deduped, ordered). */
export function classifySensitive(relPath: string): string[] {
  const out: string[] = [];
  for (const [category, matcher] of SENSITIVE) {
    if (matcher.test(relPath)) out.push(category);
  }
  return out;
}

/** Resolve a possibly-relative tool path against cwd. */
function absPath(file: string, cwd: string): string {
  return isAbsolute(file) ? file : join(cwd, file);
}

/**
 * Compute the blast radius of a pending call. `cwd` resolves the input paths to
 * absolute; `root` (the repo/tasks root) is what relative display + sensitivity
 * are keyed on.
 */
export function computeBlast(
  toolName: string,
  input: Record<string, unknown>,
  cwd: string,
  root: string,
): Blast {
  const raw = touchedPaths(toolName, input);
  const abs = raw.map((p) => absPath(p, cwd));
  const files = abs.map((p) => relative(root, p) || p);
  const categories = new Set<string>();
  const sensitiveFiles: string[] = [];
  for (const rel of files) {
    const hits = classifySensitive(rel);
    if (hits.length > 0) {
      sensitiveFiles.push(rel);
      for (const h of hits) categories.add(h);
    }
  }
  return {
    files,
    abs,
    lines: estimateLines(toolName, input),
    categories: [...categories],
    sensitiveFiles,
  };
}

/** True when a batch trips the file-count OR diff-size budget. */
export function overBudget(blast: Blast, maxFiles: number, maxLines: number): boolean {
  return blast.files.length > maxFiles || blast.lines > maxLines;
}

/**
 * Stable id for a batch, so a repeat of the exact same file set is recognised
 * (the acknowledge-then-proceed escape): the model sees the preview once, then a
 * deliberate retry of the same change is let through. Keyed on the file set (not
 * the line estimate, which can wobble between attempts).
 */
export function blastFingerprint(blast: Blast): string {
  return blast.abs.toSorted().join("|");
}

/** One-line human/model preview: "N files, ~M lines[, touches auth/db]". */
export function renderBlast(blast: Blast): string {
  const fileWord = blast.files.length === 1 ? "file" : "files";
  const parts = [`${blast.files.length} ${fileWord}`, `~${blast.lines} lines`];
  if (blast.categories.length > 0) parts.push(`touches ${blast.categories.join("/")}`);
  return parts.join(", ");
}
