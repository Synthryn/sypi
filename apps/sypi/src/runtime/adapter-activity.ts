import type { RunActivityView } from "../../../../packages/client/src/run-activity.ts";
import type { Entities } from "../state/entities.ts";
import type { UiEvent } from "../state/events.ts";

type Draft<E> = E extends UiEvent ? Omit<E, "sessionId" | "seq"> : never;

/** The events that bring a session's todos, intent, asks, background jobs and tool timing up to date. */
export function activityEvents(
  activity: RunActivityView,
  entities: Entities,
  sessionId: string,
  emit: (event: Draft<UiEvent>) => void,
): void {
  const known = entities.activity[sessionId];
  const todos = activity.todos;
  if (JSON.stringify(todos) !== JSON.stringify(known?.todos ?? [])) {
    emit({ type: "todo.updated", phases: todos });
  }
  if (activity.intent !== null && activity.intent.text !== (known?.intent ?? "")) {
    emit({ type: "run.intent", text: activity.intent.text });
  }
  const waitingAsks = new Set(activity.asks.map((ask) => ask.askId));
  for (const ask of activity.asks) {
    if (entities.asks[ask.askId] !== undefined) continue;
    emit({
      type: "ask.requested",
      askId: ask.askId,
      callId: ask.callId,
      mode: ask.mode,
      question: ask.question,
      options: ask.options,
      recommended: ask.recommended,
      deadline: ask.deadline,
      ...(ask.timeoutAnswersNothing ? { timeoutAnswersNothing: true } : {}),
      ...(ask.origin ? { origin: ask.origin } : {}),
      ...(ask.change ? { change: ask.change } : {}),
    });
  }
  for (const ask of Object.values(entities.asks)) {
    if (ask.sessionId === sessionId && ask.status === "pending" && !waitingAsks.has(ask.id)) {
      emit({ type: "ask.resolved", askId: ask.id });
    }
  }
  for (const job of activity.jobs) {
    const seen = entities.jobs[job.jobId];
    if (seen !== undefined && seen.status !== "running") continue;
    if (seen?.outputBytes === job.outputBytes && seen.status === job.status) continue;
    emit({
      type: "job.updated",
      job: {
        id: job.jobId,
        callId: job.callId,
        label: job.label,
        status: job.status,
        startedAt: job.startedAt,
        endedAt: job.endedAt,
        exitCode: job.exitCode,
        signal: job.signal,
        outputBytes: job.outputBytes,
        tail: job.tail,
      },
    });
  }
  for (const tool of activity.tools) {
    const timing = entities.toolTimings[tool.callId];
    if (timing === undefined) {
      emit({
        type: "tool.started",
        callId: tool.callId,
        tool: tool.tool,
        startedAt: tool.startedAt,
      });
    }
    if (tool.outcome !== null) {
      if (timing === undefined || timing.status === "running") {
        emit({
          type: "tool.finished",
          callId: tool.callId,
          elapsedMs: tool.elapsedMs,
          outcome: tool.outcome,
        });
      }
    } else if (tool.elapsedMs > (timing?.elapsedMs ?? 0)) {
      emit({
        type: "tool.elapsed",
        callId: tool.callId,
        elapsedMs: tool.elapsedMs,
        ...(tool.tail === undefined ? {} : { tail: tool.tail }),
      });
    }
  }
}
