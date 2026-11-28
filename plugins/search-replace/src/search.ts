import { execFile } from "node:child_process";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Configuration } from "./config.ts";
import {
  compileGlob,
  covers,
  globList,
  ignored,
  parseIgnore,
  type Glob,
  type Rules,
} from "./glob.ts";

/** What a person or the model asks for. */
export interface Query {
  readonly pattern: string;
  readonly regex: boolean;
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly include: string;
  readonly exclude: string;
}
export interface Hit {
  /** 1-based. */
  readonly line: number;
  readonly text: string;
  /** Character ranges of the matches in `text`. */
  readonly ranges: readonly (readonly [number, number])[];
}
export interface FileHits {
  readonly path: string;
  readonly count: number;
  readonly hits: readonly Hit[];
  /** More matches than `maxMatchesPerFile` were left out. */
  readonly capped: boolean;
}
export interface Found {
  readonly files: readonly FileHits[];
  readonly matches: number;
  readonly searched: number;
  /** Set when the search stopped early, and why. */
  readonly stopped: string | undefined;
  readonly engine: "ripgrep" | "builtin";
}

/** A request the person can fix: shown as is. */
export class Refusal extends Error {}

export const MAX_PATTERN = 500;

export function compile(query: Query): RegExp {
  if (query.pattern === "") throw new Refusal("Type something to search for.");
  if (query.pattern.length > MAX_PATTERN)
    throw new Refusal(`The search text is longer than ${MAX_PATTERN} characters.`);
  const body = query.regex ? query.pattern : query.pattern.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  try {
    return new RegExp(
      query.wholeWord ? `\\b(?:${body})\\b` : body,
      query.caseSensitive ? "g" : "gi",
    );
  } catch (error) {
    throw new Refusal(`Not a valid regular expression: ${String(error).slice(0, 160)}`);
  }
}

/** The matches of one line as character ranges; an empty match is not one. */
export function rangesOf(re: RegExp, line: string, most = Infinity): [number, number][] {
  const out: [number, number][] = [];
  re.lastIndex = 0;
  for (let m = re.exec(line); m && out.length < most; m = re.exec(line)) {
    if (m[0] === "") re.lastIndex++;
    else out.push([m.index, m.index + m[0].length]);
  }
  return out;
}

const decode = (buffer: Buffer): string | undefined =>
  buffer.subarray(0, 8000).includes(0) ? undefined : buffer.toString("utf8");

/** Lines without their line ending; a `\r\n` file does not leak `\r` into a match. */
export const linesOf = (text: string): string[] =>
  text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));

export function searchText(re: RegExp, text: string, config: Configuration) {
  const hits: Hit[] = [];
  let count = 0;
  let capped = false;
  const lines = linesOf(text);
  for (let i = 0; i < lines.length && !capped; i++) {
    const line = lines[i] as string;
    if (line.length > config.maxLineChars) continue;
    const ranges = rangesOf(re, line, config.maxMatchesPerFile - count + 1);
    if (ranges.length === 0) continue;
    capped = count + ranges.length > config.maxMatchesPerFile;
    const kept = capped ? ranges.slice(0, config.maxMatchesPerFile - count) : ranges;
    count += kept.length;
    hits.push({ line: i + 1, text: line, ranges: kept });
  }
  return { count, hits, capped };
}

let ripgrep: Promise<boolean> | undefined;
function hasRipgrep() {
  if (!ripgrep) {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    execFile("rg", ["--version"], { timeout: 5000 }, (error) => resolve(error === null));
    ripgrep = promise;
  }
  return ripgrep;
}

