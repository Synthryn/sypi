/**
 * sypi-fff — native fast file find. One tool `fff`: a fuzzy filename query →
 * ranked repo-relative paths, resolved by a self-contained filesystem walk (no
 * external binaries, no MCP) and a subsequence fuzzy matcher.
 */
import { existsSync, readdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent";
import type { Fg } from "../../core/card.ts";
import {
  genericToolCard,
  type ResultView,
  strArg,
  toolCardRenderers,
} from "../../core/toolcard.ts";

// --- fuzzy scoring -------------------------------------------------------

const SEQUENTIAL_BONUS = 15; // adjacent to the previous matched char
const SEPARATOR_BONUS = 30; // matched char sits right after a path/word boundary
const CAMEL_BONUS = 30; // matched char is an inner camelCase hump
const FIRST_LETTER_BONUS = 15; // matched char is the very first char of the path
const LEADING_LETTER_PENALTY = -5; // per unmatched char before the first match
const MAX_LEADING_LETTER_PENALTY = -15;
const UNMATCHED_LETTER_PENALTY = -1; // per char in the path that went unmatched
const BASENAME_BONUS = 12; // matched char lands in the basename, not a parent dir
const RECURSION_LIMIT = 10; // cap on how deep alternative matches are explored

interface MatchResult {
  matched: boolean;
  score: number;
  matches: number[];
}

function isUpper(ch: string): boolean {
  return ch >= "A" && ch <= "Z";
}

function isLower(ch: string): boolean {
  return ch >= "a" && ch <= "z";
}

function isSeparator(ch: string): boolean {
  return ch === "/" || ch === "\\" || ch === "_" || ch === "-" || ch === "." || ch === " ";
}

function scoreMatches(original: string, matches: readonly number[]): number {
  let score = 100;
  const first = matches[0] ?? 0;
  score += Math.max(LEADING_LETTER_PENALTY * first, MAX_LEADING_LETTER_PENALTY);
  score += UNMATCHED_LETTER_PENALTY * (original.length - matches.length);

  const basenameStart = original.lastIndexOf("/") + 1;
  for (let i = 0; i < matches.length; i += 1) {
    const curr = matches[i];
    if (curr === undefined) continue;
    if (i > 0) {
      const prev = matches[i - 1];
      if (prev !== undefined && curr === prev + 1) score += SEQUENTIAL_BONUS;
    }
    if (curr > 0) {
      const currChar = original[curr] ?? "";
      const neighbor = original[curr - 1] ?? "";
      if (isUpper(currChar) && isLower(neighbor)) score += CAMEL_BONUS;
      if (isSeparator(neighbor)) score += SEPARATOR_BONUS;
    } else {
      score += FIRST_LETTER_BONUS;
    }
    if (curr >= basenameStart) score += BASENAME_BONUS;
  }
  return score;
}

function fuzzyMatchRecursive(
  queryLower: string,
  strLower: string,
  original: string,
  queryIdx: number,
  strIdx: number,
  matchesSoFar: readonly number[],
  recursionCount: number,
): MatchResult {
  if (recursionCount >= RECURSION_LIMIT) return { matched: false, score: 0, matches: [] };

  let qi = queryIdx;
  let si = strIdx;
  const matches: number[] = [...matchesSoFar];
  let best: MatchResult | undefined;

  while (qi < queryLower.length && si < strLower.length) {
    if (queryLower[qi] === strLower[si]) {
      // Explore skipping this occurrence in case a later one scores higher.
      const recursive = fuzzyMatchRecursive(
        queryLower,
        strLower,
        original,
        qi,
        si + 1,
        matches,
        recursionCount + 1,
      );
      if (recursive.matched && (best === undefined || recursive.score > best.score)) {
        best = recursive;
      }
      matches.push(si);
      qi += 1;
    }
    si += 1;
  }

  if (qi === queryLower.length) {
    const straightScore = scoreMatches(original, matches);
    if (best !== undefined && best.score > straightScore) return best;
    return { matched: true, score: straightScore, matches };
  }
  if (best !== undefined) return best;
  return { matched: false, score: 0, matches: [] };
}

/**
 * Score `path` against a fuzzy `query`. Returns `undefined` when the query is
 * not a subsequence of the path; higher is a better match.
 */
export function fuzzyScore(query: string, path: string): number | undefined {
  const result = fuzzyMatchRecursive(query.toLowerCase(), path.toLowerCase(), path, 0, 0, [], 0);
  return result.matched ? result.score : undefined;
}

export interface RankedPath {
  path: string;
  score: number;
}

/**
 * Rank `paths` by fuzzy match against `query`, best first. Ties break toward
 * the shorter path, then lexicographically for determinism. Returns at most
 * `limit` entries; non-matching paths are dropped.
 */
export function rankPaths(query: string, paths: readonly string[], limit: number): RankedPath[] {
  const scored: RankedPath[] = [];
  for (const path of paths) {
    const score = fuzzyScore(query, path);
    if (score !== undefined) scored.push({ path, score });
  }
  const ranked = scored.toSorted((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.path.length !== b.path.length) return a.path.length - b.path.length;
    return a.path.localeCompare(b.path);
  });
  return ranked.slice(0, Math.max(0, limit));
}

// --- directory walk ------------------------------------------------------

export interface DirEntry {
  name: string;
  isDirectory: boolean;
  isSymbolicLink: boolean;
}

