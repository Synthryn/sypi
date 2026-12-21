import { join } from "node:path";
import { clip, type PluginHostJson } from "@synthryn/sypi/sdk/host";
import { argvOf } from "./check.ts";
import type { Host } from "./host.ts";
import { numberOf, type Metric } from "./metric.ts";
import { settingsOf, type Settings } from "./settings.ts";
import { diff, scan, type Snapshot } from "./snapshot.ts";

export const TOOL = "ratchet";
const ACTIONS = ["start", "measure", "status", "stop"];
const KEYS = ["action", "target", "budget"];
const WRITE_MS = 120_000;

interface State {
  readonly argv: string[];
  readonly direction: Settings["ratchetDirection"];
  readonly timeout: number;
  readonly target: number | undefined;
  readonly budget: number;
  readonly first: number;
  best: number;
  iterations: number;
  kept: number;
  reverted: number;
  snapshot: Snapshot;
  /** Why the ratchet ended; undefined while it is open. */
  ended: string | undefined;
}

const say = (ok: boolean, summary: string): PluginHostJson => ({
  type: "ratchet",
  ok,
  summary: clip(summary, 1500),
});

const names = (paths: readonly string[]) =>
  paths.slice(0, 8).join(", ") + (paths.length > 8 ? `, and ${paths.length - 8} more` : "");

/**
 * Measured improvement: the model edits in its own turns; each `measure` runs the person's metric command and
 * keeps the edits when the number improved, or puts back the files it changed since the last kept point.
 */
export class Ratchet {
  private readonly states = new Map<string, State>();
  constructor(
    private readonly host: Host,
    private readonly metric: Metric,
    private readonly workspace: string,
  ) {}

  async invoke(
    occurrenceId: string,
    session: string,
    input: PluginHostJson,
    signal: AbortSignal,
  ): Promise<PluginHostJson> {
    const settings = settingsOf(await this.host.configuration(occurrenceId));
    try {
      if (!settings.ratchetEnabled) throw new Error("The ratchet is turned off in the settings.");
      if (input === null || typeof input !== "object" || "length" in input)
        throw new Error("Invalid input.");
      for (const key of Object.keys(input))
        if (!KEYS.includes(key)) throw new Error(`Unknown argument “${key}”.`);
      const { action, target, budget } = input;
      if (typeof action !== "string" || !ACTIONS.includes(action))
        throw new Error(`action is one of ${ACTIONS.join(", ")}.`);
      if (target !== undefined && (typeof target !== "number" || !Number.isFinite(target)))
        throw new Error("target is a number.");
      if (budget !== undefined && !(Number.isSafeInteger(budget) && Number(budget) >= 1))
        throw new Error("budget is a whole number of measurements, at least 1.");
      const state = this.states.get(session);
      if (action === "start")
        return say(true, await this.start(session, settings, state, signal, target, budget));
      if (!state) throw new Error("No ratchet is open: call start first.");
      if (action === "status") return say(true, this.status(state));
      if (action === "stop") {
        this.states.delete(session);
        return say(true, `Ratchet stopped. ${this.status(state)} The files are left as they are.`);
      }
      return say(true, await this.measure(occurrenceId, state, signal));
    } catch (error) {
      return say(false, error instanceof Error ? error.message : String(error));
    }
  }

  private status(s: State): string {
    const better = s.direction === "lower" ? "lower" : "higher";
    return (
      `Best ${s.best} (started at ${s.first}; ${better} is better); ${s.iterations} of ${s.budget} measurements: ` +
      `${s.kept} kept, ${s.reverted} reverted.` +
      (s.target === undefined ? "" : ` Target ${s.target}.`) +
      (s.ended ? ` Ended: ${s.ended}.` : "")
    );
  }

  private async read(s: Pick<State, "argv" | "timeout">, signal: AbortSignal): Promise<number> {
    const run = await this.metric(s.argv, this.workspace, s.timeout * 1000, signal);
    if (run.failure !== "") throw new Error(`The metric command failed (${run.failure}).`);
    const value = numberOf(run.output);
    if (value === undefined)
      throw new Error(
        `No number in the metric output; it must print a "METRIC <n>" line or end with a number. Last output: ${clip(run.output.trim().slice(-200), 200)}`,
      );
    return value;
  }

