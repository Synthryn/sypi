import { expect, test, vi } from "vitest";
import type { ChildWorkSnapshot } from "../../../../packages/protocol/src/child-work-contract.ts";
import { DEFAULT_CHILD_DELEGATION } from "../../../../packages/runtime/src/service/application/child-delegation-policy.ts";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { openJournal } from "../../../../packages/runtime/src/storage/journal.ts";
import {
  CHILD_STOP_BUDGET_MS,
  type ChildExecutionOutcome,
} from "../../../../packages/runtime/src/sessions/child-work.ts";
import { caller, fixture, gate, laterTurn, response } from "./child-work.fixture.ts";

const done: ChildExecutionOutcome = { outcome: "completed", text: "done", retirement: "quiescent" };
const interrupted: ChildExecutionOutcome = {
  outcome: "interrupted",
  text: null,
  retirement: "quiescent",
};
const settings = (over: Partial<typeof DEFAULT_CHILD_DELEGATION> = {}) => ({
  isolation: true,
  autoApply: false,
  maxRuntimeMs: 0,
  delegation: { ...DEFAULT_CHILD_DELEGATION, maxDetached: 2, ...over },
});
const detached = (f: Awaited<ReturnType<typeof fixture>>, key = "a") => ({
  ...f.start(key),
  detached: true as const,
});
/** Resolves with the next snapshot a child ends with. */
const ends = () => {
  const next = gate<ChildWorkSnapshot>();
  return { next, deliver: (snapshot: ChildWorkSnapshot) => next.resolve(snapshot) };
};

test("a detached worker outlives the turn that started it and delivers its result later", async () => {
  const release = gate<void>();
  const end = ends();
  const f = await fixture({
    settings: settings(),
    deliver: end.deliver,
    execute: async (_admitted, _role, signal) => {
      await release.promise;
      return signal.aborted ? interrupted : done;
    },
  });
  try {
    const runId = f.parent.execution.runId;
    const worker = await f.children.start(detached(f), caller, () => {});
    const awaited = await f.children.start(f.start("awaited"), caller, () => {});
    // The turn ends on its own: the awaited child is stopped, the detached one is left alone.
    f.children.stop(runId, true);
    release.resolve();
    await f.children.join(runId);
    const result = await end.next.promise;
    expect(result.child.execution.runId).toBe(worker.child.execution.runId);
    expect(result).toMatchObject({ outcome: "completed", result: { text: "done" } });
    const stopped = f.published.filter(
      (item) => item.child.execution.runId === awaited.child.execution.runId,
    );
    expect(stopped.at(-1)?.outcome).toBe("interrupted");
  } finally {
    release.resolve();
    await f.close();
  }
});

test("the user's Stop of the session ends detached workers too", async () => {
  const end = ends();
  const f = await fixture({
    settings: settings(),
    deliver: end.deliver,
    execute: async (_admitted, _role, signal) => {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return interrupted;
    },
  });
  try {
    await f.children.start(detached(f), caller, () => {});
    f.children.stop(f.parent.execution.runId, true);
    await f.children.join(f.parent.execution.runId);
    f.children.stopSession("parent-session");
    expect((await end.next.promise).outcome).toBe("interrupted");
  } finally {
    await f.close();
  }
});

test("detached workers are off by default and capped by subagents.maxDetached", async () => {
  const release = gate<void>();
  let delivered = 0;
  const run = async (maxDetached: number) => {
    const f = await fixture({
      settings: settings({ maxDetached }),
      deliver: () => void delivered++,
      execute: async () => {
        await release.promise;
        return done;
      },
    });
    return f;
  };
  const off = await run(0);
  try {
    await expect(off.children.start(detached(off, "a"), caller, () => {})).rejects.toThrow(
      "subagents.maxDetached",
    );
    // The same call without detached is allowed.
    await off.children.start(off.start("a"), caller, () => {});
  } finally {
    release.resolve();
    await off.close();
  }
  const one = await run(1);
  try {
    await one.children.start(detached(one, "a"), caller, () => {});
    await expect(one.children.start(detached(one, "b"), caller, () => {})).rejects.toThrow(
      "limited to 1",
    );
    expect(one.children.roles(one.parent.execution.runId, caller).spawn).toMatchObject({
      maxDetached: 1,
      detached: 1,
    });
  } finally {
    release.resolve();
    await vi.waitFor(() => expect(delivered).toBe(1));
    await one.close();
  }
});

