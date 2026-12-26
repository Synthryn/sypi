import {
  addSpend,
  clip,
  NO_SPEND,
  overBudget,
  spendText,
  type PluginHostScope,
  type Spend,
} from "@synthryn/sypi/sdk/host";
import { argvOf, type Check } from "./check.ts";
import type { Host } from "./host.ts";
import { settingsOf, type Settings } from "./settings.ts";
import type { Paused, Store } from "./state.ts";

const DONE = "LOOP_DONE";
export const USAGE = "Use /loop [interval] <prompt>, /loop continue, /loop stop or /loop";
const INTERVAL = /^(\d{1,5})([smh])\s+(\S[\s\S]*)$/u;
const MIN_INTERVAL = 10;
const MAX_INTERVAL = 86_400;
const UNIT = { s: 1, m: 60, h: 3600 } as const;

/** `interval` is in seconds. */
function parseInterval(said: string): { interval?: number; prompt: string } {
  const match = INTERVAL.exec(said);
  if (match === null) return { prompt: said };
  const interval = Number(match[1]) * UNIT[match[2] as keyof typeof UNIT];
  if (interval < MIN_INTERVAL || interval > MAX_INTERVAL)
    throw new Error("The interval must be from 10s to 24h, e.g. /loop 5m <prompt>");
  return { interval, prompt: match[3] ?? "" };
}

const pause = async (ms: number, signal: AbortSignal): Promise<void> => {
  if (signal.aborted) return;
  const { promise, resolve } = Promise.withResolvers<void>();
  const timer = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => resolve(), { once: true });
  await promise;
  clearTimeout(timer);
};
const MODEL_MS = 120_000;
const REPLY_CHARS = 1500;
const reported = new RegExp(`^\\W*${DONE}\\W*$`, "mu");

const isDone = (reply: string): boolean => reported.test(reply);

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
    private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void> = pause,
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
      let parsed: { interval?: number; prompt: string };
      try {
        parsed = parseInterval(said);
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      state = {
        prompt: parsed.prompt,
        runs: 0,
        elapsed: 0,
        lastReply: "",
        spend: NO_SPEND,
        ...(parsed.interval === undefined
          ? {}
          : { interval: parsed.interval, delay: parsed.interval }),
      };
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
      ? { text: value["text"], value }
      : { text: "", value };
  }

  private async run(
    occurrenceId: string,
    session: string,
    start: Paused,
    settings: Settings,
    signal: AbortSignal,
  ): Promise<string> {
    let { runs, elapsed, lastReply } = start;
    let delay = start.delay ?? start.interval;
    const budget = settings.maxMinutes * 60_000;
    const argv = argvOf(settings.checkCommand);
    const began = this.clock();
    const spent = () => elapsed + this.clock() - began;
    let spend: Spend = start.spend ?? NO_SPEND;
    const ended = (why: string) =>
      `Loop ended after ${runs} runs: ${why}. Used ${spendText(spend)}.`;
    for (;;) {
      if (signal.aborted) return ended("interrupted");
      if (runs >= settings.maxRuns) return ended(`reached the limit of ${settings.maxRuns} runs`);
      if (spent() >= budget) return ended(`reached the ${settings.maxMinutes} minute limit`);
      const over = overBudget(spend, settings);
      if (over !== undefined) return ended(over);
      let reply: string;
      try {
        const answer = await this.submit(
          occurrenceId,
          promptFor(start.prompt, runs + 1, settings.maxRuns, settings.between, lastReply),
          Math.min(MODEL_MS, budget - spent()),
          signal,
        );
        reply = answer.text;
        spend = addSpend(spend, answer.value);
      } catch (error) {
        if (signal.aborted) return ended("interrupted");
        runs++;
        return ended(`a run failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      runs++;
      const unchanged = reply.trim() === lastReply;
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
      const more =
        runs < settings.maxRuns && spent() < budget && overBudget(spend, settings) === undefined;
      if (settings.compactBetween && more) {
        // Best effort: a refused or unavailable compaction only means the next run sees the full chat.
        await this.host
          .effect(occurrenceId, { kind: "session.compact" }, 5000, signal)
          .catch(() => undefined);
      }
      if (settings.between === "confirm" && more) {
        this.store.set(session, {
          prompt: start.prompt,
          runs,
          elapsed: spent(),
          lastReply,
          spend,
          ...(start.interval === undefined ? {} : { interval: start.interval, delay }),
        });
        return `Loop paused after ${runs} runs (${spendText(spend)}): /loop continue runs the next, /loop stop ends it.`;
      }
      if (start.interval !== undefined && delay !== undefined && more) {
        // Self-paced: an answer that did not change doubles the wait (up to the cap); a changed one restores the interval.
        delay = !settings.slowdown
          ? start.interval
          : unchanged
            ? Math.min(delay * 2, Math.max(start.interval, settings.maxIntervalMinutes * 60))
            : start.interval;
        await this.sleep(delay * 1000, signal);
      }
    }
  }
}
