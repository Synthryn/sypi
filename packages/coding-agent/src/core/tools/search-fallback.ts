/**
 * Pure-JS file search, used when neither a system nor a vendored fd/rg binary
 * resolves. Slower than the binaries and deliberately so: it exists so search
 * degrades instead of failing, on a platform with no release asset, in a
 * sandbox with no PATH, and in the test suite, which never reaches a network.
 *
 * Semantics track the flags the tools pass: hidden entries are walked,
 * `.gitignore`/`.ignore`/`.fdignore` are honoured cumulatively down the tree,
 * and `.git` is never descended.
 */
import ignore from "ignore";
import type { Dirent } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { minimatch } from "minimatch";

const IGNORE_FILE_NAMES = [".gitignore", ".ignore", ".fdignore"] as const;

/** Bytes sampled from a file's head when deciding whether it is binary. */
const BINARY_SNIFF_BYTES = 8192;

type IgnoreMatcher = ReturnType<typeof ignore>;

export interface WalkEntry {
  /** Absolute path. */
  readonly absolute: string;
  /** Posix path relative to the walk root. */
  readonly relative: string;
  readonly isDirectory: boolean;
}

function toPosixPath(value: string): string {
  return value.split(path.sep).join("/");
}

/**
 * Rewrite one ignore-file line so it applies from the walk root rather than
 * from the directory that declared it, preserving negation and anchoring.
 */
function prefixIgnorePattern(line: string, prefix: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("#") && !trimmed.startsWith("\\#")) return null;

  let pattern = line;
  let negated = false;
  if (pattern.startsWith("!")) {
    negated = true;
    pattern = pattern.slice(1);
  } else if (pattern.startsWith("\\!")) {
    pattern = pattern.slice(1);
  }
  if (pattern.startsWith("/")) pattern = pattern.slice(1);

  const prefixed = prefix ? `${prefix}${pattern}` : pattern;
  return negated ? `!${prefixed}` : prefixed;
}

async function readIgnoreRules(dir: string, relativeDir: string): Promise<string[]> {
  const prefix = relativeDir ? `${relativeDir}/` : "";
  const patterns: string[] = [];
  for (const filename of IGNORE_FILE_NAMES) {
    let content: string;
    try {
      content = await readFile(path.join(dir, filename), "utf-8");
    } catch {
      continue;
    }
    for (const line of content.split(/\r?\n/)) {
      const pattern = prefixIgnorePattern(line, prefix);
      if (pattern !== null) patterns.push(pattern);
    }
  }
  return patterns;
}

function aborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * Depth-first walk of `root`, yielding files and directories that survive the
 * ignore rules in scope. Stops early once `visit` returns false.
 */
async function walk(
  root: string,
  visit: (entry: WalkEntry) => boolean,
  signal: AbortSignal | undefined,
): Promise<void> {
  const matcher: IgnoreMatcher = ignore();
  matcher.add(await readIgnoreRules(root, ""));

  const stack: string[] = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (dir === undefined) break;
    if (aborted(signal)) return;

    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    // Deeper ignore files must be in scope before their siblings are tested,
    // and pushing children in reverse keeps the visit order lexicographic.
    const children: WalkEntry[] = [];
    for (const entry of entries) {
      const absolute = path.join(dir, entry.name);
      const relative = toPosixPath(path.relative(root, absolute));
      if (!relative) continue;
      const isDirectory = entry.isDirectory();
      if (isDirectory && entry.name === ".git") continue;
      children.push({ absolute, relative, isDirectory });
    }
    children.sort((a, b) => (a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0));

    for (const child of children) {
      if (child.isDirectory) matcher.add(await readIgnoreRules(child.absolute, child.relative));
    }
    const descend: string[] = [];
    for (const child of children) {
      if (matcher.ignores(child.isDirectory ? `${child.relative}/` : child.relative)) continue;
      if (!visit(child)) return;
      if (child.isDirectory) descend.push(child.absolute);
    }
    // Reversed, because the LIFO stack pops the last one pushed first.
    stack.push(...descend.toReversed());
  }
}

/**
 * Glob match with fd's `--glob` semantics: a pattern without a separator tests
 * the basename, a pattern with one tests the path relative to the search root
 * and may be anchored anywhere in it.
 */
function globMatches(entry: WalkEntry, pattern: string): boolean {
  const options = { dot: true, nocomment: true } as const;
  if (!pattern.includes("/")) return minimatch(path.basename(entry.relative), pattern, options);
  if (minimatch(entry.relative, pattern, options)) return true;
  if (pattern.startsWith("/")) return minimatch(`/${entry.relative}`, pattern, options);
  if (pattern.startsWith("**/")) return false;
  return minimatch(entry.relative, `**/${pattern}`, options);
}

/** Absolute paths of entries under `root` matching `pattern`, capped at `limit`. */
export async function fallbackGlob(
  pattern: string,
  root: string,
  limit: number,
  signal?: AbortSignal,
): Promise<string[]> {
  const results: string[] = [];
  await walk(
    root,
    (entry) => {
      if (globMatches(entry, pattern)) results.push(entry.absolute);
      return results.length < limit;
    },
    signal,
  );
  return results;
}

export interface FallbackGrepOptions {
  readonly pattern: string;
  readonly root: string;
  readonly glob?: string | undefined;
  readonly ignoreCase?: boolean | undefined;
  readonly literal?: boolean | undefined;
  readonly limit: number;
  readonly signal?: AbortSignal | undefined;
}

export interface FallbackGrepMatch {
  readonly filePath: string;
  readonly lineNumber: number;
  readonly lineText: string;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** Content sniff matching ripgrep's default: a NUL byte near the head means binary. */
function isBinary(content: Buffer): boolean {
  return content.subarray(0, BINARY_SNIFF_BYTES).includes(0);
}

/**
 * Line matches for `pattern` under `root`. Throws when the pattern is not a
 * valid regular expression, so a bad pattern reports itself rather than
 * silently returning nothing.
 */
export async function fallbackGrep(options: FallbackGrepOptions): Promise<FallbackGrepMatch[]> {
  const { pattern, root, glob, ignoreCase, literal, limit, signal } = options;
  const source = literal ? escapeRegExp(pattern) : pattern;
  let regex: RegExp;
  try {
    regex = new RegExp(source, ignoreCase ? "iu" : "u");
  } catch {
    // A pattern rg accepts may still be invalid under the `u` flag.
    regex = new RegExp(source, ignoreCase ? "i" : "");
  }

  const rootStat = await stat(root);
  const files: string[] = [];
  if (rootStat.isDirectory()) {
    await walk(
      root,
      (entry) => {
        if (entry.isDirectory) return true;
        if (glob !== undefined && glob !== "" && !globMatches(entry, glob)) return true;
        files.push(entry.absolute);
        return true;
      },
      signal,
    );
  } else {
    files.push(root);
  }

  const matches: FallbackGrepMatch[] = [];
  for (const file of files) {
    if (aborted(signal) || matches.length >= limit) break;
    let content: Buffer;
    try {
      content = await readFile(file);
    } catch {
      continue;
    }
    if (isBinary(content)) continue;
    const lines = content.toString("utf-8").split(/\r?\n/);
    for (let index = 0; index < lines.length; index++) {
      const lineText = lines[index] ?? "";
      if (!regex.test(lineText)) continue;
      matches.push({ filePath: file, lineNumber: index + 1, lineText });
      if (matches.length >= limit) break;
    }
  }
  return matches;
}
