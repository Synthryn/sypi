import { describe, expect, it, vi } from "vitest";
import { RuntimeLog, type RuntimeLogEntry, type RuntimeLogLevel } from "../src/core/runtime-log.ts";

describe("RuntimeLog", () => {
  it("records immutable structured entries with normalized display text", () => {
    const log = new RuntimeLog({ now: () => 1_723_456_789 });

    const entry = log.record({
      level: "warning",
      source: "  model\t runtime \n ",
      message: " request   recovered\n cleanly ",
      detail: "attempt 1\n  attempt 2\n",
    });

    expect(entry).toEqual({
      sequence: 1,
      timestamp: 1_723_456_789,
      level: "warning",
      source: "model runtime",
      message: "request recovered cleanly",
      detail: "attempt 1\n  attempt 2\n",
    });
    expect(Object.isFrozen(entry)).toBe(true);
    expect(Object.isFrozen(log.snapshot())).toBe(true);
  });

  it("removes terminal controls while preserving multiline detail", () => {
    const log = new RuntimeLog({ now: () => 10 });

    const entry = log.record({
      level: "error",
      source: "  extension \x1b[31m hook\x1b[0m\u202e ",
      message: " request\u0007 failed ",
      detail: "Error: failed\x1b]2;forged title\x07\r\n\tat hook.ts\u202e:1:1",
    });

    expect(entry).toMatchObject({
      source: "extension hook",
      message: "request failed",
      detail: "Error: failed\n\tat hook.ts :1:1",
    });
    expect(entry.detail).not.toContain("\u001b");
    expect(entry.detail).not.toContain("\u0007");
    expect(entry.detail).not.toContain("\u202e");
  });

  it("keeps a bounded FIFO history and preserves sequence across clear", () => {
    const log = new RuntimeLog({ capacity: 2, now: () => 100 });

    log.record({ level: "debug", source: "test", message: "first" });
    log.record({ level: "info", source: "test", message: "second" });
    log.record({ level: "error", source: "test", message: "third" });

    expect(log.snapshot().map(({ sequence, message }) => ({ sequence, message }))).toEqual([
      { sequence: 2, message: "second" },
      { sequence: 3, message: "third" },
    ]);

    const staleSnapshot = log.snapshot();
    log.clear();
    expect(log.snapshot()).toEqual([]);
    expect(staleSnapshot).toHaveLength(2);
    expect(log.record({ level: "info", source: "test", message: "fourth" }).sequence).toBe(4);
  });

  it.each(["debug", "info", "warning", "error"] satisfies readonly RuntimeLogLevel[])(
    "preserves the %s level discriminant",
    (level) => {
      const log = new RuntimeLog();
      const entry: RuntimeLogEntry = log.record({ level, source: "test", message: level });

      expect(entry.level).toBe(level);
    },
  );

  it("notifies constructor and subscribed listeners until unsubscribe", () => {
    const onEntry = vi.fn<(entry: RuntimeLogEntry) => void>();
    const subscribed = vi.fn<(entry: RuntimeLogEntry) => void>();
    const log = new RuntimeLog({ onEntry });
    const unsubscribe = log.subscribe(subscribed);

    const first = log.record({ level: "info", source: "session", message: "ready" });
    unsubscribe();
    unsubscribe();
    const second = log.record({ level: "debug", source: "session", message: "idle" });

    expect(onEntry).toHaveBeenCalledTimes(2);
    expect(onEntry).toHaveBeenNthCalledWith(1, first);
    expect(onEntry).toHaveBeenNthCalledWith(2, second);
    expect(subscribed).toHaveBeenCalledOnce();
    expect(subscribed).toHaveBeenCalledWith(first);
  });

  it("records before reporting subscriber failures and continues notifying", () => {
    const subscriberError = new Error("listener failed");
    const events: string[] = [];
    const onSubscriberError = vi.fn<(error: unknown, entry: RuntimeLogEntry) => void>(
      (error, entry) => {
        expect(error).toBe(subscriberError);
        expect(entry.message).toBe("kept");
        events.push("reported");
      },
    );
    const log = new RuntimeLog({ onSubscriberError });
    log.subscribe(() => {
      events.push("failing listener");
      throw subscriberError;
    });
    log.subscribe(() => events.push("healthy listener"));

    const entry = log.record({ level: "warning", source: "test", message: "kept" });

    expect(log.snapshot()).toEqual([entry]);
    expect(events).toEqual(["failing listener", "healthy listener", "reported"]);
    expect(onSubscriberError).toHaveBeenCalledOnce();
  });

  it("rethrows an unhandled subscriber failure only after recording and notifying", () => {
    const events: string[] = [];
    const log = new RuntimeLog();
    log.subscribe(() => {
      events.push("failing listener");
      throw new Error("listener failed");
    });
    log.subscribe(() => events.push("healthy listener"));

    expect(() => log.record({ level: "error", source: "test", message: "still recorded" })).toThrow(
      "listener failed",
    );
    expect(events).toEqual(["failing listener", "healthy listener"]);
    expect(log.snapshot()).toHaveLength(1);
  });

  it("preserves Error message, stack, and nested cause detail", () => {
    const cause = new Error("socket closed");
    cause.stack = "Error: socket closed\n    at transport.ts:4:2";
    const error = new Error("request failed", { cause });
    error.stack = "Error: request failed\n    at runtime.ts:8:3";
    const log = new RuntimeLog({ now: () => 200 });

    const entry = log.recordError(" model \n runtime ", error, "warning", " retrying soon ");

    expect(entry).toMatchObject({
      sequence: 1,
      timestamp: 200,
      level: "warning",
      source: "model runtime",
      message: "retrying soon",
    });
    expect(entry.detail).toBe(
      "Error: request failed\n    at runtime.ts:8:3\n" +
        "Caused by:\nError: socket closed\n    at transport.ts:4:2",
    );
  });

  it("normalizes non-Error thrown values and retains them behind a user message", () => {
    const log = new RuntimeLog();

    const direct = log.recordError("tool", "  process\nfailed  ");
    const described = log.recordError("tool", { code: 7 }, "info", "command unavailable");

    expect(direct).toMatchObject({
      level: "error",
      message: "process failed",
    });
    expect(direct).not.toHaveProperty("detail");
    expect(described).toMatchObject({
      level: "info",
      message: "command unavailable",
      detail: "[object Object]",
    });
  });

  it.each([0, -1, 1.5, Number.POSITIVE_INFINITY])("rejects invalid capacity %s", (capacity) => {
    expect(() => new RuntimeLog({ capacity })).toThrow(RangeError);
  });
});