test("a message reaches a running worker, from the turn that started it or a later one", async () => {
  const release = gate<void>();
  const posted: [string, string, string][] = [];
  let delivered = 0;
  const f = await fixture({
    settings: settings(),
    deliver: () => void delivered++,
    post: (session, child, text) => (posted.push([session, child, text]), true),
    execute: async () => {
      await release.promise;
      return done;
    },
  });
  try {
    const worker = await f.children.start(detached(f), caller, () => {});
    const id = worker.child.execution.runId;
    const message = (parentRunId: string, text: string, who = caller) =>
      f.children.message(
        { kind: "child.message", parentRunId, childRunId: id, text },
        who,
        () => {},
      );
    expect(await message(f.parent.execution.runId, "narrow it to src/")).toMatchObject({
      delivery: "queued",
    });
    f.children.stop(f.parent.execution.runId, true);
    await f.children.join(f.parent.execution.runId);
    const later = await laterTurn(f);
    expect(await message(later, "and skip tests")).toMatchObject({ delivery: "queued" });
    expect(posted).toEqual([
      ["parent-session", id, "narrow it to src/"],
      ["parent-session", id, "and skip tests"],
    ]);
    // Another package's tool may not message it.
    await expect(message(later, "hi", { ...caller, packageId: "other" })).rejects.toThrow(
      "not-authorized",
    );
  } finally {
    release.resolve();
    await vi.waitFor(() => expect(delivered).toBe(1));
    await f.close();
  }
});

test("revive restores the saved history, keeps the role, and continues detached", async () => {
  const end = ends();
  let calls = 0;
  const f = await fixture({
    settings: settings(),
    deliver: end.deliver,
    fetcher: async () => response(calls++ === 0 ? "first answer" : "second answer"),
  });
  try {
    const first = await f.children.start(f.start("a"), caller, () => {});
    const id = first.child.execution.runId;
    await f.children.join(f.parent.execution.runId);
    const later = await laterTurn(f);
    const revived = await f.children.revive(
      { kind: "child.revive", parentRunId: later, childRunId: id, text: "now check tests" },
      caller,
      () => {},
    );
    expect(revived.child.execution.runId).not.toBe(id);
    const result = await end.next.promise;
    expect(result).toMatchObject({ outcome: "completed", result: { text: "second answer" } });
    expect(result.role).toEqual(first.role);
    expect(result.child.execution.runId).toBe(revived.child.execution.runId);
    expect(result.child.identity).toEqual(first.child.identity);
    const body = JSON.stringify(f.requests[1]);
    expect(body).toContain("first answer");
    expect(body).toContain("now check tests");
    expect(JSON.parse(body).model).toBe(first.role.modelReference);
  } finally {
    await f.close();
  }
});

test("revive resumes an agent the user stopped, and refuses unknown, foreign, running or disabled ones", async () => {
  const hold = gate<void>();
  const end = ends();
  let revived = false;
  const f = await fixture({
    settings: settings(),
    deliver: end.deliver,
    execute: async (_admitted, _role, signal) => {
      if (!revived) {
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
        return interrupted;
      }
      await hold.promise;
      return done;
    },
  });
  try {
    const worker = await f.children.start(f.start("a"), caller, () => {});
    const id = worker.child.execution.runId;
    const revive = (parentRunId: string, childRunId = id, who = caller) =>
      f.children.revive({ kind: "child.revive", parentRunId, childRunId }, who, () => {});
    // Still working: refused, then stopped by the user.
    await expect(revive(f.parent.execution.runId)).rejects.toThrow("still working");
    expect(f.children.stopChild(id)).toBe(true);
    f.children.stop(f.parent.execution.runId, true);
    await f.children.join(f.parent.execution.runId);
    const later = await laterTurn(f);
    const foreign = await laterTurn(f, "other-session");
    await expect(revive(later, "no-such-agent")).rejects.toThrow("not-authorized");
    await expect(revive(foreign)).rejects.toThrow("not-authorized");
    await expect(revive(later, id, { ...caller, packageId: "other" })).rejects.toThrow(
      "not-authorized",
    );
    // The owner's session may revive the stopped agent.
    revived = true;
    const again = await revive(later);
    expect(again.child.identity).toEqual(worker.child.identity);
    hold.resolve();
    expect((await end.next.promise).outcome).toBe("completed");
  } finally {
    hold.resolve();
    await f.close();
  }
});

test("reviving is refused when subagents.revive is off", async () => {
  const f = await fixture({ settings: settings({ revive: false }) });
  try {
    const worker = await f.children.start(f.start("a"), caller, () => {});
    await f.children.join(f.parent.execution.runId);
    await expect(f.children.reviveByUser(worker.child.execution.runId)).rejects.toThrow(
      "subagents.revive",
    );
  } finally {
    await f.close();
  }
});

