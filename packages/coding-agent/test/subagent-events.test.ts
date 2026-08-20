import { describe, expect, it } from "vitest";
import {
  createSubagentEventBuffer,
  type SubagentEvent,
  type SubagentEventEnvelope,
} from "../src/core/subagent-events.ts";
import type { SubagentStatus } from "../src/core/subagent-facade.ts";

function progress(summary: string): SubagentEvent {
  return { type: "progress", summary };
}

describe("subagent event buffer", () => {
  it("assigns monotonic sequences and keeps published snapshots immutable", () => {
    const buffer = createSubagentEventBuffer({ runId: "agent-1" });
    const mutable = { type: "progress" as const, summary: "before" };
    const first = buffer.publish(mutable);
    mutable.summary = "after";
    const second = buffer.publish(progress("second"));

    expect(first.sequence).toBe(1);
    expect(second.sequence).toBe(2);
    expect(first.event).toEqual({ type: "progress", summary: "before" });
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.event)).toBe(true);

    const snapshot = buffer.snapshot();
    expect(snapshot).toEqual([first, second]);
    expect(Object.isFrozen(snapshot)).toBe(true);
  });

  it("deep-freezes nested handoff and artifact payloads", () => {
    const event = createSubagentEventBuffer({ runId: "agent-nested" }).publish({
      type: "finished",
      status: "done",
      handoff: {
        version: 1,
        status: "done",
        summary: "ready",
        findings: ["one"],
        nextSteps: ["ship"],
        confidence: "high",
        artifacts: [{ type: "file", path: "README.md" }],
      },
    });
    if (event.event.type !== "finished") throw new Error("finished event missing");

    expect(Object.isFrozen(event.event.handoff)).toBe(true);
    expect(Object.isFrozen(event.event.handoff?.findings)).toBe(true);
    expect(Object.isFrozen(event.event.handoff?.artifacts)).toBe(true);
    expect(Object.isFrozen(event.event.handoff?.artifacts[0])).toBe(true);
  });

  it("replays events after a cursor and then follows live events", () => {
    const buffer = createSubagentEventBuffer({ runId: "agent-2" });
    buffer.publish({ type: "started", name: "coder", task: "inspect" });
    buffer.publish(progress("reading"));
    buffer.publish(progress("finished reading"));
    const received: Array<SubagentEventEnvelope> = [];

    const subscription = buffer.subscribe((event) => received.push(event), { after: 1 });

    expect(subscription.replay).toMatchObject({
      status: "synced",
      cursor: 3,
      availableAfter: 0,
    });
    expect(received.map((event) => event.sequence)).toEqual([2, 3]);

    buffer.publish(progress("live"));
    expect(received.map((event) => event.sequence)).toEqual([2, 3, 4]);
    subscription.unsubscribe();
    subscription.unsubscribe();
    buffer.publish(progress("ignored"));
    expect(received.map((event) => event.sequence)).toEqual([2, 3, 4]);
  });

  it("keeps synchronous publications during replay ordered and observable", () => {
    const buffer = createSubagentEventBuffer({ runId: "agent-reentrant" });
    buffer.publish(progress("one"));
    buffer.publish(progress("two"));
    buffer.publish(progress("three"));
    const received: number[] = [];

    buffer.subscribe(
      (event) => {
        received.push(event.sequence);
        if (event.sequence === 2) buffer.publish(progress("live during replay"));
      },
      { after: 1 },
    );

    expect(received).toEqual([2, 3, 4]);
  });

  it("keeps live publications ordered for every subscriber during reentrant publish", () => {
    const buffer = createSubagentEventBuffer({ runId: "agent-live-reentrant" });
    const firstReceived: number[] = [];
    const secondReceived: number[] = [];

    buffer.subscribe((event) => {
      firstReceived.push(event.sequence);
      if (event.sequence === 1) buffer.publish(progress("two"));
    });
    buffer.subscribe((event) => secondReceived.push(event.sequence));

    buffer.publish(progress("one"));

    expect(firstReceived).toEqual([1, 2]);
    expect(secondReceived).toEqual([1, 2]);
  });

  it("isolates throwing subscribers and reports failures without losing terminal events", () => {
    const failures: Array<{ sequence: number; phase: "replay" | "live"; error: unknown }> = [];
    const buffer = createSubagentEventBuffer({
      runId: "agent-errors",
      onDeliveryError: (failure) =>
        failures.push({ sequence: failure.sequence, phase: failure.phase, error: failure.error }),
    });
    const received: number[] = [];
    buffer.subscribe(() => {
      throw new Error("subscriber failed");
    });
    buffer.subscribe((event) => received.push(event.sequence));

    buffer.publish({ type: "status-changed", status: "running" });
    buffer.publish({ type: "finished", status: "done", result: "complete" });

    expect(received).toEqual([1, 2]);
    expect(failures.map(({ sequence, phase }) => ({ sequence, phase }))).toEqual([
      { sequence: 1, phase: "live" },
      { sequence: 2, phase: "live" },
    ]);
    expect(failures[0]?.error).toEqual(new Error("subscriber failed"));
  });

  it("isolates throwing replay handlers and remains subscribed for live events", () => {
    const failures: number[] = [];
    const buffer = createSubagentEventBuffer({
      runId: "agent-replay-errors",
      onDeliveryError: (failure) => failures.push(failure.sequence),
    });
    buffer.publish(progress("one"));
    buffer.publish(progress("two"));
    const received: number[] = [];

    const subscription = buffer.subscribe(
      (event) => {
        received.push(event.sequence);
        throw new Error("replay subscriber failed");
      },
      { after: 0 },
    );
    buffer.publish(progress("live"));

    expect(subscription.replay.status).toBe("synced");
    expect(received).toEqual([1, 2, 3]);
    expect(failures).toEqual([1, 2, 3]);
  });

  it("reports when a requested cursor has fallen out of the bounded replay window", () => {
    const buffer = createSubagentEventBuffer({ runId: "agent-3", replayCapacity: 2 });
    buffer.publish(progress("one"));
    buffer.publish(progress("two"));
    buffer.publish(progress("three"));

    expect(buffer.replay(0)).toEqual({
      status: "replay-unavailable",
      cursor: 3,
      requestedAfter: 0,
      availableAfter: 1,
      events: [],
    });
    expect(buffer.replay(1)).toMatchObject({
      status: "synced",
      cursor: 3,
      availableAfter: 1,
      events: [{ sequence: 2 }, { sequence: 3 }],
    });

    const received: number[] = [];
    const subscription = buffer.subscribe((event) => received.push(event.sequence), { after: 0 });
    expect(subscription.replay.status).toBe("replay-unavailable");
    expect(received).toEqual([]);
    buffer.publish(progress("four"));
    expect(received).toEqual([4]);
  });

  it("supports a zero-retention live-only buffer", () => {
    const buffer = createSubagentEventBuffer({ runId: "agent-4", replayCapacity: 0 });
    const received: number[] = [];
    const subscription = buffer.subscribe((event) => received.push(event.sequence), { after: 0 });

    buffer.publish(progress("live"));
    expect(received).toEqual([1]);
    expect(buffer.snapshot()).toEqual([]);
    expect(subscription.replay).toEqual({
      status: "synced",
      cursor: 0,
      availableAfter: 0,
      events: [],
    });
  });

  it("accepts canceled as a terminal run outcome", () => {
    const canceledStatus: SubagentStatus = "canceled";
    const canceled: SubagentEvent = { type: "finished", status: canceledStatus };
    const event = createSubagentEventBuffer({ runId: "agent-5" }).publish(canceled);
    expect(event.event).toEqual(canceled);
  });
});
