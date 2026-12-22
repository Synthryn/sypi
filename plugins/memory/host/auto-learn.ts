import type { PluginHostObserveParams } from "@synthryn/sypi/sdk/host";
import type { Port } from "./recall.ts";
import type { Review } from "./review.ts";
import { STEP_MS, STORE_RECORDS } from "./shared.ts";

/** Id prefix of lessons saved by auto-learn; only the oldest of these is evicted, past `LEARN_MAX`. */
const LEARN_PREFIX = "learn-";
/** Runs whose text is buffered at once; the oldest is forgotten first. */
const MAX_RUNS = 64;
const LEARN_MAX = 32;
const RUN_CHARS = 6000;
const MAX_LESSON = 600;
const NOTHING = "NONE";
/** "None.", "no durable lesson" and the like all mean there is nothing to save. */
const isNothing = (answer: string) =>
  /^(none|nothing|no (durable )?lessons?( to (save|keep))?)$/u.test(
    answer
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim(),
  );
const PROMPT =
  "Below is the text of one coding run between a user and an assistant. If it taught a durable " +
  "fact worth keeping for future sessions (a project convention, a gotcha, a user preference; " +
  "not a step-by-step procedure), " +
  "write exactly one short lesson (under 400 characters, plain prose). Leave out one-off task " +
  `details and anything secret. If there is none, answer exactly ${NOTHING}.\n\n## Run`;

/**
 * `autoLearn` (off by default): when a run ends, one tool-less background model call over its user
 * and assistant text saves at most one lesson; the run itself is untouched. Text is buffered per
 * run id, so only a run that itself committed messages (the user's own run) is learned from.
 */
export class AutoLearn {
  private readonly text = new Map<string, string>();
  constructor(
    private readonly port: Port,
    private readonly review: Review,
  ) {}

  async observe(params: PluginHostObserveParams): Promise<void> {
    const { event, origin, occurrenceId, remainingMs } = params;
    if (origin.profileId !== this.port.instance.profileId || event.context.kind !== "operation")
      return;
    const { scope } = event.context;
    if (event.phase === "message.committed") {
      if (!event.message) return;
      const { runId } = scope;
      const next = `${this.text.get(runId) ?? ""}${event.message.role === "user" ? "User" : "Assistant"}: ${event.message.text}\n`;
      this.text.delete(runId);
      this.text.set(runId, next.slice(-RUN_CHARS * 2));
      for (const old of [...this.text.keys()].slice(0, -MAX_RUNS)) this.text.delete(old);
      return;
    }
    if (event.phase !== "run.settled") return;
    const run = this.text.get(scope.runId);
    this.text.delete(scope.runId);
    if (event.outcome !== "completed" || !run) return;
    try {
      const config = await this.port.settings(occurrenceId, scope);
      if (!config.autoLearn || remainingMs < STEP_MS + 2000) return;
      const answer = (await this.port.effect(
        occurrenceId,
        {
          kind: "model.background",
          role: "memory",
          text: `${PROMPT}\n${run.slice(-RUN_CHARS)}`,
          maxOutputTokens: 300,
        },
        Math.min(STEP_MS, remainingMs - 1000),
      )) as { text?: unknown };
      const lesson = (typeof answer.text === "string" ? answer.text : "").trim();
      if (!lesson || isNothing(lesson)) return;
      const id = `${LEARN_PREFIX}${Date.now().toString(36)}-${scope.runId.slice(0, 8)}`;
      if (config.reviewMined) {
        await this.review.add(occurrenceId, {
          id,
          text: lesson.slice(0, MAX_LESSON),
          source: "auto-learn",
        });
        return;
      }
      const { records } = await this.port.load(occurrenceId);
      const lessons = records
        .filter((record) => record.id.startsWith(LEARN_PREFIX))
        .toSorted((a, b) => (a.writtenBy.writtenAt ?? 0) - (b.writtenBy.writtenAt ?? 0));
      const drop = Math.max(lessons.length + 1 - LEARN_MAX, records.length + 1 - STORE_RECORDS, 0);
      // A store full of the user's own notes gets no lesson rather than losing one.
      if (drop > lessons.length) return;
      for (const old of lessons.slice(0, drop))
        await this.port.remove(occurrenceId, scope, old.id, () => true);
      await this.port.write(
        occurrenceId,
        scope,
        {
          id,
          text: lesson.slice(0, MAX_LESSON),
          source: "auto-learn",
        },
        () => true,
      );
    } catch {
      // A missing capability, model or room costs this run its lesson, never the run.
    }
  }
}
