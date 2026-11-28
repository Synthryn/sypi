import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { churnOf, type Churn } from "./churn.ts";
import type { Configuration } from "./config.ts";
import { functionsOf, type Fn } from "./functions.ts";
import type { Language } from "./languages.ts";
import { lex } from "./lex.ts";
import { countLines } from "./lines.ts";
import { git, list } from "./scan.ts";

export interface FileMetrics {
  readonly path: string;
  readonly language: string;
  readonly code: number;
  readonly comment: number;
  readonly blank: number;
  readonly functions: readonly Fn[];
}

/** A file's metrics with its churn in the window and the hotspot score the settings give it. */
export interface Entry extends FileMetrics {
  readonly commits: number;
  readonly changed: number;
  /** The most complex function's complexity, and the sum over all functions. */
  readonly peak: number;
  readonly total: number;
  /** Complexity (peak or total per the settings) times churn; without git history churn counts as 1. */
  readonly score: number;
}

export interface Report {
  readonly entries: readonly Entry[];
  /** Whether the listing stopped at `maxFiles`, and how many files were unreadable, too big or binary. */
  readonly capped: boolean;
  readonly skipped: number;
  /** Absent when the workspace has no git history. */
  readonly churn: Churn | undefined;
}

interface Stamped {
  readonly stamp: string;
  readonly metrics: FileMetrics | undefined;
}

/** Measures a workspace; files unchanged since the last look are not read again. */
export class Analyzer {
  private readonly files = new Map<string, Stamped>();
  private history: { key: string; churn: Churn | undefined } | undefined;

  constructor(private readonly workspace: string) {}

  private churn(config: Configuration, days: number): Churn | undefined {
    const head = git(this.workspace, ["rev-parse", "--verify", "HEAD"])?.trim();
    if (head === undefined) return undefined;
    const key = `${head}|${days}|${config.maxCommits}|${Math.floor(Date.now() / 3_600_000)}`;
    if (this.history?.key !== key)
      this.history = { key, churn: churnOf(this.workspace, days, config.maxCommits) };
    return this.history.churn;
  }

  private measure(
    path: string,
    language: Language,
    config: Configuration,
  ): FileMetrics | undefined {
    const file = join(this.workspace, path);
    let info;
    try {
      info = statSync(file);
    } catch {
      return undefined;
    }
    if (!info.isFile() || info.size > config.maxFileKiB * 1024) return undefined;
    const stamp = `${info.mtimeMs}:${info.size}`;
    const known = this.files.get(path);
    if (known?.stamp === stamp) return known.metrics;
    let metrics: FileMetrics | undefined;
    try {
      const text = readFileSync(file, "utf8");
      // A NUL in the first bytes is a binary file wearing a source extension.
      if (!text.slice(0, 8000).includes("\0")) {
        metrics = {
          path,
          language: language.id,
          ...countLines(text, language),
          functions:
            language.kind === undefined ? [] : functionsOf(lex(text, language.kind), language.kind),
        };
      }
    } catch {
      metrics = undefined;
    }
    if (this.files.size > 20000) this.files.clear();
    this.files.set(path, { stamp, metrics });
    return metrics;
  }

  report(config: Configuration, days: number): Report {
    const listing = list(this.workspace, config);
    const churn = this.churn(config, days);
    let skipped = 0;
    const entries: Entry[] = [];
    for (const { path, language } of listing.files) {
      const metrics = this.measure(path, language, config);
      if (metrics === undefined) {
        skipped += 1;
        continue;
      }
      const peak = metrics.functions.reduce((most, fn) => Math.max(most, fn.complexity), 0);
      const total = metrics.functions.reduce((sum, fn) => sum + fn.complexity, 0);
      const touched = churn?.files.get(path);
      const commits = touched?.commits ?? 0;
      const changed = touched?.changed ?? 0;
      const weight = churn === undefined ? 1 : config.churn === "lines" ? changed : commits;
      entries.push({
        ...metrics,
        commits,
        changed,
        peak,
        total,
        score: (config.complexity === "max" ? peak : total) * weight,
      });
    }
    return { entries, capped: listing.capped, skipped, churn };
  }
}
