import { clip, type PluginHostScope } from "sypi/sdk/host";
import { argvOf, type Check } from "./check.ts";
import type { Host } from "./host.ts";
import { settingsOf, type Settings } from "./settings.ts";
import type { Paused, Store } from "./state.ts";

export const DONE = "LOOP_DONE";
export const USAGE = "Use /loop <prompt>, /loop continue, /loop stop or /loop";
const MODEL_MS = 120_000;
const REPLY_CHARS = 1500;
const reported = new RegExp(`^\\W*${DONE}\\W*$`, "mu");

/** True when the reply holds the done word on a line of its own. */
export const isDone = (reply: string): boolean => reported.test(reply);

const promptFor = (
  prompt: string,
  run: number,
  max: number,
  between: Settings["between"],
  last: string,
) =>
  `[Loop, run ${run} of at most ${max}] ${prompt}\n\n` +
  (between === "continue" && last !== ""
    ? `Your previous answer in this loop ended: ${clip(last, REPLY_CHARS)}\n\n`
    : "") +
  `When nothing more needs doing, put ${DONE} on a line of its own; otherwise do not write it.`;

/** `/loop`: the same prompt run again until a check passes, the model reports done, a limit is hit or the person stops it. */
export class Loop {
  private readonly running = new Map<string, AbortController>();
  constructor(
    private readonly host: Host,
    private readonly store: Store,
    private readonly check: Check,
    private readonly workspace: string,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Stops the loop of `session`; false when none is running. */
  stop(session: string): boolean {
    const found = this.running.get(session);
    found?.abort();
    return found !== undefined;
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    argument: string,
    signal: AbortSignal,
  ): Promise<string> {
    const said = argument.trim();
    const session = scope.sessionId;
    if (said === "stop") {
      const was = this.stop(session) || this.store.get(session) !== undefined;
      this.store.set(session, undefined);
      return was ? "Loop stopped." : "No loop is running.";
    }
    if (this.running.has(session)) return "A loop is already running here: /loop stop ends it.";
    const settings = settingsOf(await this.host.configuration(occurrenceId));
    let state: Paused;
    if (said === "continue") {
      const paused = this.store.get(session);
      if (!paused) return "No loop is waiting. Start one with /loop <prompt>.";
      state = paused;
    } else if (said === "") {
      const paused = this.store.get(session);
      return paused
        ? `Loop paused after ${paused.runs} runs: /loop continue or /loop stop.`
        : `No loop is running. ${USAGE}.`;
    } else {
      state = { prompt: said, runs: 0, elapsed: 0, lastReply: "" };
    }
    this.store.set(session, undefined);
    const own = new AbortController();
    const stopper = () => own.abort();
    signal.addEventListener("abort", stopper, { once: true });
    if (signal.aborted) own.abort();
    this.running.set(session, own);
    try {
      return await this.run(occurrenceId, session, state, settings, own.signal);
    } finally {
      this.running.delete(session);
      signal.removeEventListener("abort", stopper);
    }
  }

  private async submit(occurrenceId: string, text: string, ms: number, signal: AbortSignal) {
    const answer = await this.host.effect(
      occurrenceId,
      { kind: "model.submit", text, admission: "read-only" },
      ms,
      signal,
    );
    if (answer.status !== "completed")
      throw new Error(`${answer.status}${answer.reason ? ` (${answer.reason})` : ""}`);
    const { value } = answer;
    return value !== null &&
      typeof value === "object" &&
      "text" in value &&
      typeof value["text"] === "string"
      ? value["text"]
      : "";
  }

  private async run(
    occurrenceId: string,
    session: string,
    start: Paused,
    settings: Settings,
    signal: AbortSignal,
  ): Promise<string> {
    let { runs, elapsed, lastReply } = start;
    const budget = settings.maxMinutes * 60_000;
    const argv = argvOf(settings.checkCommand);
    const began = this.clock();
    const spent = () => elapsed + this.clock() - began;
    const ended = (why: string) => `Loop ended after ${runs} runs: ${why}.`;
    for (;;) {
      if (signal.aborted) return ended("interrupted");
      if (runs >= settings.maxRuns) return ended(`reached the limit of ${settings.maxRuns} runs`);
      if (spent() >= budget) return ended(`reached the ${settings.maxMinutes} minute limit`);
      let reply: string;
      try {
        reply = await this.submit(
          occurrenceId,
          promptFor(start.prompt, runs + 1, settings.maxRuns, settings.between, lastReply),
          Math.min(MODEL_MS, budget - spent()),
          signal,
        );
      } catch (error) {
        if (signal.aborted) return ended("interrupted");
        runs++;
        return ended(`a run failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      runs++;
      lastReply = reply.trim();
      if (isDone(reply)) return ended("the model reported it is done");
      if (argv.length > 0) {
        const verdict = await this.check(
          argv,
          this.workspace,
          settings.conditionTimeout * 1000,
          signal,
        );
        if (verdict.passed) return ended(`the check passed (${verdict.reason})`);
        if (signal.aborted) return ended("interrupted");
      }
      const more = runs < settings.maxRuns && spent() < budget;
      if (settings.compactBetween && more) {
        // Best effort: a refused or unavailable compaction only means the next run sees the full chat.
        await this.host
          .effect(occurrenceId, { kind: "session.compact" }, 5000, signal)
          .catch(() => undefined);
      }
      if (settings.between === "confirm" && more) {
        this.store.set(session, { prompt: start.prompt, runs, elapsed: spent(), lastReply });
        return `Loop paused after ${runs} runs: /loop continue runs the next, /loop stop ends it.`;
      }
    }
  }
}
