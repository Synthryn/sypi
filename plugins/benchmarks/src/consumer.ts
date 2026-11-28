import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginHostJson, PluginHostScope } from "sypi/sdk/host";
import { Refusal } from "../../profiler/src/run.ts";
import { JobFeed, type Notify } from "../../profiler/src/host-jobs.ts";
import { Baselines, baselineName } from "./baselines.ts";
import { chart } from "./chart.ts";
import { compare, type Row } from "./compare.ts";
import type { Configuration } from "./config.ts";
import type { Host } from "./host.ts";
import { parse, type Result } from "./parse.ts";
import { failed, report, type Report } from "./report.ts";
import { choose, discover, execute, type Suite } from "./suites.ts";

/** Headroom the host keeps for its own reply, so a waiting call answers before its deadline. */
const MARGIN_MS = 2000;

/** The newest run of a session: what `bench.compare` and the panel work from. */
export interface Last {
  readonly report: Report;
  readonly results: readonly Result[];
  readonly suite: string;
}

export interface Request {
  readonly suite?: string | undefined;
  readonly baseline?: string | undefined;
  readonly saveAs?: string | undefined;
}

/** The tools and commands: run a benchmark suite, set a run against a baseline, save baselines. */
export class Benchmarks {
  private serial = 0;
  private notify: Notify | undefined;
  /** Runs in flight by host job id, so the Jobs tray's stop can cancel one. */
  private readonly running = new Map<string, AbortController>();
  readonly last = new Map<string, Last>();
  readonly baselines: Baselines;

  constructor(
    readonly host: Host,
    private readonly workspace: string,
    private readonly dataDirectory: string,
  ) {
    this.baselines = new Baselines(dataDirectory);
  }

  attachHost(notify: Notify): void {
    this.notify = notify;
  }

  /** The person stopped a run in the host's Jobs tray. */
  stopFromHost(jobId: string): void {
    this.running.get(jobId)?.abort();
  }

  stopAll(): void {
    for (const controller of this.running.values()) controller.abort();
  }

  suites(config: Configuration): Suite[] {
    try {
      return discover(this.workspace, config);
    } catch (error) {
      if (error instanceof Refusal) return [];
      throw error;
    }
  }

