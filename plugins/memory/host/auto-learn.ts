import type { PluginHostObserveParams } from "sypi/sdk/host";
import type { Port } from "./recall.ts";

/** Id prefix of lessons saved by auto-learn; unlike `auto-` notes they are never evicted automatically. */
export const LEARN_PREFIX = "learn-";
const MAX_SESSIONS = 64;
/** The newest this many characters of the run's text are shown to the model. */
const RUN_CHARS = 6000;
const MAX_LESSON = 600;
/** Time one model call may need (the runtime's 20 s default cap) with margin. */
const STEP_MS = 22_000;
const NOTHING = "NONE";
const PROMPT =
  "Below is the text of one coding run between a user and an assistant. If it taught a durable " +
  "lesson worth keeping for future sessions (a project convention, a gotcha, a user preference), " +
  "write exactly one short lesson (under 400 characters, plain prose). Leave out one-off task " +
  `details and anything secret. If there is none, answer exactly ${NOTHING}.\n\n## Run`;

/**
 * `autoLearn` (off by default): when a run ends, makes one tool-less `model.background` call to the
 * `memory` role over the run's user and assistant text and saves at most one lesson from it. The
 * run itself is untouched: nothing is added to its requests or its output, and the answer `NONE`
 * stores nothing. Runs that did not complete are not learned from.
 */
export class AutoLearn {
  private readonly text = new Map<string, string>();
  constructor(private readonly port: Port) {}

  async observe(params: PluginHostObserveParams): Promise<void> {
    const { event, origin, occurrenceId, remainingMs } = params;
    if (origin.profileId !== this.port.instance.profileId || event.context.kind !== "operation")
      return;
    const { scope } = event.context;
    if (event.phase === "message.committed") {
      if (!event.message) return;
      const { sessionId } = scope;
      const next = `${this.text.get(sessionId) ?? ""}${event.message.role === "user" ? "User" : "Assistant"}: ${event.message.text}\n`;
      this.text.delete(sessionId);
      this.text.set(sessionId, next.slice(-RUN_CHARS * 2));
      for (const old of [...this.text.keys()].slice(0, -MAX_SESSIONS)) this.text.delete(old);
      return;
    }
    if (event.phase !== "run.settled") return;
    const run = this.text.get(scope.sessionId);
    this.text.delete(scope.sessionId);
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
      if (!lesson || lesson === NOTHING) return;
      await this.port.write(
        occurrenceId,
        scope,
        {
          id: `${LEARN_PREFIX}${Date.now().toString(36)}-${scope.runId.slice(0, 8)}`,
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
