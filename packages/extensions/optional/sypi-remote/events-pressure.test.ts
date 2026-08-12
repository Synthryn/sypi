import type { ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import {
  classifyRemoteEvent,
  MAX_EVENT_FRAME_BYTES,
  MAX_REPLAY_BYTES,
  MAX_REPLAY_EVENTS,
  MAX_STREAM_QUEUE_BYTES,
  RemoteEventHub,
} from "./src/events.ts";
import { matches, RemoteEventSchema } from "./src/protocol.ts";

class FakeResponse {
  readonly writes: string[] = [];
  readonly callbacks = new Map<string, () => void>();
  blocked: boolean;
  destroyed = false;

  constructor(blocked = false) {
    this.blocked = blocked;
  }

  writeHead(): void {}

  write(value: string): boolean {
    this.writes.push(value);
    return !this.blocked;
  }

  once(event: string, callback: () => void): this {
    this.callbacks.set(event, callback);
    return this;
  }

  destroy(): this {
    this.destroyed = true;
    this.callbacks.get("close")?.();
    return this;
  }

  drain(): void {
    this.blocked = false;
    this.callbacks.get("drain")?.();
  }
}

function open(response: FakeResponse, events: RemoteEventHub, after = 0): void {
  events.open(response as unknown as ServerResponse, "device", after);
}

function eventFrames(response: FakeResponse): readonly string[] {
  return response.writes.filter((write) => write.startsWith("id: "));
}

describe("remote event pressure", () => {
  it("classifies streaming updates and bounds serialized payload frames", () => {
    expect(classifyRemoteEvent("message.updated")).toBe("transient");
    expect(classifyRemoteEvent("tool.updated")).toBe("transient");
    expect(classifyRemoteEvent("terminal.output")).toBe("replayable");
    expect(classifyRemoteEvent("agent.ended")).toBe("replayable");
    const events = new RemoteEventHub({
      now: () => "2026-01-01T00:00:00.000Z",
      heartbeatMs: 0,
    });
    const response = new FakeResponse();
    open(response, events);
    events.publish("message.updated", { partial: "x".repeat(MAX_EVENT_FRAME_BYTES * 4) });
    events.publish("message.ended", { content: "done" });
    const frames = eventFrames(response);
    expect(frames).toHaveLength(2);
    expect(
      Math.max(...frames.map((frame) => Buffer.byteLength(frame, "utf8"))),
    ).toBeLessThanOrEqual(MAX_EVENT_FRAME_BYTES);
    expect(frames[0]).toContain("message.updated");
    expect(frames[1]).toContain("message.ended");
    events.close();
  });

  it("replays terminal output emitted while a device reconnects", () => {
    const events = new RemoteEventHub({
      now: () => "2026-01-01T00:00:00.000Z",
      heartbeatMs: 0,
    });
    const checkpoint = events.publish("session.started", { id: "session" });
    events.publish("terminal.output", { id: "terminal", text: "offline output" });
    const response = new FakeResponse();
    open(response, events, checkpoint.revision);
    expect(eventFrames(response)).toHaveLength(1);
    expect(eventFrames(response)[0]).toContain('"type":"terminal.output"');
    expect(eventFrames(response)[0]).toContain("offline output");
    events.close();
  });

  it("keeps replay bytes bounded and preserves gap recovery after 10k events", () => {
    const events = new RemoteEventHub({
      now: () => "2026-01-01T00:00:00.000Z",
      heartbeatMs: 0,
    });
    const responses = Array.from({ length: 8 }, () => new FakeResponse());
    for (const response of responses) open(response, events);
    for (let index = 0; index < 10_000; index += 1) {
      events.publish("agent.ended", { agentId: `agent-${index}`, status: "done" });
    }
    for (const response of responses) {
      const frames = eventFrames(response);
      expect(frames).toHaveLength(10_000);
      expect(
        frames.every((frame) => Buffer.byteLength(frame, "utf8") <= MAX_EVENT_FRAME_BYTES),
      ).toBe(true);
    }
    const recovered = new FakeResponse();
    open(recovered, events, 1);
    const recoveredFrames = eventFrames(recovered);
    expect(recoveredFrames.filter((frame) => frame.includes('"type":"gap"'))).toHaveLength(1);
    expect(recoveredFrames.filter((frame) => !frame.includes('"type":"gap"'))).toHaveLength(
      MAX_REPLAY_EVENTS,
    );
    expect(
      recoveredFrames
        .filter((frame) => !frame.includes('"type":"gap"'))
        .reduce((total, frame) => total + Buffer.byteLength(frame, "utf8"), 0),
    ).toBeLessThanOrEqual(MAX_REPLAY_BYTES);
    events.close();
  });

  it("drops transient pressure, drains queued frames, and closes durable overflow", () => {
    const events = new RemoteEventHub({
      now: () => "2026-01-01T00:00:00.000Z",
      heartbeatMs: 0,
    });
    const response = new FakeResponse(true);
    open(response, events);
    for (let index = 0; index < 10_000; index += 1) {
      events.publish("message.updated", { partial: `delta-${index}` });
    }
    expect(response.destroyed).toBe(false);
    events.publish("message.ended", { content: "done" });
    response.drain();
    expect(response.destroyed).toBe(false);
    expect(eventFrames(response).some((frame) => frame.includes("message.ended"))).toBe(true);

    const overflow = new FakeResponse(true);
    const pressure = new RemoteEventHub({
      now: () => "2026-01-01T00:00:00.000Z",
      heartbeatMs: 0,
    });
    open(overflow, pressure);
    for (let index = 0; index < 10_000 && !overflow.destroyed; index += 1) {
      pressure.publish("agent.ended", { agentId: `agent-${index}` });
    }
    expect(overflow.destroyed).toBe(true);
    expect(MAX_STREAM_QUEUE_BYTES).toBeGreaterThan(MAX_EVENT_FRAME_BYTES);
    events.close();
    pressure.close();
  });

  it("accepts only the bounded event envelope in the protocol schema", () => {
    expect(
      matches(RemoteEventSchema, {
        revision: 1,
        timestamp: "2026-01-01T00:00:00.000Z",
        type: "message.ended",
        payload: { content: "done" },
      }),
    ).toBe(true);
    expect(
      matches(RemoteEventSchema, {
        revision: 1,
        timestamp: "2026-01-01T00:00:00.000Z",
        type: "message.ended",
        payload: {},
        extra: true,
      }),
    ).toBe(false);
  });
});
