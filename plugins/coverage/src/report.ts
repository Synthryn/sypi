import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { Configuration, Sort } from "./config.ts";
import {
  Refusal,
  hasLines,
  percent,
  rangeText,
  runs,
  totals,
  uncoveredSet,
  type FileCoverage,
  type Report,
} from "./model.ts";
import { Resolver } from "./paths.ts";
import { parseReport } from "./parse/index.ts";

export interface Loaded {
  /** Workspace-relative path of the report file. */
  readonly path: string;
  readonly mtimeMs: number;
  readonly report: Report;
  readonly totals: ReturnType<typeof totals>;
}

const isSummary = (path: string) => path.includes("summary");

/** The coverage reports of a workspace: finds, reads (cached by modification time) and queries them. */
export class Coverage {
  private readonly cache = new Map<string, { key: string; loaded: Loaded }>();
  private readonly paths: Resolver;
  readonly root: string;

  constructor(root: string) {
    this.root = realpathSync(root);
    this.paths = new Resolver(this.root);
  }

  /** `path` inside the workspace as a relative path, or undefined. */
  inside(path: string): string | undefined {
    try {
      const rel = relative(
        this.root,
        realpathSync(isAbsolute(path) ? path : resolve(this.root, path)),
      );
      return rel === "" || rel.startsWith("..") || isAbsolute(rel)
        ? undefined
        : rel.split(sep).join("/");
    } catch {
      return undefined;
    }
  }

  /** The newest report among the known places (totals-only files last), or the one named. */
  find(config: Configuration, named?: string): string {
    if (named !== undefined) {
      const rel = this.inside(named);
      if (rel === undefined || !statSync(resolve(this.root, rel)).isFile())
        throw new Refusal(`${named} is not a file inside the workspace.`);
      return rel;
    }
    const found = config.reports.flatMap((path) => {
      const rel = this.inside(path);
      try {
        return rel === undefined || !statSync(resolve(this.root, rel)).isFile()
          ? []
          : [{ rel, at: statSync(resolve(this.root, rel)).mtimeMs }];
      } catch {
        return [];
      }
    });
    if (found.length === 0)
      throw new Refusal(
        `No coverage report found (looked for ${config.reports.slice(0, 4).join(", ")}...). Run your tests with coverage, or set \`command\` in the plugin settings so /coverage run can.`,
      );
    const whole = found.filter((item) => !isSummary(item.rel));
    return (whole.length > 0 ? whole : found).toSorted((a, b) => b.at - a.at)[0]?.rel ?? "";
  }

  load(config: Configuration, named?: string): Loaded {
    const path = this.find(config, named);
    const abs = resolve(this.root, path);
    const stat = statSync(abs);
    if (stat.size > config.maxReportBytes)
      throw new Refusal(
        `${path} is ${stat.size} bytes; raise maxReportBytes (now ${config.maxReportBytes}).`,
      );
    const key = `${stat.mtimeMs}:${stat.size}`;
    const known = this.cache.get(path);
    if (known?.key === key) return known.loaded;
    const report = parseReport(readFileSync(abs, "utf8"), this.paths);
    const loaded = { path, mtimeMs: stat.mtimeMs, report, totals: totals(report.files) };
    if (this.cache.size > 8) this.cache.clear();
    this.cache.set(path, { key, loaded });
    return loaded;
  }

  /** The file the person or model means: an exact path, a path ending in `query`, or the only name containing it. */
  pick(loaded: Loaded, query: string): FileCoverage {
    const rel = this.inside(query) ?? query.replace(/^\.\//u, "");
    const files = loaded.report.files;
    const found =
      files.find((file) => file.path === rel) ??
      files.find((file) => file.path.endsWith(`/${rel}`));
    if (found) return found;
    const near = files.filter((file) => file.path.includes(rel));
    if (near.length === 1 && near[0]) return near[0];
    throw new Refusal(
      near.length > 1
        ? `${query} matches ${near.length} files: ${near
            .slice(0, 5)
            .map((file) => file.path)
            .join(", ")}${near.length > 5 ? ", ..." : ""}. Give more of the path.`
        : `${query} is not in the report (${files.length} files).`,
    );
  }

  /** The source lines of a report file, when it is a workspace file small enough to read. */
  source(config: Configuration, path: string): string[] | undefined {
    const rel = this.inside(path);
    if (rel === undefined) return undefined;
    try {
      const abs = resolve(this.root, rel);
      return statSync(abs).size > config.maxSourceBytes
        ? undefined
        : readFileSync(abs, "utf8").split("\n");
    } catch {
      return undefined;
    }
  }
}

export const SORT_TITLES: Readonly<Record<Sort, string>> = {
  uncovered: "most uncovered lines first",
  percent: "lowest percentage first",
  path: "by path",
};

const ratio = (file: FileCoverage) =>
  file.line.total === 0 ? 2 : file.line.covered / file.line.total;

/** Files in the order asked; ties fall back to the path so the order is stable. */
export function sorted(files: readonly FileCoverage[], sort: Sort): FileCoverage[] {
  return files.toSorted((a, b) =>
    sort === "uncovered"
      ? missedOf(b) - missedOf(a) || a.path.localeCompare(b.path)
      : sort === "percent"
        ? ratio(a) - ratio(b) || a.path.localeCompare(b.path)
        : a.path.localeCompare(b.path),
  );
}

export const missedOf = (file: FileCoverage): number => file.line.total - file.line.covered;

/** The uncovered ranges of a file, as runs and as text; empty when the report holds totals only. */
export function uncovered(file: FileCoverage): {
  ranges: [number, number][];
  text: string;
  known: boolean;
} {
  if (!hasLines(file)) return { ranges: [], text: "", known: false };
  const ranges = runs(file, uncoveredSet(file));
  return { ranges, text: rangeText(ranges), known: true };
}

/**
 * Source lines around the uncovered ranges, numbered, with a mark on each line the report says did not
 * run; segments are separated by `…` and the whole is at most `maxLines` lines.
 */
export function snippet(
  file: FileCoverage,
  source: readonly string[],
  ranges: readonly [number, number][],
  config: Configuration,
  context: number,
  maxLines: number,
): { text: string; shown: number } {
  const missed = uncoveredSet(file);
  const width = String(source.length).length;
  const out: string[] = [];
  let shown = 0;
  let last = 0;
  for (const [from, to] of ranges) {
    const start = Math.max(1, from - context, last + 1);
    const end = Math.min(source.length, to + context);
    if (start > end) {
      shown++;
      continue;
    }
    if (out.length + (end - start + 1) > maxLines && out.length > 0) break;
    if (last > 0 && start > last + 1) out.push("…");
    for (let at = start; at <= end && out.length < maxLines; at++)
      out.push(
        `${String(at).padStart(width)} ${missed.has(at) ? config.uncoveredMark : config.coveredMark} ${(source[at - 1] ?? "").replace(/\r$/u, "").slice(0, 200)}`,
      );
    last = end;
    shown++;
  }
  return { text: out.join("\n"), shown };
}

export const linePercent = (file: FileCoverage): string => percent(file.line);