/** Files ripgrep says may match; ripgrep's own syntax differs a little, so these are only candidates. */
async function ripgrepFiles(
  workspace: string,
  re: RegExp,
  config: Configuration,
  deadline: number,
): Promise<string[] | undefined> {
  const args = ["--files-with-matches", "--null", "--no-messages", "--no-require-git", "--crlf"];
  args.push("--max-filesize", `${config.maxFileKiB}K`);
  if (!re.ignoreCase) args.push("--case-sensitive");
  else args.push("--ignore-case");
  if (config.includeHidden) args.push("--hidden");
  if (!config.respectGitignore) args.push("--no-ignore");
  for (const name of config.ignore) args.push("--glob", `!${name}`);
  args.push("--regexp", re.source, "--", ".");
  const { promise, resolve } = Promise.withResolvers<string[] | undefined>();
  execFile(
    "rg",
    args,
    {
      cwd: workspace,
      maxBuffer: 32 * 1024 * 1024,
      timeout: Math.max(1000, deadline - Date.now()),
      encoding: "utf8",
    },
    (error, stdout) => {
      const code = (error as { code?: unknown } | null)?.code;
      const list = stdout
        .split("\0")
        .filter((path) => path !== "")
        .map((path) => path.replace(/^\.\//u, ""));
      // 1: nothing matched. 2 with output: some files could not be read. 2 without: rg refused the pattern.
      resolve(error === null || code === 1 || (code === 2 && list.length > 0) ? list : undefined);
    },
  );
  return promise;
}

/** Every file below the workspace that .gitignore, `ignore` and hidden-file rules let through. */
async function* walk(
  workspace: string,
  config: Configuration,
  exclude: readonly Glob[],
  seen: { entries: number },
): AsyncGenerator<string> {
  const names = config.ignore.flatMap((name) => compileGlob(name) ?? []);
  async function* inside(dir: string, rules: readonly Rules[]): AsyncGenerator<string> {
    let entries;
    try {
      entries = await readdir(join(workspace, dir), { withFileTypes: true });
    } catch {
      return;
    }
    let here = rules;
    if (config.respectGitignore && entries.some((e) => e.name === ".gitignore" && e.isFile()))
      try {
        const text = await readFile(join(workspace, dir, ".gitignore"), "utf8");
        here = [...rules, { base: dir, globs: parseIgnore(text) }];
      } catch {
        // unreadable: nothing to apply
      }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (++seen.entries > config.maxEntries) return;
      const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
      const isDir = entry.isDirectory();
      if (!isDir && !entry.isFile()) continue;
      if (!config.includeHidden && entry.name.startsWith(".")) continue;
      if (names.some((glob) => glob.regex.test(entry.name))) continue;
      if (config.respectGitignore && ignored(here, path, isDir)) continue;
      if (exclude.some((glob) => covers(glob, path))) continue;
      if (isDir) yield* inside(path, here);
      else yield path;
    }
  }
  yield* inside("", []);
}

/** Searches the workspace; the first `maxMatches` matches, files in path order. */
export async function search(
  workspace: string,
  query: Query,
  config: Configuration,
  clock: () => number = Date.now,
): Promise<Found> {
  const re = compile(query);
  const include = globList(query.include);
  const exclude = globList(query.exclude);
  const deadline = clock() + config.timeoutSeconds * 1000;
  const wanted = (path: string) =>
    (include.length === 0 || include.some((glob) => covers(glob, path))) &&
    !exclude.some((glob) => covers(glob, path)) &&
    !config.ignore.some((name) => path.split("/").includes(name));

  let engine: Found["engine"] = "builtin";
  let listed: string[] | undefined;
  if (config.engine !== "builtin") {
    if (await hasRipgrep()) {
      listed = await ripgrepFiles(workspace, re, config, deadline);
      if (listed) engine = "ripgrep";
    } else if (config.engine === "ripgrep")
      throw new Refusal("ripgrep is not installed: set engine to auto or builtin.");
  }
  const seen = { entries: 0 };
  const paths = listed ? listed.filter(wanted) : walk(workspace, config, exclude, seen);

  const files: FileHits[] = [];
  let matches = 0;
  let searched = 0;
  let stopped: string | undefined;
  for await (const path of paths) {
    if (clock() > deadline) {
      stopped = `the search took longer than ${config.timeoutSeconds} seconds`;
      break;
    }
    if (!listed && !wanted(path)) continue;
    let text: string | undefined;
    try {
      const absolute = join(workspace, path);
      const info = await lstat(absolute);
      if (!info.isFile() || info.size > config.maxFileKiB * 1024) continue;
      text = decode(await readFile(absolute));
    } catch {
      continue;
    }
    if (text === undefined) continue;
    searched++;
    const found = searchText(re, text, config);
    if (found.count === 0) continue;
    files.push({ path, ...found });
    matches += found.count;
    if (matches >= config.maxMatches) {
      stopped = `the first ${config.maxMatches} matches are shown`;
      break;
    }
  }
  if (!stopped && seen.entries > config.maxEntries)
    stopped = `only the first ${config.maxEntries} files and folders were looked at`;
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, matches, searched, stopped, engine };
}
