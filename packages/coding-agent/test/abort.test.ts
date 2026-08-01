/**
 * The cancellation tree: abort reaches everything in it, deepest first, and
 * says so honestly when a teardown fails. A scope opened after its parent
 * aborted is born aborted — the race a late-registering tool would otherwise win.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AbortScope,
  createAbortRoot,
  describeReceipt,
  teardownFor,
} from "../../../core/abort.ts";

/** A deterministic clock so `startedAt` never reads the wall clock. */
function fixedClock(): () => number {
  let tick = 0;
  return () => (tick += 1);
}

function root(): AbortScope {
  return createAbortRoot("session", { now: fixedClock() });
}

describe("AbortScope tree", () => {
  it("aborts a request, its tools and its subagents in one walk", async () => {
    const session = root();
    const request = session.child("request", "turn-1");
    const stopped: string[] = [];
    request.child("tool", "bash").onCancel(() => {
      stopped.push("bash");
    });
    request.child("subagent", "reviewer").onCancel(() => {
      stopped.push("reviewer");
    });
    request.child("stream", "assistant").onCancel(() => {
      stopped.push("stream");
    });

    const receipt = await session.abort();

    expect(receipt.cancelled).toEqual({
      request: 1,
      tool: 1,
      subagent: 1,
      stream: 1,
      timer: 0,
    });
    expect(receipt.total).toBe(4);
    expect(receipt.clean).toBe(true);
    expect(stopped.toSorted()).toEqual(["bash", "reviewer", "stream"]);
  });

  it("stops the deepest work before the scope that owns it", async () => {
    const session = root();
    const order: string[] = [];
    const request = session.child("request", "turn-1");
    request.onCancel(() => {
      order.push("request");
    });
    const tool = request.child("tool", "bash");
    tool.onCancel(() => {
      order.push("tool");
    });
    tool.child("stream", "stdout").onCancel(() => {
      order.push("stream");
    });

    await session.abort();

    expect(order).toEqual(["stream", "tool", "request"]);
  });

  it("fires every scope's signal, including one held by a grandchild", async () => {
    const session = root();
    const tool = session.child("request", "turn-1").child("tool", "fetch");
    expect(tool.signal.aborted).toBe(false);
    await session.abort();
    expect(tool.signal.aborted).toBe(true);
  });

  it("returns an already-aborted child when the parent has settled", async () => {
    const session = root();
    await session.abort();
    const late = session.child("tool", "raced");
    expect(late.signal.aborted).toBe(true);
    expect(late.live).toBe(false);
  });

  it("runs a disposer registered on an already-aborted scope immediately", async () => {
    const session = root();
    const tool = session.child("tool", "raced");
    await session.abort();
    let torn = false;
    tool.onCancel(() => {
      torn = true;
    });
    expect(torn).toBe(true);
  });

  it("is idempotent — a second abort finds nothing and stays clean", async () => {
    const session = root();
    session.child("tool", "bash");
    await session.abort();
    const second = await session.abort();
    expect(second.total).toBe(0);
    expect(second.clean).toBe(true);
  });

  it("reports a teardown that throws instead of claiming a clean stop", async () => {
    const session = root();
    const agent = session.child("subagent", "reviewer");
    agent.onCancel(() => {
      throw new Error("child ignored SIGTERM");
    });
    session.child("tool", "bash");

    const receipt = await session.abort();

    expect(receipt.clean).toBe(false);
    expect(receipt.total).toBe(2);
    expect(receipt.failures).toEqual([
      { kind: "subagent", name: "reviewer", reason: "child ignored SIGTERM" },
    ]);
  });

  it("awaits an async teardown before reporting", async () => {
    const session = root();
    let settled = false;
    session.child("subagent", "slow").onCancel(async () => {
      await Promise.resolve();
      settled = true;
    });
    await session.abort();
    expect(settled).toBe(true);
  });

  it("keeps aborting after one teardown throws", async () => {
    const session = root();
    let reached = false;
    session.child("tool", "bad").onCancel(() => {
      throw new Error("nope");
    });
    session.child("tool", "good").onCancel(() => {
      reached = true;
    });
    const receipt = await session.abort();
    expect(reached).toBe(true);
    expect(receipt.cancelled.tool).toBe(2);
  });
});

