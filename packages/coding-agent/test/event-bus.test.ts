import { describe, expect, it } from "vitest";
import { createEventBus } from "../src/core/event-bus.ts";
import { RuntimeLog } from "../src/core/runtime-log.ts";

describe("event bus", () => {
  it("preserves live subscriber payloads and unsubscribe behavior", async () => {
    const eventBus = createEventBus();
    const received: unknown[] = [];
    const unsubscribe = eventBus.on("status", (data) => {
      received.push(data);
    });

    expect(eventBus.cursor).toBe(0);
    eventBus.emit("status", { state: "running" });
    unsubscribe();
    unsubscribe();
    eventBus.emit("status", { state: "idle" });

    expect(await eventBus.synchronize()).toBe(2);
    expect(received).toEqual([{ state: "running" }]);
  });

  it("replays retained events after a cursor and then follows live events", async () => {
    const eventBus = createEventBus();
    const received: Array<{ cursor: number; data: unknown }> = [];
    eventBus.emit("turn", "first");
    eventBus.emit("other", "ignored");
    eventBus.emit("turn", "second");

    const subscription = eventBus.subscribe(
      "turn",
      ({ cursor, data }) => {
        received.push({ cursor, data });
      },
      { after: 1 },
    );

    expect(await subscription.synced).toEqual({ status: "synced", cursor: 3 });
    expect(received).toEqual([{ cursor: 3, data: "second" }]);

    eventBus.emit("turn", "third");
    expect(await eventBus.synchronize()).toBe(4);
    expect(received).toEqual([
      { cursor: 3, data: "second" },
      { cursor: 4, data: "third" },
    ]);
  });

  it("starts late subscribers at a synchronization barrier without historical delivery", async () => {
    const eventBus = createEventBus();
    const received: string[] = [];
    eventBus.emit("session", "historical");

    const subscription = eventBus.subscribe("session", ({ data }) => {
      if (typeof data === "string") received.push(data);
    });

    expect(await subscription.synced).toEqual({ status: "synced", cursor: 1 });
    expect(received).toEqual([]);

    eventBus.emit("session", "live");
    await eventBus.synchronize();
    expect(received).toEqual(["live"]);
  });

  it("delivers replay and live events in cursor order across asynchronous handlers", async () => {
    const eventBus = createEventBus();
    const order: string[] = [];
    eventBus.emit("ordered", "first");
    eventBus.emit("ordered", "second");

    const subscription = eventBus.subscribe(
      "ordered",
      async ({ cursor }) => {
        order.push(`start:${cursor}`);
        await Promise.resolve();
        order.push(`end:${cursor}`);
      },
      { after: 0 },
    );
    eventBus.emit("ordered", "third");

    expect(await subscription.synced).toEqual({ status: "synced", cursor: 2 });
    expect(order).toEqual(["start:1", "end:1", "start:2", "end:2"]);
    await eventBus.synchronize();
    expect(order).toEqual(["start:1", "end:1", "start:2", "end:2", "start:3", "end:3"]);
  });

  it("reports replay as unavailable when the channel cursor fell out of retention", async () => {
    const eventBus = createEventBus({ replayCapacity: 2 });
    const received: unknown[] = [];
    eventBus.emit("retained", "first");
    eventBus.emit("other", "second");
    eventBus.emit("retained", "third");

    const subscription = eventBus.subscribe(
      "retained",
      ({ data }) => {
        received.push(data);
      },
      { after: 0 },
    );

    expect(await subscription.synced).toEqual({
      status: "replay-unavailable",
      cursor: 3,
      requestedAfter: 0,
      availableAfter: 1,
    });
    eventBus.emit("retained", "fourth");
    await eventBus.synchronize();
    expect(received).toEqual([]);
  });

  it("logs handler failures and continues ordered delivery", async () => {
    const runtimeLog = new RuntimeLog({ now: () => 42 });
    const eventBus = createEventBus({ runtimeLog });
    const received: number[] = [];
    eventBus.subscribe("failure", async ({ cursor }) => {
      if (cursor === 1) throw new Error("first failed");
      received.push(cursor);
    });
    eventBus.on("failure", () => {
      throw new Error("live failed");
    });

    expect(() => eventBus.emit("failure", undefined)).not.toThrow();
    eventBus.emit("failure", undefined);
    await eventBus.synchronize();

    expect(received).toEqual([2]);
    expect(runtimeLog.snapshot()).toMatchObject([
      {
        level: "error",
        source: "event bus",
        message: "handler failed (failure)",
        detail: expect.stringContaining("Error: live failed"),
      },
      {
        level: "error",
        source: "event bus",
        message: "handler failed (failure)",
        detail: expect.stringContaining("Error: live failed"),
      },
      {
        level: "error",
        source: "event bus",
        message: "handler failed (failure)",
        detail: expect.stringContaining("Error: first failed"),
      },
    ]);
  });
});