  /** A refusal is a result, not a failed call. */
  async guard(suite: string, work: () => Promise<Report>): Promise<Report> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Refusal) return failed(error.message, suite);
      throw error;
    }
  }

  /** `bench.run` and `bench.compare`. */
  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
    remainingMs: number,
    signal: AbortSignal,
  ): Promise<Report> {
    const config = await this.host.settings(occurrenceId, scope);
    const run = tool === "bench.run";
    return this.guard("", async () => {
      if (!config.enabled)
        throw new Refusal("The benchmarks plugin is turned off in its settings.");
      const args = argumentsOf(
        input,
        run ? ["suite", "baseline", "saveAs"] : ["baseline", "against"],
      );
      if (run)
        return this.run(
          occurrenceId,
          scope.sessionId,
          config,
          {
            suite: optional(args["suite"], "suite"),
            baseline: optional(args["baseline"], "baseline"),
            saveAs: optional(args["saveAs"], "saveAs"),
          },
          remainingMs,
          signal,
        );
      return this.compare(
        scope.sessionId,
        config,
        baselineName(args["baseline"]),
        optional(args["against"], "against"),
      );
    });
  }

  /** Saves the session's latest run as a baseline. */
  save(sessionId: string, config: Configuration, name: string): Report {
    const last = this.last.get(sessionId);
    if (!last) throw new Refusal("Run a suite first; there is nothing to save.");
    this.baselines.save(
      { name: baselineName(name), suite: last.suite, results: last.results },
      config.keepBaselines,
    );
    const done = {
      ...last.report,
      saved: name,
      summary: `${last.report.summary}; saved as baseline ${name}`.slice(0, 600),
    };
    this.last.set(sessionId, { ...last, report: done });
    return done;
  }

  /** The session's latest run (or the baseline `against`) set against the baseline `name`. */
  compare(sessionId: string, config: Configuration, name: string, against?: string): Report {
    const base = this.baselines.load(name);
    let results: readonly Result[];
    let suite: string;
    if (against === undefined) {
      const last = this.last.get(sessionId);
      if (!last)
        throw new Refusal("Run a suite first, or give `against`: another baseline to compare.");
      ({ results, suite } = last);
    } else {
      const other = this.baselines.load(against);
      ({ results, suite } = other);
    }
    const rows = compare(results, base.results, config.thresholdPercent);
    const picture = this.picture(config, results, rows, `${suite} vs ${name}`);
    const out = report(
      results,
      rows,
      {
        suite,
        baseline: name,
        saved: "",
        exitCode: null,
        durationMs: 0,
        output: "",
        paths: picture,
      },
      config,
    );
    this.last.set(sessionId, { report: out, results, suite });
    return out;
  }

  async run(
    occurrenceId: string,
    sessionId: string,
    config: Configuration,
    wanted: Request,
    remainingMs: number,
    signal: AbortSignal,
  ): Promise<Report> {
    const suite = choose(this.suites(config), wanted.suite);
    const base = wanted.baseline === undefined ? undefined : this.baselines.load(wanted.baseline);
    const saveAs = wanted.saveAs === undefined ? undefined : baselineName(wanted.saveAs);
    const jobId = `b${++this.serial}`;
    const own = new AbortController();
    this.running.set(jobId, own);
    const feed = await this.register(occurrenceId, config, jobId, suite.title);
    const started = Date.now();
    try {
      const ended = await execute(suite, {
        workspace: this.workspace,
        config,
        signal: AbortSignal.any([signal, own.signal]),
        budgetMs: Math.max(1000, Math.min(config.timeoutSeconds * 1000, remainingMs - MARGIN_MS)),
        onOutput: (chunk) => feed?.output(chunk),
      });
      feed?.end(
        ended.timedOut
          ? "timed_out"
          : ended.stopped
            ? "cancelled"
            : ended.missing === undefined
              ? "exited"
              : "failed",
        ended.code,
      );
      const extra = {
        exitCode: ended.code,
        durationMs: Date.now() - started,
        output: ended.output.slice(-config.outputBytes),
      };
      if (ended.missing !== undefined)
        return failed(
          `${ended.missing} is not installed or not on PATH, so ${suite.id} cannot run.`,
          suite.id,
          extra,
        );
      if (ended.timedOut || ended.stopped)
        return failed(
          ended.timedOut
            ? "The suite ran past the time limit (a setting) and was stopped."
            : "The run was stopped.",
          suite.id,
          extra,
        );
      const results = parse(ended.output);
      if (results.length === 0)
        return failed(
          `${suite.title} ended (exit ${ended.code ?? ended.signal ?? "?"}) without results the plugin understands. It reads go test -bench, cargo bench (built-in and criterion), pytest-benchmark, hyperfine, vitest bench, benchmark.js, tinybench and lines of JSON {"name","mean","unit"}.`,
          suite.id,
          extra,
        );
      if (saveAs !== undefined)
        this.baselines.save({ name: saveAs, suite: suite.id, results }, config.keepBaselines);
      const rows = base ? compare(results, base.results, config.thresholdPercent) : undefined;
      const paths = this.picture(
        config,
        results,
        rows,
        rows ? `${suite.id} vs ${wanted.baseline}` : suite.id,
      );
      const out = report(
        results,
        rows,
        { suite: suite.id, baseline: wanted.baseline ?? "", saved: saveAs ?? "", ...extra, paths },
        config,
      );
      this.last.set(sessionId, { report: out, results, suite: suite.id });
      return out;
    } catch (error) {
      feed?.end("failed", null);
      throw error;
    } finally {
      this.running.delete(jobId);
    }
  }

  /** The chart in the data folder (the oldest beyond `keepCharts` are removed); none when the setting is off. */
  private picture(
    config: Configuration,
    results: readonly Result[],
    rows: readonly Row[] | undefined,
    title: string,
  ): string[] {
    if (!config.chart) return [];
    const directory = join(this.dataDirectory, "charts");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const file = join(
      directory,
      `${new Date().toISOString().replace(/\D/gu, "").slice(0, 17)}-${++this.serial}.png`,
    );
    writeFileSync(file, chart(results, rows, title, config).png, { mode: 0o600 });
    const old = readdirSync(directory)
      .filter((name) => name.endsWith(".png"))
      .toSorted();
    for (const name of old.slice(0, Math.max(0, old.length - config.keepCharts)))
      rmSync(join(directory, name), { force: true });
    return [file];
  }

  /** Puts the run in the host's Jobs tray; a host that refuses leaves the run as it was. */
  private async register(
    occurrenceId: string,
    config: Configuration,
    jobId: string,
    title: string,
  ): Promise<JobFeed | undefined> {
    const notify = this.notify;
    if (!notify || !config.hostJobs) return undefined;
    try {
      await this.host.effect(occurrenceId, {
        kind: "job.register",
        jobId,
        title: `bench: ${title}`.slice(0, 128),
        stoppable: true,
      });
      return new JobFeed(jobId, notify);
    } catch {
      return undefined;
    }
  }
}

type Args = { readonly [key: string]: PluginHostJson };

/** A tool call's arguments checked against what its schema allows. */
function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Refusal("Invalid input");
  return input as Args;
}

function optional(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value.length > 256 ||
    value.includes("\0")
  )
    throw new Refusal(`Invalid ${name}`);
  return value.trim();
}