describe("normal completion", () => {
  it("close() leaves the tree without running teardown", async () => {
    const session = root();
    let torn = false;
    const tool = session.child("tool", "bash");
    tool.onCancel(() => {
      torn = true;
    });
    tool.close();
    const receipt = await session.abort();
    expect(torn).toBe(false);
    expect(receipt.total).toBe(0);
  });

  it("run() closes its scope whether the work resolves or throws", async () => {
    const session = root();
    await session.run("tool", "ok", async () => "done");
    expect(session.liveCount()).toBe(0);
    await expect(
      session.run("tool", "boom", () => Promise.reject(new Error("failed"))),
    ).rejects.toThrow("failed");
    expect(session.liveCount()).toBe(0);
  });

  it("a deregistered disposer no longer runs", async () => {
    const session = root();
    let torn = false;
    const tool = session.child("tool", "bash");
    const off = tool.onCancel(() => {
      torn = true;
    });
    off();
    await session.abort();
    expect(torn).toBe(false);
  });
});

describe("adopt", () => {
  it("prefers cancel, then abort, then kill, then destroy, then close", () => {
    const calls: string[] = [];
    const handle = {
      cancel: () => calls.push("cancel"),
      kill: () => calls.push("kill"),
    };
    void teardownFor(handle)?.();
    expect(calls).toEqual(["cancel"]);

    const process = { kill: () => calls.push("kill"), close: () => calls.push("close") };
    void teardownFor(process)?.();
    expect(calls).toEqual(["cancel", "kill"]);
  });

  it("tears down an adopted handle on abort", async () => {
    const session = root();
    let killed = false;
    session.adopt("subagent", "agent-1", {
      cancel: () => {
        killed = true;
      },
    });
    await session.abort();
    expect(killed).toBe(true);
  });

  it("refuses an object with no teardown method rather than adopting it silently", () => {
    const session = root();
    expect(() => session.adopt("stream", "opaque", { pause: () => {} })).toThrow(/cannot adopt/u);
    expect(teardownFor(null)).toBeUndefined();
    expect(teardownFor("string")).toBeUndefined();
  });
});

describe("timers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("clears a pending timer on abort and never fires it", async () => {
    const session = root();
    let fired = false;
    session.after(1000, () => {
      fired = true;
    });
    expect(session.liveCount("timer")).toBe(1);
    const receipt = await session.abort();
    expect(receipt.cancelled.timer).toBe(1);
    vi.advanceTimersByTime(5000);
    expect(fired).toBe(false);
  });

  it("closes its own scope once it fires, leaving nothing to abort", async () => {
    const session = root();
    let fired = false;
    session.after(10, () => {
      fired = true;
    });
    vi.advanceTimersByTime(20);
    expect(fired).toBe(true);
    expect(session.liveCount("timer")).toBe(0);
  });
});

describe("live inventory", () => {
  it("lists live scopes deepest-first and counts by kind", () => {
    const session = root();
    const request = session.child("request", "turn-1");
    request.child("tool", "bash");
    request.child("subagent", "reviewer");

    expect(session.liveScopes().map((s) => s.kind)).toEqual(["tool", "subagent", "request"]);
    expect(session.liveCount()).toBe(3);
    expect(session.liveCount("subagent")).toBe(1);
    expect(session.liveCount("timer")).toBe(0);
  });

  it("drops a closed scope from the inventory", () => {
    const session = root();
    const tool = session.child("tool", "bash");
    expect(session.liveCount()).toBe(1);
    tool.close();
    expect(session.liveCount()).toBe(0);
  });
});

describe("describeReceipt", () => {
  it("says nothing was running when the tree was empty", async () => {
    expect(describeReceipt(await root().abort())).toBe("abort found nothing running");
  });

  it("reports a clean stop in past tense, singular and plural", async () => {
    const session = root();
    const request = session.child("request", "turn-1");
    request.child("tool", "bash");
    request.child("tool", "read");
    expect(describeReceipt(await session.abort())).toBe("abort stopped 1 request, 2 tools");
  });

  it("never rounds a partial abort up to a success", async () => {
    const session = root();
    session.child("tool", "bash");
    session.child("subagent", "agent-1").onCancel(() => {
      throw new Error("stuck");
    });
    const line = describeReceipt(await session.abort());
    expect(line).toBe(
      "abort stopped 1 of 2 - subagent agent-1 did not release, check for a stray process",
    );
    expect(line).not.toMatch(/\.$/u);
  });
});
