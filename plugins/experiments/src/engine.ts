import type { PluginHostJson } from "sypi/sdk/host";
import { argumentsOf, parse } from "./args.ts";
import { runBench } from "./bench.ts";
import type { Configuration } from "./config.ts";
import { benchEnv, Refusal, Repo, type Change } from "./git.ts";
import { openSession } from "./open.ts";
import { clip, facts, limitOf, plain, resultsTable, signed } from "./report.ts";
import {
  better,
  deviationsOf,
  improvement,
  show,
  standing,
  type Run,
  type Session,
  type Store,
} from "./store.ts";

/** The experiment loop: sessions, benchmark runs and keep/discard decisions, over one workspace. */
export class Engine {
  constructor(
    readonly store: Store,
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {}

  private current(): Session {
    const session = this.store.get();
    if (!session) throw new Refusal("No experiment session yet: call experiments.init first.");
    return session;
  }

  init(input: PluginHostJson, config: Configuration): Promise<PluginHostJson> {
    return openSession(input, config, this.workspace, this.store);
  }

  /** The uncommitted paths the session itself made: pre-existing untracked files do not count. */
  private async mine(repo: Repo, session: Session): Promise<Change[]> {
    return (await repo.changes())
      .filter(
        (change) => change.kind !== "untracked" || !session.protectedFiles.includes(change.path),
      )
      .toSorted((a, b) => a.path.localeCompare(b.path));
  }

  async run(
    input: PluginHostJson,
    config: Configuration,
    budgetMs: number,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    const args = argumentsOf(input, ["timeoutSeconds"]);
    const session = this.current();
    if (!session.active) throw new Refusal("The session is stopped. Resume it from /experiments.");
    const limit = limitOf(session, config);
    if (limit > 0 && session.runs.length >= limit)
      throw new Refusal(`The run limit (${limit}) is reached: summarize the results instead.`);
    const asked = parse.whole(args, "timeoutSeconds", 1, 3600) ?? config.timeoutSeconds;
    const timeoutMs = Math.min(asked, config.timeoutSeconds) * 1000;
    const n = session.serial + 1;
    const repo = await Repo.open(this.workspace, config);
    const result = await runBench(session.command, {
      cwd: this.workspace,
      env: {
        ...benchEnv(this.workspace, config),
        EXPERIMENT_RUN: String(n),
        EXPERIMENT_SEGMENT: String(session.segment),
      },
      timeoutMs: Math.min(timeoutMs, Math.max(1000, budgetMs)),
      outputBytes: config.outputBytes,
      signal,
      clock: this.clock,
    });
    const metric = result.metrics.get(session.metric) ?? null;
    const metrics = [...result.metrics]
      .filter(([key]) => key !== session.metric)
      .slice(0, 16)
      .map(([key, value]) => `${key}=${value}`);
    const changed = (await this.mine(repo, session)).map((change) => change.path);
    const deviations = deviationsOf(session, changed);
    session.pending = {
      n,
      metric,
      metrics,
      asi: result.asi,
      changed,
      deviations,
      durationMs: result.durationMs,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
    };
    this.store.save(session);
    const status = result.timedOut
      ? "timed_out"
      : result.exitCode !== 0
        ? "failed"
        : metric === null
          ? "no_metric"
          : "ok";
    const now = standing(session);
    return {
      refused: false,
      message:
        status === "ok"
          ? `Run #${n}: ${session.metric} ${show(metric, session.unit)}. Log it with experiments.log.`
          : status === "no_metric"
            ? `Run #${n} exited 0 but printed no "METRIC ${session.metric}=<number>" line. Fix the benchmark or log it as crash.`
            : `Run #${n} ${status === "timed_out" ? "timed out" : `failed (exit ${result.exitCode ?? "none"})`}. Log it as crash (or checks_failed) to revert the files.`,
      run: n,
      status,
      exitCode: result.exitCode,
      durationMs: Math.min(result.durationMs, 86_400_000),
      metric: plain(metric),
      baseline: plain(now.baseline),
      best: plain(now.best),
      metrics,
      asi: result.asi.slice(0, 16),
      changed: changed.slice(0, 64),
      deviations: deviations.slice(0, 32),
      output: result.output,
      ...facts(session),
    };
  }

  async log(input: PluginHostJson, config: Configuration): Promise<PluginHostJson> {
    const args = argumentsOf(input, [
      "status",
      "description",
      "metric",
      "asi",
      "justification",
      "flagRuns",
      "flagReason",
    ]);
    const session = this.current();
    const pending = session.pending;
    if (!pending) throw new Refusal("Nothing to log: call experiments.run first.");
    const verdict = parse.verdict(args);
    const description = parse.required(args, "description", 200);
    const metric = parse.numeric(args, "metric") ?? pending.metric;
    const justification = parse.optional(args, "justification", 400) ?? "";
    const asi = [...pending.asi, ...parse.notes(args, "asi")];
    const flags = parse.runNumbers(args, "flagRuns");
    const flagReason = parse.optional(args, "flagReason", 200) || "suspect";
    const missing = flags.find((n) => !session.runs.some((run) => run.n === n));
    if (missing !== undefined) throw new Refusal(`There is no run #${missing} to flag.`);
    if (verdict === "keep") {
      if (metric === null)
        throw new Refusal(
          "A kept run needs a metric: the benchmark printed none (pass metric, or log crash).",
        );
      if (pending.timedOut || (pending.exitCode !== 0 && pending.exitCode !== null))
        throw new Refusal("The benchmark failed, so the run cannot be kept: log it as crash.");
    }
    const repo = await Repo.open(this.workspace, config);
    const changes = await this.mine(repo, session);
    const files = changes.map((change) => change.path);
    let commit = "";
    let reverted: string[] = [];
    if (verdict === "keep") {
      if (files.length > 0) {
        const body = [`${session.metric}: ${show(metric, session.unit)}`, ...asi];
        try {
          commit = await repo.commit(
            files,
            `${config.commitPrefix}(#${pending.n}): ${clip(description, 60)}\n\n${body.join("\n")}`,
            config.skipHooks,
          );
        } catch (error) {
          throw new Refusal(
            `The commit failed, so nothing was kept: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } else if (config.revertOnDiscard) {
      await repo.revert(changes);
      reverted = files;
    }
    for (const run of session.runs) if (flags.includes(run.n)) run.flagged = flagReason;
    const run: Run = {
      n: pending.n,
      segment: session.segment,
      status: verdict,
      metric,
      description,
      metrics: pending.metrics,
      asi,
      commit,
      changed: files,
      deviations: pending.deviations,
      justification,
      durationMs: pending.durationMs,
      at: this.clock(),
      flagged: "",
    };
    session.runs.push(run);
    session.serial = pending.n;
    session.pending = null;
    this.store.save(session);
    return this.logged(session, run, config, reverted);
  }

  private logged(
    session: Session,
    run: Run,
    config: Configuration,
    reverted: string[],
  ): PluginHostJson {
    const now = standing(session);
    const gain = improvement(run.metric, now.baseline, session.direction);
    const regressed =
      run.status === "keep" &&
      run.metric !== null &&
      now.best !== null &&
      session.runs.some(
        (other) =>
          other !== run &&
          other.segment === run.segment &&
          other.status === "keep" &&
          other.flagged === "" &&
          other.metric !== null &&
          better(other.metric, run.metric as number, session.direction),
      );
    const limit = limitOf(session, config);
    const notes = [
      `Run #${run.n} logged as ${run.status}${run.commit === "" ? "" : ` (commit ${run.commit})`}.`,
      regressed
        ? "Warning: a kept earlier run has a better metric; consider whether this one should have been discarded."
        : "",
      run.deviations.length > 0 && run.justification === ""
        ? `Warning: changed files outside the scope without a justification: ${run.deviations.join(", ")}.`
        : "",
      limit > 0 && session.runs.length >= limit
        ? `The run limit (${limit}) is reached: summarize the results.`
        : "",
    ].filter((line) => line !== "");
    return {
      refused: false,
      message: notes.join(" "),
      run: run.n,
      status: run.status,
      metric: plain(run.metric),
      baseline: plain(now.baseline),
      best: plain(now.best),
      change: signed(gain),
      confidence: now.confidence === null ? "" : `${now.confidence.toFixed(1)}x noise`,
      commit: run.commit,
      changed: reverted.slice(0, 64),
      deviations: run.deviations.slice(0, 32),
      ...facts(session),
    };
  }

  results(input: PluginHostJson): PluginHostJson {
    const args = argumentsOf(input, ["segment", "limit"]);
    const session = this.current();
    const segment = parse.whole(args, "segment", 1, 1000) ?? session.segment;
    return resultsTable(session, segment, parse.whole(args, "limit", 1, 100) ?? 20);
  }

  notes(input: PluginHostJson): PluginHostJson {
    const args = argumentsOf(input, ["body", "appendIdea", "finish"]);
    const session = this.current();
    const body = parse.optional(args, "body", 4000);
    const idea = parse.optional(args, "appendIdea", 400);
    if (body !== undefined) session.notes = body;
    if (idea !== undefined && idea !== "") session.ideas = [...session.ideas, idea].slice(-40);
    if (parse.flag(args, "finish")) session.active = false;
    this.store.save(session);
    return {
      refused: false,
      message: session.active
        ? "Notes saved."
        : "Session finished: no more runs; summarize the results.",
      session: session.name,
      notes: session.notes,
      ideas: session.ideas.slice(-16).map((entry) => clip(entry, 400)),
    };
  }

  /** The person's stop and resume (panel and command): the model has no tool for resuming. */
  setActive(active: boolean): boolean {
    const session = this.store.get();
    if (!session || session.active === active) return false;
    session.active = active;
    this.store.save(session);
    return true;
  }
}
