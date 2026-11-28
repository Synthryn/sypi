import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import type { Configuration } from "./config.ts";
import { parseDotenv, type Parsed } from "./dotenv.ts";
import { looksSecret, mask, matcher } from "./secrets.ts";

export const KINDS = [
  "missing",
  "extra",
  "empty",
  "duplicate",
  "malformed",
  "secret",
  "tracked",
] as const;
export type Kind = (typeof KINDS)[number];

export interface Issue {
  readonly kind: Kind;
  /** Empty for a file-level finding. */
  readonly key: string;
  /** 1-based; 0 for a key the file lacks. */
  readonly line: number;
  /** Words only: what is wrong, never a value or a line of the file. */
  readonly note: string;
  /** The key's value as the `reveal` setting allows; empty when the issue has none. */
  readonly masked: string;
}
export interface KeyInfo {
  readonly key: string;
  readonly line: number;
  readonly masked: string;
}
export interface FileReport {
  /** Relative to the workspace, with `/`. */
  readonly path: string;
  readonly template: boolean;
  /** The template this file is compared with. */
  readonly templatePath: string | undefined;
  /** False for a file the folder lacks: its template says what it would hold. */
  readonly exists: boolean;
  readonly tracked: boolean;
  /** Each key once, in file order. */
  readonly keys: readonly KeyInfo[];
  readonly issues: readonly Issue[];
  /** The template's keys this file lacks, in the template's order. */
  readonly missing: readonly string[];
  /** Why the file was not read, when it was not. */
  readonly skipped: string | undefined;
}
export interface Scan {
  readonly files: readonly FileReport[];
  /** Whether the workspace is a git repository: without one nothing counts as committed. */
  readonly git: boolean;
  readonly capped: boolean;
}

export const isEnvName = (name: string) => name === ".env" || name.startsWith(".env.");
export const isTemplate = (name: string, suffixes: readonly string[]) =>
  isEnvName(name) && suffixes.some((suffix) => name.endsWith(`.${suffix}`));

/** The template for an env file: `<name>.<suffix>` first, then `.env.<suffix>`. */
export function pairedTemplate(
  name: string,
  names: ReadonlySet<string>,
  suffixes: readonly string[],
): string | undefined {
  for (const base of [name, ".env"])
    for (const suffix of suffixes) if (names.has(`${base}.${suffix}`)) return `${base}.${suffix}`;
  return undefined;
}

/** Env file paths git tracks, or undefined outside a repository. */
function tracked(workspace: string): Set<string> | undefined {
  try {
    const out = execFileSync(
      "git",
      ["-c", "core.quotepath=off", "ls-files", "-z", "--", ":(glob)**/.env", ":(glob)**/.env.*"],
      {
        cwd: workspace,
        timeout: 5000,
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      },
    );
    return new Set(out.toString("utf8").split("\0").filter(Boolean));
  } catch {
    return undefined;
  }
}

