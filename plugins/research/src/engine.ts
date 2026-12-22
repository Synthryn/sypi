import { NO_WEB, parseFinding, parsePlan } from "./parse.ts";
import { followUpTask, planTask, researchTask, summaryTask } from "./prompts.ts";
import {
  cleanSummary,
  consolidate,
  render,
  type Consolidated,
  type Stop,
  type Sub,
} from "./report.ts";
import type { Source } from "./sources.ts";

export type Role = "planner" | "researcher";
export interface ChildResult {
  readonly ok: boolean;
  readonly text: string;
}
/** What the engine needs of its child workers; a call rejects when it was stopped. */
export interface Children {
  /** Children that may run at once. */
  readonly active: number;
  /** Children the whole research may start. */
  readonly total: number;
  run(role: Role, task: string, signal: AbortSignal): Promise<ChildResult>;
}

export type Phase = "planning" | "researching" | "writing" | "done";
export interface Progress {
  readonly phase: Phase;
  readonly subs: readonly Sub[];
  readonly stop: Stop | undefined;
  /** Children started so far. */
  readonly children: number;
}
export interface Options {
  readonly question: string;
  readonly depth: number;
  readonly breadth: number;
  readonly maxSources: number;
  readonly budgetMs: number;
  readonly writeSummary: boolean;
  readonly children: Children;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ((progress: Progress) => void) | undefined;
}
export interface Result {
  readonly markdown: string;
  readonly sources: readonly Source[];
  readonly consolidated: Consolidated;
  /** The cited summary child's text, when one was written. */
  readonly summary: string | undefined;
  readonly progress: Progress;
  /** Every sub-question was answered and nothing stopped the run. */
  readonly complete: boolean;
}

/** Plans sub-questions, researches them in parallel rounds, and writes the cited report. */
export async function research(options: Options): Promise<Result> {
  const { question, children } = options;
  const subs: Sub[] = [];
  let phase: Phase = "planning";
  let stop: Stop | undefined;
  let started = 0;
  const budget = new AbortController();
  const halt = (why: Stop) => {
    stop ??= why;
    budget.abort();
  };
  const timer = setTimeout(() => halt("budget"), options.budgetMs);
  const cancelled = () => halt("cancelled");
  if (options.signal?.aborted) cancelled();
  options.signal?.addEventListener("abort", cancelled, { once: true });
  const snapshot = (): Progress => ({
    phase,
    subs: subs.map((sub) => ({ ...sub })),
    stop,
    children: started,
  });
  const emit = () => options.onProgress?.(snapshot());

  // The planner, the summary and one follow-up per extra round are kept back from the sub-questions.
  const reserved = 1 + (options.writeSummary ? 1 : 0) + (options.depth - 1);
  const room = () => Math.max(1, children.total - reserved - subs.length);

  const ask = async (role: Role, task: string): Promise<ChildResult | undefined> => {
    if (budget.signal.aborted) return undefined;
    if (started >= children.total) {
      stop ??= "limit";
      return undefined;
    }
    started++;
    try {
      return await children.run(role, task, budget.signal);
    } catch (error) {
      if (budget.signal.aborted) return undefined;
      return { ok: false, text: error instanceof Error ? error.message : String(error) };
    }
  };

  const add = (questions: readonly string[], round: number): Sub[] =>
    questions.map((text) => {
      const sub: Sub = { id: subs.length + 1, round, question: text, state: "queued" };
      subs.push(sub);
      return sub;
    });

  const answer = async (sub: Sub) => {
    sub.state = "running";
    emit();
    const result = await ask("researcher", researchTask(question, sub.question));
    if (!result) {
      sub.state = "skipped";
      sub.note = budget.signal.aborted ? "stopped" : "child limit";
    } else if (!result.ok) {
      sub.state = "failed";
      sub.note = result.text.slice(0, 120) || "the child failed";
    } else if (result.text.trim().startsWith(NO_WEB)) {
      sub.state = "failed";
      sub.note = "no web search or fetch tool";
      halt("no-web");
    } else {
      const finding = parseFinding(result.text);
      sub.state = finding.answer === "" ? "failed" : "done";
      if (finding.answer === "") sub.note = "empty answer";
      else sub.finding = finding;
    }
    emit();
  };

  const round = async (batch: readonly Sub[]) => {
    let next = 0;
    const worker = async () => {
      for (;;) {
        const sub = batch[next++];
        if (!sub) return;
        if (budget.signal.aborted) {
          sub.state = "skipped";
          sub.note = "stopped";
          continue;
        }
        await answer(sub);
      }
    };
    await Promise.all(Array.from({ length: Math.min(children.active, batch.length) }, worker));
  };

  try {
    emit();
    const wanted = Math.min(options.breadth, room());
    const planned = await ask("planner", planTask(question, wanted));
    const plan = planned?.ok ? parsePlan(planned.text, wanted) : [];
    phase = "researching";
    let batch = add(plan.length > 0 ? plan : [question], 1);
    for (let at = 1; batch.length > 0; at++) {
      emit();
      await round(batch);
      if (at >= options.depth || budget.signal.aborted || started >= children.total - 1) break;
      const found = subs.flatMap((sub) =>
        sub.state === "done" && sub.finding
          ? [{ question: sub.question, answer: sub.finding.answer }]
          : [],
      );
      if (found.length === 0) break;
      const more = Math.min(options.breadth, room());
      const followed = await ask("planner", followUpTask(question, found, more));
      batch = add(
        followed?.ok
          ? parsePlan(
              followed.text,
              more,
              subs.map((sub) => sub.question),
            )
          : [],
        at + 1,
      );
    }
    const consolidated = consolidate(subs, options.maxSources);
    let summary: string | undefined;
    if (
      options.writeSummary &&
      consolidated.sections.length > 0 &&
      !budget.signal.aborted &&
      started < children.total
    ) {
      phase = "writing";
      emit();
      const written = await ask(
        "planner",
        summaryTask(question, consolidated.sections, consolidated.sources),
      );
      if (written?.ok && written.text.trim() !== "")
        summary = cleanSummary(written.text, consolidated.sources.length);
    }
    phase = "done";
    emit();
    const complete = stop === undefined && subs.every((sub) => sub.state === "done");
    return {
      markdown: render({ question, subs, consolidated, summary, stop }),
      sources: consolidated.sources,
      consolidated,
      summary,
      progress: snapshot(),
      complete,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", cancelled);
  }
}
