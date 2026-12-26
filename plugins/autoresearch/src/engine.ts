import { addSpend, NO_SPEND, overBudget, spendText } from "@synthryn/sypi/sdk/host";
import { argvOf, type Bench } from "./bench.ts";
import type { Worktrees } from "./git.ts";
import { extractorOf, improves } from "./metric.ts";
import type { Settings } from "./settings.ts";
import type { Meta, Result, Store } from "./store.ts";

/** What the agent is told about the experiment before each edit. */
export interface Context {
  readonly goal: string;
  readonly direction: "min" | "max";
  readonly iteration: number;
  readonly best: { readonly commit: string; readonly metric: number };
  readonly history: readonly Result[];
}
/** One agent step: edit the files under `cwd` (the experiment's worktree) toward the goal. It answers what the model turn used. */
export type Agent = (
  context: Context,
  cwd: string,
  ms: number,
  signal: AbortSignal,
) => Promise<unknown>;

export interface Deps {
  readonly git: Worktrees;
  readonly store: Store;
  readonly bench: Bench;
  readonly agent: Agent;
  /** The command to start instead of `argv`, asked once per experiment; throws when it may not run. */
  readonly prepare?: (
    argv: readonly string[],
    cwd: string,
    signal: AbortSignal,
  ) => Promise<readonly string[]>;
  /** Called after every recorded result and when the experiment ends. */
  readonly update?: (meta: Meta, results: readonly Result[]) => Promise<void>;
  readonly clock?: () => number;
}

const AGENT_MS = 120_000;

/** What the person gets at the end: the branch and best commit to merge by hand; nothing is merged here. */
export function report(meta: Meta, results: readonly Result[]): string {
  const kept = results.filter((r) => r.kept && r.iteration > 0).length;
  const best = meta.best
    ? `best ${meta.best.metric} at commit ${meta.best.commit.slice(0, 12)}`
    : "no baseline";
  return (
    `Experiment ${meta.name} ${meta.ended ? `ended: ${meta.ended}` : "is running"}. ` +
    `${results.length > 0 ? results.length - 1 : 0} iterations, ${kept} kept; ${best} (${meta.direction === "min" ? "lower" : "higher"} is better). ` +
    (meta.spend ? `Used ${spendText(meta.spend)}. ` : "") +
    `Branch ${meta.branch}, worktree ${meta.worktree}. Merge it yourself, for example: git merge ${meta.branch}`
  );
}

/**
 * Runs one experiment in its own worktree: a baseline, then agent step, benchmark, and keep (commit on
 * `autoresearch/<name>`) or discard (reset inside the worktree) until a cap or the person stops it.
 */
export async function runExperiment(
  deps: Deps,
  name: string,
  goal: string,
  settings: Settings,
  signal: AbortSignal,
): Promise<{ meta: Meta; results: Result[] }> {
  const { git, store, bench, agent } = deps;
  const clock = deps.clock ?? Date.now;
  let argv: readonly string[] = argvOf(settings.benchmark);
  if (argv.length === 0) throw new Error("No benchmark command is set in the package settings.");
  const extract = extractorOf(settings.metric);
  if (store.meta(name)) throw new Error(`An experiment named ${name} already exists.`);
  const began = clock();
  const worktree = store.path(name, "worktree");
  const { branch, base } = await git.create(name, worktree);
  let meta: Meta = {
    name,
    goal,
    branch,
    worktree,
    base,
    direction: settings.direction,
    benchmark: settings.benchmark,
    metric: settings.metric,
    startedAt: began,
  };
  store.setMeta(meta);
  const results: Result[] = [];
  const record = async (result: Result) => {
    results.push(result);
    store.add(name, result);
    await deps.update?.(meta, results);
  };
  const finish = async (ended: string) => {
    meta = { ...meta, ended };
    store.setMeta(meta);
    await deps.update?.(meta, results);
    return { meta, results };
  };
  try {
    argv = (await deps.prepare?.(argv, worktree, signal)) ?? argv;
  } catch (error) {
    if (signal.aborted) return finish("stopped");
    return finish(
      `the benchmark may not run: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  /** One benchmark run in the worktree: the number, or why there is none. */
  const measure = async (): Promise<{ value?: number; why: string; ms: number }> => {
    const left = settings.maxMinutes * 60_000 - (clock() - began);
    const started = clock();
    const run = await bench(
      argv,
      worktree,
      Math.min(settings.runTimeout * 1000, Math.max(left, 1)),
      signal,
    );
    const ms = clock() - started;
    if (run.failure !== "") return { why: run.failure, ms };
    const value = extract(run.output);
    return value === undefined
      ? { why: "no number in the benchmark output", ms }
      : { value, why: "", ms };
  };

  const first = await measure();
  if (first.value === undefined) {
    await record({
      iteration: 0,
      commit: base,
      metric: null,
      kept: false,
      durationMs: first.ms,
      note: first.why,
    });
    return finish(`the baseline run failed (${first.why})`);
  }
  let best = { commit: base, metric: first.value };
  meta = { ...meta, best };
  await record({
    iteration: 0,
    commit: base,
    metric: first.value,
    kept: true,
    durationMs: first.ms,
    note: "baseline",
  });

  for (let i = 1; ; i++) {
    if (signal.aborted) return finish("stopped");
    if (i > settings.maxIterations)
      return finish(`reached the limit of ${settings.maxIterations} iterations`);
    const left = settings.maxMinutes * 60_000 - (clock() - began);
    if (left <= 0) return finish(`reached the ${settings.maxMinutes} minute limit`);
    const over = overBudget(meta.spend ?? NO_SPEND, settings.budget);
    if (over !== undefined) return finish(over);
    try {
      const used = await agent(
        { goal, direction: settings.direction, iteration: i, best, history: results },
        worktree,
        Math.min(AGENT_MS, left),
        signal,
      );
      meta = { ...meta, spend: addSpend(meta.spend ?? NO_SPEND, used) };
      store.setMeta(meta);
    } catch (error) {
      meta = { ...meta, spend: addSpend(meta.spend ?? NO_SPEND, error) };
      store.setMeta(meta);
      await git.discard(worktree);
      if (signal.aborted) return finish("stopped");
      return finish(
        `the agent step failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!(await git.dirty(worktree))) {
      await record({
        iteration: i,
        commit: best.commit,
        metric: null,
        kept: false,
        durationMs: 0,
        note: "no change",
      });
      continue;
    }
    const run = await measure();
    if (signal.aborted) {
      await git.discard(worktree);
      return finish("stopped");
    }
    if (run.value !== undefined && improves(settings.direction, run.value, best.metric)) {
      const commit = await git.commit(worktree, `autoresearch ${name} #${i}: ${run.value}`);
      best = { commit, metric: run.value };
      meta = { ...meta, best };
      await record({
        iteration: i,
        commit,
        metric: run.value,
        kept: true,
        durationMs: run.ms,
        note: "improved",
      });
    } else {
      await git.discard(worktree);
      await record({
        iteration: i,
        commit: best.commit,
        metric: run.value ?? null,
        kept: false,
        durationMs: run.ms,
        note: run.value === undefined ? run.why : "not better",
      });
    }
  }
}
