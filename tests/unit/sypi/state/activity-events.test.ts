import { describe, expect, it } from "vitest";
import { EMPTY_ENTITIES } from "../../../../apps/sypi/src/state/entities.ts";
import { applyEvents, type UiEvent } from "../../../../apps/sypi/src/state/events.ts";

const s = "s1";
const phases = [{ name: "P", items: [{ content: "a", status: "pending" as const }] }];

describe("activity events", () => {
  it("records intent, todos and tool timing", () => {
    const events: UiEvent[] = [
      { type: "run.intent", sessionId: s, seq: 1, text: "Looking" },
      { type: "todo.updated", sessionId: s, seq: 2, phases },
      { type: "tool.started", sessionId: s, seq: 3, callId: "c", tool: "bash", startedAt: 5 },
      { type: "tool.elapsed", sessionId: s, seq: 4, callId: "c", elapsedMs: 900 },
    ];
    const state = applyEvents(EMPTY_ENTITIES, events);
    expect(state.activity[s]).toEqual({ id: s, intent: "Looking", todos: phases });
    expect(state.toolTimings["c"]).toMatchObject({
      tool: "bash",
      elapsedMs: 900,
      status: "running",
    });
    const done = applyEvents(state, [
      {
        type: "tool.finished",
        sessionId: s,
        seq: 5,
        callId: "c",
        elapsedMs: 1000,
        outcome: "failed",
      },
      { type: "tool.elapsed", sessionId: s, seq: 6, callId: "c", elapsedMs: 5000 },
    ]);
    expect(done.toolTimings["c"]).toMatchObject({ elapsedMs: 1000, status: "failed" });
  });

  it("a replayed suffix changes nothing", () => {
    const events: UiEvent[] = [
      { type: "run.intent", sessionId: s, seq: 1, text: "A" },
      { type: "tool.started", sessionId: s, seq: 2, callId: "c", tool: "bash", startedAt: 5 },
      { type: "todo.updated", sessionId: s, seq: 3, phases },
    ];
    const once = applyEvents(EMPTY_ENTITIES, events);
    expect(applyEvents(once, events)).toBe(once);
    const stale = applyEvents(once, [{ type: "run.intent", sessionId: s, seq: 1, text: "Z" }]);
    expect(stale.activity[s]?.intent).toBe("A");
  });

  it("keeps untouched entities by identity", () => {
    const once = applyEvents(EMPTY_ENTITIES, [
      { type: "tool.started", sessionId: s, seq: 1, callId: "c", tool: "bash", startedAt: 5 },
    ]);
    const next = applyEvents(once, [{ type: "run.intent", sessionId: s, seq: 2, text: "B" }]);
    expect(next.toolTimings["c"]).toBe(once.toolTimings["c"]);
  });

  it("keeps a job's latest report, ignores reports after it ended, and a replay changes nothing", () => {
    const job = {
      id: "j",
      callId: "c",
      label: "pnpm test",
      startedAt: 1,
      signal: null,
      outputBytes: 0,
      tail: "",
    };
    const events: UiEvent[] = [
      {
        type: "job.updated",
        sessionId: s,
        seq: 1,
        job: { ...job, status: "running", endedAt: null, exitCode: null },
      },
      {
        type: "job.updated",
        sessionId: s,
        seq: 2,
        job: { ...job, status: "exited", endedAt: 4, exitCode: 1, outputBytes: 7 },
      },
      {
        type: "job.updated",
        sessionId: s,
        seq: 3,
        job: { ...job, status: "running", endedAt: null, exitCode: null, outputBytes: 9 },
      },
    ];
    const once = applyEvents(EMPTY_ENTITIES, events);
    expect(once.jobs["j"]).toMatchObject({ status: "exited", exitCode: 1, outputBytes: 7 });
    expect(applyEvents(once, events)).toBe(once);
  });
});