/** Env-looking files under the workspace, git-ignored ones included: a plain walk, never through links. */
function walk(workspace: string, config: Configuration): { paths: string[]; capped: boolean } {
  const ignored = matcher(config.ignore);
  const paths: string[] = [];
  let seen = 0;
  let capped = false;
  const visit = (dir: string, depth: number) => {
    let entries;
    try {
      entries = readdirSync(join(workspace, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
      if (++seen > config.maxEntries || paths.length >= config.maxFiles) {
        capped = true;
        return;
      }
      if (ignored(entry.name)) continue;
      const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (depth < config.maxDepth) visit(path, depth + 1);
      } else if (entry.isFile() && isEnvName(entry.name)) paths.push(path);
    }
  };
  visit("", 0);
  return { paths, capped };
}

interface Loaded {
  readonly parsed: Parsed;
  readonly skipped: string | undefined;
}
function load(workspace: string, path: string, config: Configuration): Loaded {
  const empty = { entries: [], problems: [] };
  try {
    const size = statSync(join(workspace, path)).size;
    if (size > config.maxFileKiB * 1024)
      return { parsed: empty, skipped: `larger than ${config.maxFileKiB} KiB (a setting)` };
    const bytes = readFileSync(join(workspace, path));
    if (bytes.includes(0)) return { parsed: empty, skipped: "not a text file" };
    return { parsed: parseDotenv(bytes.toString("utf8")), skipped: undefined };
  } catch {
    return { parsed: empty, skipped: "could not be read" };
  }
}

const distinct = (entries: Parsed["entries"]) => {
  const seen = new Set<string>();
  return entries.filter((entry) => !seen.has(entry.key) && seen.add(entry.key));
};

function analyse(
  path: string,
  loaded: Loaded,
  config: Configuration,
  context: {
    template: boolean;
    templatePath: string | undefined;
    templateKeys: readonly string[] | undefined;
    tracked: boolean;
    skip: (key: string) => boolean;
  },
): FileReport {
  const { parsed } = loaded;
  const issues: Issue[] = [];
  const add = (kind: Kind, key: string, line: number, note: string, masked = "") =>
    issues.push({ kind, key, line, note, masked });
  const show = (value: string) => mask(value, config.reveal, config.edgeMinLength);
  const unique = distinct(parsed.entries).filter((entry) => !context.skip(entry.key));
  if (config.checkMalformed)
    for (const item of parsed.problems) add("malformed", "", item.line, item.reason);
  if (config.checkDuplicates) {
    const seen = new Set<string>();
    for (const entry of parsed.entries) {
      if (context.skip(entry.key)) continue;
      if (seen.has(entry.key))
        add(
          "duplicate",
          entry.key,
          entry.line,
          "defined more than once; the last one wins",
          show(entry.value),
        );
      seen.add(entry.key);
    }
  }
  const lastValue = new Map(parsed.entries.map((entry) => [entry.key, entry.value]));
  if (config.checkEmpty && !context.template)
    for (const entry of unique)
      if ((lastValue.get(entry.key) ?? "") === "")
        add("empty", entry.key, entry.line, "has no value");
  const missing: string[] = [];
  if (context.templateKeys) {
    const have = new Set(parsed.entries.map((entry) => entry.key));
    for (const key of context.templateKeys) if (!have.has(key)) missing.push(key);
    if (config.checkMissing)
      for (const key of missing) add("missing", key, 0, `in ${context.templatePath}, not here`);
    if (config.checkExtra) {
      const wanted = new Set(context.templateKeys);
      for (const entry of unique)
        if (!wanted.has(entry.key))
          add("extra", entry.key, entry.line, `not in ${context.templatePath}`);
    }
  }
  if (config.checkSecrets && (context.tracked || config.secretsInUntracked))
    for (const entry of unique) {
      const why = looksSecret(entry.key, lastValue.get(entry.key) ?? "", config);
      if (why !== undefined)
        add(
          "secret",
          entry.key,
          entry.line,
          why + (context.tracked ? " in a tracked file" : ""),
          show(lastValue.get(entry.key) ?? ""),
        );
    }
  if (
    config.checkTracked &&
    !context.template &&
    context.tracked &&
    unique.some((entry) => (lastValue.get(entry.key) ?? "") !== "")
  )
    add("tracked", "", 0, "git tracks this file, so its values are in the history");
  return {
    path,
    template: context.template,
    templatePath: context.templatePath,
    exists: true,
    tracked: context.tracked,
    keys: unique.map((entry) => ({
      key: entry.key,
      line: entry.line,
      masked: show(lastValue.get(entry.key) ?? ""),
    })),
    issues: issues.toSorted(
      (a, b) => a.line - b.line || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind),
    ),
    missing,
    skipped: loaded.skipped,
  };
}

/** Finds the env files of a workspace and checks each one; values never leave this module unmasked. */
export class Scanner {
  private cached: { config: Configuration; at: number; scan: Scan } | undefined;

  constructor(
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {}

  scan(config: Configuration, force = false): Scan {
    const now = this.clock();
    const held = this.cached;
    if (!force && held && held.config === config && now - held.at < config.scanSeconds * 1000)
      return held.scan;
    const scan = this.read(config);
    this.cached = { config, at: now, scan };
    return scan;
  }

  private read(config: Configuration): Scan {
    const { paths, capped } = walk(this.workspace, config);
    const committed = tracked(this.workspace);
    const skip = matcher(config.ignoreKeys);
    const loaded = new Map(paths.map((path) => [path, load(this.workspace, path, config)]));
    const byDir = new Map<string, Set<string>>();
    for (const path of paths) {
      const dir = posix.dirname(path);
      byDir.set(dir, (byDir.get(dir) ?? new Set()).add(posix.basename(path)));
    }
    const keysOf = (path: string) =>
      [...new Set((loaded.get(path)?.parsed.entries ?? []).map((entry) => entry.key))].filter(
        (key) => !skip(key),
      );
    const paired = new Set<string>();
    const files: FileReport[] = [];
    for (const [path, file] of loaded) {
      const name = posix.basename(path);
      const dir = posix.dirname(path);
      const template = isTemplate(name, config.templateSuffixes);
      const found = template
        ? undefined
        : pairedTemplate(name, byDir.get(dir) ?? new Set(), config.templateSuffixes);
      const templatePath = found === undefined ? undefined : posix.join(dir, found);
      if (templatePath !== undefined) paired.add(templatePath);
      files.push(
        analyse(path, file, config, {
          template,
          templatePath,
          templateKeys: templatePath === undefined ? undefined : keysOf(templatePath),
          tracked: committed?.has(path) ?? false,
          skip,
        }),
      );
    }
    // A template nobody uses yet: the file it would create.
    for (const [dir, names] of byDir) {
      const found = pairedTemplate(config.targetName, names, config.templateSuffixes);
      if (found === undefined || names.has(config.targetName)) continue;
      const templatePath = posix.join(dir, found);
      if (paired.has(templatePath)) continue;
      const missing = keysOf(templatePath);
      files.push({
        path: posix.join(dir, config.targetName),
        template: false,
        templatePath,
        exists: false,
        tracked: false,
        keys: [],
        issues: config.checkMissing
          ? missing.map((key) => ({
              kind: "missing" as const,
              key,
              line: 0,
              note: `in ${templatePath}, not here`,
              masked: "",
            }))
          : [],
        missing,
        skipped: undefined,
      });
    }
    return {
      files: files.toSorted((a, b) => (a.path < b.path ? -1 : 1)),
      git: committed !== undefined,
      capped,
    };
  }
}
