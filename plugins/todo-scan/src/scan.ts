import { execFileSync } from "node:child_process";
import { closeSync, openSync, readdirSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { matcher, type Configuration } from "./config.ts";

export interface Item {
  readonly tag: string;
  readonly path: string;
  readonly line: number;
  readonly text: string;
  /** From git blame; undefined when unknown (no git, untracked, not blamed). */
  author?: string | undefined;
  /** Epoch milliseconds of the line's last change; for an uncommitted line, now. */
  changedAt?: number | undefined;
  uncommitted?: boolean | undefined;
}

export interface Scan {
  readonly items: readonly Item[];
  readonly files: number;
  /** More files or markers existed than the limits allow. */
  readonly capped: boolean;
  readonly at: number;
}

/** Node ids are limited to 256 bytes and carry the path. */
const PATH_BYTES = 180;
const LINE_CHARS = 500;
const TEXT_CHARS = 300;

function git(cwd: string, args: readonly string[]): Buffer | undefined {
  try {
    return execFileSync("git", ["-c", "core.quotepath=off", ...args], {
      cwd,
      timeout: 5000,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
  } catch {
    return undefined;
  }
}

const globOf = (glob: string) =>
  new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/gu, "\\$&").replace(/\*/gu, "[^/]*")}$`, "u");

/** Files and folders by name: a path is ignored when any of its segments matches. */
export function ignorer(patterns: readonly string[]): (path: string) => boolean {
  const matchers = patterns.map(globOf);
  return (path) => path.split("/").some((part) => matchers.some((re) => re.test(part)));
}

/** Tracked and untracked files git does not ignore; a plain walk (no dot folders) outside git. */
function listing(workspace: string, config: Configuration): string[] {
  const listed = git(workspace, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
  if (listed) return listed.toString("utf8").split("\0").filter(Boolean);
  const files: string[] = [];
  const walk = (dir: string) => {
    if (files.length > config.maxFiles) return;
    let entries;
    try {
      entries = readdirSync(join(workspace, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.toSorted((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name.startsWith(".")) continue;
      const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) files.push(path);
    }
  };
  walk("");
  return files;
}

function read(file: string, bytes: number): string | undefined {
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const length = readSync(fd, buffer, 0, bytes, 0);
    const head = buffer.subarray(0, Math.min(length, 4096));
    return head.includes(0) ? undefined : buffer.toString("utf8", 0, length);
  } finally {
    closeSync(fd);
  }
}

/** Finds markers under a workspace; unchanged files are not read again. */
export class Scanner {
  private readonly cache = new Map<string, { mtimeMs: number; size: number; items: Item[] }>();
  private readonly blames = new Map<string, { mtimeMs: number; lines: Map<number, string> }>();
  private last: { scan: Scan; signature: string } | undefined;

  constructor(
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {}

  scan(config: Configuration, force = false): Scan {
    const signature = JSON.stringify([
      config.tags,
      config.pattern,
      config.caseSensitive,
      config.commentsOnly,
      config.ignore,
      config.maxFiles,
      config.maxFileKiB,
      config.maxItems,
    ]);
    const now = this.clock();
    const last = this.last;
    if (
      last &&
      !force &&
      last.signature === signature &&
      now - last.scan.at < config.scanSeconds * 1000
    )
      return last.scan;
    if (last?.signature !== signature) this.cache.clear();
    const expression = matcher(config);
    const ignored = ignorer(config.ignore);
    const paths = listing(this.workspace, config).filter(
      (path) => Buffer.byteLength(path) <= PATH_BYTES && !ignored(path),
    );
    const seen = new Set<string>();
    const items: Item[] = [];
    let capped = paths.length > config.maxFiles;
    for (const path of paths.slice(0, config.maxFiles)) {
      let stats;
      try {
        stats = statSync(join(this.workspace, path));
      } catch {
        continue;
      }
      if (!stats.isFile() || stats.size > config.maxFileKiB * 1024) continue;
      seen.add(path);
      let entry = this.cache.get(path);
      if (!entry || entry.mtimeMs !== stats.mtimeMs || entry.size !== stats.size) {
        entry = {
          mtimeMs: stats.mtimeMs,
          size: stats.size,
          items: this.markers(path, stats.size, expression, config),
        };
        this.cache.set(path, entry);
      }
      // Copies: blame decorates an item, and the cache must stay as the file says.
      items.push(...entry.items.map((item) => ({ ...item })));
      if (items.length >= config.maxItems) {
        capped = true;
        break;
      }
    }
    for (const path of this.cache.keys()) if (!seen.has(path)) this.cache.delete(path);
    const scan: Scan = {
      items: items.slice(0, config.maxItems),
      files: seen.size,
      capped,
      at: now,
    };
    this.last = { scan, signature };
    return scan;
  }

  private markers(path: string, size: number, expression: RegExp, config: Configuration): Item[] {
    let text;
    try {
      text = read(join(this.workspace, path), size);
    } catch {
      return [];
    }
    if (text === undefined) return [];
    const found: Item[] = [];
    const lines = text.split("\n");
    for (const [index, raw] of lines.entries()) {
      const match = expression.exec(raw.length > LINE_CHARS ? raw.slice(0, LINE_CHARS) : raw);
      if (!match) continue;
      const groups = match.groups ?? {};
      const tag = groups["tag"] ?? match[1] ?? match[0];
      const message = groups["text"] ?? match[2] ?? "";
      found.push({
        tag: config.caseSensitive ? tag : tag.toUpperCase(),
        path,
        line: index + 1,
        text: message
          .replace(/\s*(?:\*\/|-->|"""|''')\s*$/u, "")
          .trim()
          .slice(0, TEXT_CHARS),
      });
    }
    return found;
  }

  /** Adds author and age from git blame to `items`' files, at most `blameFiles` of them. */
  blame(items: readonly Item[], config: Configuration): void {
    if (!config.blame) return;
    const byFile = new Map<string, Item[]>();
    for (const item of items) byFile.set(item.path, [...(byFile.get(item.path) ?? []), item]);
    let budget = config.blameFiles;
    for (const [path, list] of byFile) {
      let mtimeMs;
      try {
        mtimeMs = statSync(join(this.workspace, path)).mtimeMs;
      } catch {
        continue;
      }
      let known = this.blames.get(path);
      if (known?.mtimeMs !== mtimeMs) {
        if (budget-- <= 0) continue;
        known = { mtimeMs, lines: this.blameLines(path, list) };
        this.blames.set(path, known);
        if (this.blames.size > 400) this.blames.delete(this.blames.keys().next().value as string);
      }
      for (const item of list) {
        const entry = known.lines.get(item.line)?.split("\t");
        if (!entry) continue;
        item.uncommitted = entry[2] === "1";
        item.author = item.uncommitted ? "uncommitted" : (entry[0] ?? "");
        item.changedAt = item.uncommitted ? this.clock() : Number(entry[1]) * 1000;
      }
    }
  }

  /** Line number to "author<TAB>seconds" for the marker lines of one file. */
  private blameLines(path: string, list: readonly Item[]): Map<number, string> {
    const lines = new Map<number, string>();
    const ranges = list.slice(0, 200).flatMap((item) => ["-L", `${item.line},${item.line}`]);
    const out = git(this.workspace, ["blame", "--line-porcelain", ...ranges, "--", path]);
    if (!out) return lines;
    let line = 0;
    let fresh = "0";
    let author = "";
    let time = "0";
    for (const row of out.toString("utf8").split("\n")) {
      const head = /^([0-9a-f]{40}) \d+ (\d+)/u.exec(row);
      if (head) {
        line = Number(head[2]);
        fresh = /^0+$/u.test(head[1] ?? "") ? "1" : "0";
      } else if (row.startsWith("author ")) author = row.slice(7);
      else if (row.startsWith("author-time ")) time = row.slice(12);
      else if (row.startsWith("\t")) lines.set(line, `${author}\t${time}\t${fresh}`);
    }
    return lines;
  }
}

/** How old, in a word: today, 3 d, 5 mo, 2 y. */
export function age(changedAt: number, now: number): string {
  const days = Math.max(0, Math.floor((now - changedAt) / 86_400_000));
  return days < 1
    ? "today"
    : days < 60
      ? `${days} d`
      : days < 730
        ? `${Math.floor(days / 30)} mo`
        : `${Math.floor(days / 365)} y`;
}