export type ReadDir = (dir: string) => DirEntry[];

export interface WalkOptions {
  ignoreDirs?: ReadonlySet<string>;
  maxFiles?: number;
  maxDepth?: number;
  readDir?: ReadDir;
}

interface ResolvedWalkOptions {
  ignoreDirs: ReadonlySet<string>;
  maxFiles: number;
  maxDepth: number;
  readDir: ReadDir;
}

export const DEFAULT_IGNORE_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".pi",
  // build output
  "target",
  ".build",
  "DerivedData",
  // vendored deps
  "Pods",
  "vendor",
  "Carthage",
  // other build caches (already dotdirs, listed for documentation clarity)
  ".gradle",
]);

const DEFAULT_MAX_FILES = 20000;
const DEFAULT_MAX_DEPTH = 40;

function defaultReadDir(dir: string): DirEntry[] {
  return readdirSync(dir, { withFileTypes: true }).map((entry) => ({
    name: entry.name,
    isDirectory: entry.isDirectory(),
    isSymbolicLink: entry.isSymbolicLink(),
  }));
}

function isIgnoredDir(name: string, ignoreDirs: ReadonlySet<string>): boolean {
  return name.startsWith(".") || ignoreDirs.has(name);
}

function collectInto(
  dir: string,
  prefix: string,
  depth: number,
  opts: ResolvedWalkOptions,
  out: string[],
): void {
  if (depth > opts.maxDepth || out.length >= opts.maxFiles) return;
  let entries: DirEntry[];
  try {
    entries = opts.readDir(dir);
  } catch {
    return; // unreadable dir (permissions, race) — skip, don't fail the whole walk
  }
  for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
    if (out.length >= opts.maxFiles) return;
    if (entry.isSymbolicLink) continue; // never follow symlinks — the loop guard
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory) {
      if (isIgnoredDir(entry.name, opts.ignoreDirs)) continue;
      collectInto(join(dir, entry.name), rel, depth + 1, opts, out);
    } else {
      out.push(rel);
    }
  }
}

/**
 * Walk `root` recursively, returning repo-relative file paths (forward-slash
 * separated). Skips heavy/irrelevant dirs and any dotdir, never follows
 * symlinks, and caps by depth and file count.
 */
export function walk(root: string, options: WalkOptions = {}): string[] {
  const opts: ResolvedWalkOptions = {
    ignoreDirs: options.ignoreDirs ?? DEFAULT_IGNORE_DIRS,
    maxFiles: options.maxFiles ?? DEFAULT_MAX_FILES,
    maxDepth: options.maxDepth ?? DEFAULT_MAX_DEPTH,
    readDir: options.readDir ?? defaultReadDir,
  };
  const out: string[] = [];
  collectInto(root, "", 0, opts, out);
  return out;
}

// --- tool ----------------------------------------------------------------

const DEFAULT_LIMIT = 20;

const parameters = Type.Object({
  query: Type.String({
    description: "Fuzzy filename query, e.g. 'usrctl' finds src/user/controller.ts",
  }),
  limit: Type.Optional(
    Type.Number({ description: `Max results to return (default ${DEFAULT_LIMIT})` }),
  ),
  root: Type.Optional(
    Type.String({
      description: "Directory to search (absolute or relative to cwd); defaults to cwd",
    }),
  ),
});

interface FffDetails {
  query: string;
  root: string;
  scanned: number;
  matched: number;
  results: RankedPath[];
}

function fail(message: string): {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

/** Header summary: "N files" (or "0 files" when nothing matched). */
function summarize(view: ResultView, fg: Fg): string {
  if (view.isError) return fg("error", view.text.split("\n")[0]?.trim() || "error");
  if (view.text.startsWith("no files matching")) return fg("success", "0 files");
  const n = view.text.trim() === "" ? 0 : view.text.trim().split("\n").length;
  return fg("success", `${n} ${n === 1 ? "file" : "files"}`);
}

export default function (pi: ExtensionAPI): void {
  pi.registerTool({
    ...toolCardRenderers(
      "fff",
      genericToolCard({ target: (args: unknown) => strArg(args, "query") ?? "", summarize }),
    ),
    name: "fff",
    label: "Fast File Find",
    description:
      "Fuzzy file finder. Give a loose `query` (e.g. 'usrctl') and get back ranked " +
      "repo-relative paths, best match first. Native filesystem walk — skips .git, " +
      "node_modules, build output (dist/build/target), vendored deps " +
      "(Pods/vendor/Carthage) and dotdirs. Optional `limit` and `root`.",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const root =
        params.root === undefined
          ? ctx.cwd
          : isAbsolute(params.root)
            ? params.root
            : join(ctx.cwd, params.root);
      if (!existsSync(root)) return fail(`root does not exist: ${root}`);

      const limit =
        params.limit !== undefined && params.limit > 0 ? Math.floor(params.limit) : DEFAULT_LIMIT;
      const paths = walk(root);
      const results = rankPaths(params.query, paths, limit);
      const text =
        results.length > 0
          ? results.map((r) => r.path).join("\n")
          : `no files matching "${params.query}" (${paths.length} scanned)`;
      return {
        content: [{ type: "text", text }],
        details: {
          query: params.query,
          root,
          scanned: paths.length,
          matched: results.length,
          results,
        } as FffDetails,
      };
    },
  });
}
