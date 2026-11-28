import type { PluginHostJson } from "sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { improvement, show, standing, type Run, type Session } from "./store.ts";

export const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;

/** A number as host JSON carries it: host JSON has no fractions, so numbers travel as text ("" when absent). */
export const plain = (value: number | null): string =>
  value === null ? "" : String(Number(value.toPrecision(8)));

/** `+4.2%` for an improvement, `-1.0%` for a regression, "" when there is nothing to compare. */
export const signed = (percent: number | null): string =>
  percent === null ? "" : `${percent >= 0 ? "+" : "-"}${Math.abs(percent).toFixed(1)}%`;

export const refused = (message: string): PluginHostJson => ({
  refused: true,
  message: clip(message, 1200),
});

/** What the model reads about where the session stands. */
export function standingLine(session: Session): string {
  const now = standing(session);
  const unit = session.unit;
  const gain = improvement(now.best, now.baseline, session.direction);
  const parts = [
    `${session.metric} (${session.direction} is better)`,
    `baseline ${show(now.baseline, unit)}`,
    `best ${show(now.best, unit)}${gain === null ? "" : ` (${signed(gain)})`}`,
    `${now.runs} run${now.runs === 1 ? "" : "s"} in segment ${session.segment}`,
  ];
  if (now.confidence !== null) parts.push(`confidence ${now.confidence.toFixed(1)}x noise`);
  return parts.join(", ");
}

export const limitOf = (session: Session, config: Configuration): number =>
  session.maxRuns > 0 ? session.maxRuns : config.maxRuns;

/** The note added to each model request while a session is active; "" when none applies. */
export function promptNote(session: Session | null, config: Configuration): string {
  if (!session?.active || !config.injectState) return "";
  const lines = [
    `Experiment loop active: ${session.name}.${session.goal === "" ? "" : ` Goal: ${session.goal}`}`,
    `Benchmark (fixed): ${session.command}. Primary metric: ${standingLine(session)}.`,
    "Loop: change code, call experiments.run, then experiments.log (keep only when the metric improved beyond noise; discard, crash or checks_failed revert the files). One idea per run; log every run honestly.",
  ];
  const limit = limitOf(session, config);
  if (limit > 0 && session.runs.length >= limit)
    lines.push(`The run limit (${limit}) is reached: stop iterating and summarize the results.`);
  if (session.pending)
    lines.push(
      `Run #${session.pending.n} finished but is not logged: call experiments.log before changing anything else.`,
    );
  const recent = session.runs.slice(-config.recentInPrompt);
  if (config.recentInPrompt > 0 && recent.length > 0)
    lines.push(
      "Recent runs:",
      ...recent.map((run) => {
        const base = standing(session, run.segment).baseline;
        const gain = signed(improvement(run.metric, base, session.direction));
        const flag = run.flagged === "" ? "" : " [flagged]";
        const unjustified =
          run.deviations.length > 0 && run.justification === ""
            ? " [unjustified scope deviation]"
            : "";
        return `- #${run.n} ${run.status} ${show(run.metric, session.unit)}${gain === "" ? "" : ` (${gain})`} ${clip(run.description, 100)}${flag}${unjustified}`;
      }),
    );
  if (session.notes !== "") lines.push(`Notes:\n${clip(session.notes, 1200)}`);
  if (session.ideas.length > 0)
    lines.push(
      `Ideas backlog:\n${session.ideas
        .slice(-8)
        .map((idea) => `- ${clip(idea, 120)}`)
        .join("\n")}`,
    );
  return clip(lines.join("\n"), 3500);
}

const MAX_ROWS = 100;

/** One row per run for the table card. */
export function rowOf(session: Session, run: Run): string[] {
  const base = standing(session, run.segment).baseline;
  return [
    String(run.n),
    run.flagged === "" ? run.status : `${run.status} (flagged)`,
    show(run.metric, session.unit),
    signed(improvement(run.metric, base, session.direction)),
    clip(run.description, 120),
    run.commit,
  ];
}

export function resultsTable(session: Session, segment: number, limit: number): PluginHostJson {
  const runs = session.runs.filter((run) => run.segment === segment);
  const shown = runs.slice(-Math.min(limit, MAX_ROWS));
  return {
    type: "experiments",
    summary: `${session.name}: ${standingLine({ ...session, segment })}.${session.active ? "" : " The session is stopped."}`,
    count: runs.length,
    columns: ["run", "status", session.metric.slice(0, 32), "vs baseline", "what", "commit"],
    rows: shown.map((run) => rowOf(session, run)),
    truncated: runs.length > shown.length,
  };
}

/** The session facts every tool answer carries. */
export const facts = (session: Session) => ({
  session: session.name,
  segment: session.segment,
  branch: session.branch,
  baselineCommit: session.baselineCommit,
});