  private async start(
    session: string,
    settings: Settings,
    open: State | undefined,
    signal: AbortSignal,
    target: unknown,
    budget: unknown,
  ): Promise<string> {
    if (open && !open.ended) throw new Error("A ratchet is open: stop it before starting another.");
    const argv = argvOf(settings.ratchetCommand);
    if (argv.length === 0)
      throw new Error("No metric command is set: the person sets it in the loop settings.");
    const first = await this.read({ argv, timeout: settings.ratchetTimeout }, signal);
    // After the baseline run, so what the metric command writes is not taken for the model's edits.
    const snapshot = scan(this.workspace);
    const state: State = {
      argv,
      direction: settings.ratchetDirection,
      timeout: settings.ratchetTimeout,
      target: typeof target === "number" ? target : undefined,
      budget: Math.min(Number(budget ?? Infinity), settings.ratchetMaxIterations),
      first,
      best: first,
      iterations: 0,
      kept: 0,
      reverted: 0,
      snapshot,
      ended: undefined,
    };
    if (this.reached(state, first)) state.ended = "the target is already met";
    this.states.set(session, state);
    return `Ratchet open. Baseline ${first}. ${this.status(state)} Edit, then call measure.`;
  }

  private better(s: State, value: number): boolean {
    return s.direction === "lower" ? value < s.best : value > s.best;
  }
  private reached(s: State, value: number): boolean {
    return (
      s.target !== undefined && (s.direction === "lower" ? value <= s.target : value >= s.target)
    );
  }

  private async measure(occurrenceId: string, s: State, signal: AbortSignal): Promise<string> {
    if (s.ended) throw new Error(`The ratchet ended (${s.ended}): start a new one.`);
    const before = scan(this.workspace);
    const changes = diff(s.snapshot, before);
    const changed = [...changes.modified, ...changes.added, ...changes.deleted];
    if (changed.length === 0) throw new Error("No file changed since the last kept point.");
    const value = await this.read(s, signal);
    // Files the metric command itself rewrote are not the model's: they are never restored.
    const after = scan(this.workspace);
    s.iterations++;
    let report: string;
    if (this.better(s, value)) {
      s.snapshot = after;
      s.kept++;
      report = `Kept: ${value} beats ${s.best}. ${changed.length} changed files are the new baseline.`;
      s.best = value;
    } else {
      const lost = [...changes.modified, ...changes.deleted].filter(
        (path) => s.snapshot.get(path)?.text === undefined,
      );
      if (lost.length > 0) {
        s.iterations--;
        throw new Error(
          `${value} is not better than ${s.best}, but ${names(lost)} cannot be restored (binary or over 1 MiB), so nothing was reverted.`,
        );
      }
      s.reverted++;
      report = await this.revert(occurrenceId, s, value, changes, before, after);
    }
    if (this.reached(s, value)) s.ended = "the target was reached";
    else if (s.iterations >= s.budget) s.ended = "the budget is used up";
    return `${report} ${this.status(s)}`;
  }

  private async revert(
    occurrenceId: string,
    s: State,
    value: number,
    changes: ReturnType<typeof diff>,
    before: Snapshot,
    after: Snapshot,
  ): Promise<string> {
    const restored: string[] = [];
    const failed: string[] = [];
    for (const path of [...changes.modified, ...changes.deleted]) {
      const text = s.snapshot.get(path)?.text ?? "";
      const result = await this.host.effect(
        occurrenceId,
        {
          kind: "workspace.write",
          path: join(this.workspace, path),
          expectedDigest: after.get(path)?.digest ?? null,
          newText: text,
        },
        WRITE_MS,
      );
      (result.status === "completed" ? restored : failed).push(path);
    }
    // What the metric command rewrote becomes the baseline, so the next measurement does not attribute it to the model.
    const model = new Set([...changes.modified, ...changes.added, ...changes.deleted]);
    for (const path of new Set([...before.keys(), ...after.keys()])) {
      if (model.has(path) || before.get(path)?.digest === after.get(path)?.digest) continue;
      const now = after.get(path);
      if (now) s.snapshot.set(path, now);
      else s.snapshot.delete(path);
    }
    return (
      `Reverted: ${value} is not better than ${s.best}. Restored ${names(restored) || "nothing"}.` +
      (failed.length > 0
        ? ` Could not restore ${names(failed)} (refused or changed); fix by hand.`
        : "") +
      (changes.added.length > 0
        ? ` New files stay, as a restore cannot delete: ${names(changes.added)}.`
        : "")
    );
  }
}