test("an awaited revive ends with its caller's turn and is not delivered again; a plain one is", async () => {
  const delivered: ChildWorkSnapshot[] = [];
  const f = await fixture({
    settings: settings(),
    deliver: (snapshot) => delivered.push(snapshot),
    execute: async () => done,
  });
  try {
    const runId = f.parent.execution.runId;
    const first = await f.children.start(f.start("a"), caller, () => {});
    const id = first.child.execution.runId;
    await f.children.join(runId);
    const later = await laterTurn(f);
    const awaited = await f.children.revive(
      { kind: "child.revive", parentRunId: later, childRunId: id, text: "finish", awaited: true },
      caller,
      () => {},
    );
    await f.children.join(later);
    expect(delivered).toEqual([]);
    const next = await laterTurn(f);
    // The awaited child runs in its own family, so wait until it is revivable again.
    await vi.waitFor(() =>
      f.children.revive(
        {
          kind: "child.revive",
          parentRunId: next,
          childRunId: awaited.child.execution.runId,
          text: "and again",
        },
        caller,
        () => {},
      ),
    );
    await vi.waitFor(() => expect(delivered).toHaveLength(1));
  } finally {
    await f.close();
  }
});

test("closing stops awaited and detached children at once and records them interrupted", async () => {
  let running = 0;
  const f = await fixture({
    settings: settings(),
    execute: async (_admitted, _role, signal) => {
      running++;
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return interrupted;
    },
  });
  try {
    const worker = await f.children.start(detached(f), caller, () => {});
    const awaited = await f.children.start(f.start("awaited"), caller, () => {});
    await vi.waitFor(() => expect(running).toBe(2));
    const began = performance.now();
    await f.children.stopAll();
    // Children that honour their stop must not make quitting wait anywhere near the budget.
    expect(performance.now() - began).toBeLessThan(CHILD_STOP_BUDGET_MS / 5);
    const stored = await f.journal.children.read(f.parent.execution.runId);
    for (const id of [worker.child.execution.runId, awaited.child.execution.runId])
      expect(stored.find((item) => item.child.execution.runId === id)).toMatchObject({
        lifecycle: "terminal",
        outcome: "interrupted",
        retirement: "quiescent",
      });
  } finally {
    await f.close();
  }
});

test("children that ignore their stop share one budget and are recovered as unknown", async () => {
  const release = gate<void>();
  let running = 0;
  const f = await fixture({
    settings: settings({ maxDetached: 3 }),
    parallel: 3,
    execute: async () => {
      running++;
      await release.promise;
      return interrupted;
    },
  });
  try {
    const workers = [];
    for (const key of ["a", "b", "c"])
      workers.push(await f.children.start(detached(f, key), caller, () => {}));
    await vi.waitFor(() => expect(running).toBe(3));
    const began = performance.now();
    await f.children.stopAll(300);
    const took = performance.now() - began;
    expect(took).toBeGreaterThanOrEqual(290);
    // One budget for all of them: a budget per stuck child would take three times as long.
    expect(took).toBeLessThan(600);
    await f.journal.close();
    // The stuck children finish after their journal closed; that must not surface as an unhandled rejection.
    release.resolve();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const reopened = await openJournal(join(f.directory, "journal.sqlite"));
    try {
      const stored = await reopened.children.read(f.parent.execution.runId);
      expect(stored).toHaveLength(3);
      expect(stored).toEqual(
        expect.arrayContaining(
          workers.map((worker) =>
            expect.objectContaining({
              child: expect.objectContaining({
                execution: expect.objectContaining({ runId: worker.child.execution.runId }),
              }),
              lifecycle: "terminal",
              outcome: "unknown",
              retirement: "unknown",
            }),
          ),
        ),
      );
    } finally {
      await reopened.close();
    }
  } finally {
    release.resolve();
    rmSync(f.directory, { recursive: true, force: true });
    rmSync(`${f.directory}-worktrees`, { recursive: true, force: true });
  }
});

const unhandled: unknown[] = [];
const collect = (error: unknown) => void unhandled.push(error);

test("a detached child whose last journal write fails does not raise an unhandled rejection", async () => {
  const release = gate<void>();
  const started = gate<void>();
  const f = await fixture({
    settings: settings(),
    execute: async () => {
      started.resolve();
      await release.promise;
      return done;
    },
  });
  unhandled.length = 0;
  process.on("unhandledRejection", collect);
  try {
    // Nobody joins a detached child, so a failure recording its end has no one to report to.
    await f.children.start(detached(f), caller, () => {});
    await started.promise;
    await f.journal.close();
    release.resolve();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", collect);
    release.resolve();
    rmSync(f.directory, { recursive: true, force: true });
    rmSync(`${f.directory}-worktrees`, { recursive: true, force: true });
  }
});
