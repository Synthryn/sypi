import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { capStderrBuffer, terminateChildProcess } from "../src/rpc-process.ts";

const TIMEOUT_MS = 1_000;

/** A child whose exit is driven by the test rather than by the OS. */
class FakeChild extends EventEmitter {
  readonly signals: NodeJS.Signals[] = [];

  kill(signal: NodeJS.Signals): boolean {
    this.signals.push(signal);
    return true;
  }
}

function settled(promise: Promise<void>): { isSettled: () => boolean; promise: Promise<void> } {
  let done = false;
  const tracked = promise.then(() => {
    done = true;
    return undefined;
  });
  return { isSettled: () => done, promise: tracked };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("terminateChildProcess", () => {
  it("sends SIGTERM and resolves on exit without escalating", async () => {
    vi.useFakeTimers();
    const child = new FakeChild();

    const termination = terminateChildProcess(child, TIMEOUT_MS);
    expect(child.signals).toEqual(["SIGTERM"]);

    child.emit("exit", 0, null);
    await termination;

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS * 3);
    expect(child.signals).toEqual(["SIGTERM"]);
  });

  // Without the escalation a child that traps SIGTERM hangs `dispose`, and
  // through it `stopInstance` and the whole server shutdown, with no bound.
  it("escalates to SIGKILL when the child ignores SIGTERM", async () => {
    vi.useFakeTimers();
    const child = new FakeChild();

    const termination = settled(terminateChildProcess(child, TIMEOUT_MS));

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
    expect(child.signals).toEqual(["SIGTERM"]);
    expect(termination.isSettled()).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(child.signals).toEqual(["SIGTERM", "SIGKILL"]);

    child.emit("exit", null, "SIGKILL");
    await termination.promise;
  });

  it("stops waiting on a child that outlives SIGKILL", async () => {
    vi.useFakeTimers();
    const child = new FakeChild();

    const termination = settled(terminateChildProcess(child, TIMEOUT_MS));

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    expect(termination.isSettled()).toBe(false);

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    await termination.promise;
  });

  // A child that never spawned emits `error` and no `exit` at all, so a wait
  // registered only on `exit` never returns.
  it("resolves on an error that is never followed by an exit", async () => {
    vi.useFakeTimers();
    const child = new FakeChild();

    const termination = terminateChildProcess(child, TIMEOUT_MS);
    child.emit("error", new Error("spawn ENOENT"));
    await termination;

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS * 3);
    expect(child.signals).toEqual(["SIGTERM"]);
  });

  it("registers both resolvers before signalling, so an immediate exit is not missed", async () => {
    vi.useFakeTimers();
    const child = new FakeChild();
    child.kill = (signal: NodeJS.Signals): boolean => {
      child.signals.push(signal);
      child.emit("exit", 0, null);
      return true;
    };

    await terminateChildProcess(child, TIMEOUT_MS);

    expect(child.signals).toEqual(["SIGTERM"]);
  });

  it("leaves no listener behind for the next termination", async () => {
    vi.useFakeTimers();
    const child = new FakeChild();

    const termination = terminateChildProcess(child, TIMEOUT_MS);
    child.emit("exit", 0, null);
    await termination;

    expect(child.listenerCount("exit")).toBe(0);
    expect(child.listenerCount("error")).toBe(0);
  });
});

describe("capStderrBuffer", () => {
  it("keeps everything while the buffer is small", () => {
    expect(capStderrBuffer("first", " second")).toBe("first second");
  });

  it("bounds a chatty child and keeps the newest output", () => {
    let buffer = "";
    for (let write = 0; write < 200; write += 1) {
      buffer = capStderrBuffer(buffer, `${"x".repeat(1024)}\n`);
    }
    buffer = capStderrBuffer(buffer, "the last thing it said");

    expect(buffer.length).toBeLessThanOrEqual(64 * 1024);
    expect(buffer.endsWith("the last thing it said")).toBe(true);
  });
});
