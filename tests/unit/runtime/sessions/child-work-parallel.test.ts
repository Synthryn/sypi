import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { ChildExecutionOutcome } from "../../../../packages/runtime/src/sessions/child-work.ts";
import { caller, fixture, gate, type ChildWorkFixture } from "./child-work.fixture.ts";

const done: ChildExecutionOutcome = { outcome: "completed", text: "done", retirement: "quiescent" };

const worktree = (f: ChildWorkFixture, childRunId: string, action: "diff" | "apply" | "discard") =>
  f.children.worktree(
    { kind: "child.worktree", parentRunId: f.parent.execution.runId, childRunId, action },
    caller,
    () => {},
  );
const finished = (f: ChildWorkFixture, childRunId: string) =>
  f.children.awaitChild(f.parent.execution.runId, childRunId, caller, new AbortController().signal);

test("the live parallelism setting bounds the children running at once and queues the rest", async () => {
  const release = gate<void>();
  let running = 0;
  let peak = 0;
  const f = await fixture({
    active: 2,
    parallel: 3,
    execute: async () => {
      peak = Math.max(peak, ++running);
      await release.promise;
      running--;
      return done;
    },
  });
  try {
    expect(f.children.roles(f.parent.execution.runId, caller).effectiveLimits.active).toBe(3);
    const started = await Promise.all(
      ["a", "b", "c", "d"].map((key) => f.children.start(f.start(key), caller, () => {})),
    );
    await expect.poll(() => running).toBe(3);
    expect(started.map((child) => child.lifecycle)).toContain("queued");
    release.resolve();
    await f.children.join(f.parent.execution.runId);
    expect(peak).toBe(3);
    const results = await f.journal.children.read(f.parent.execution.runId);
    expect(results.map((child) => child.outcome)).toEqual(Array(4).fill("completed"));
  } finally {
    release.resolve();
    await f.close();
  }
});

test("an isolated child works in its own worktree and Apply merges it into the workspace", async () => {
  const seen = gate<string>();
  const f = await fixture({
    git: true,
    execute: async (admitted) => {
      const [tree] = f.worktrees;
      if (!tree) throw new Error("no worktree was made");
      writeFileSync(join(tree.root, "note.txt"), "edited by the child");
      const read = await admitted.tools.read({ callId: "own-copy", path: "note.txt" });
      seen.resolve("text" in read ? read.text : read.status);
      return done;
    },
  });
  try {
    const child = await f.children.start(f.start("iso", "worktree"), caller, () => {});
    const runId = child.child.execution.runId;
    expect(await seen.promise).toBe("edited by the child");
    expect(f.children.isolated(runId)).toBe(true);
    await finished(f, runId);
    expect(readFileSync(join(f.directory, "note.txt"), "utf8")).toBe("authorized note");
    const diff = await worktree(f, runId, "diff");
    expect(diff).toMatchObject({ state: "active", files: ["note.txt"] });
    expect(diff.patch).toContain("+edited by the child");
    const applied = await worktree(f, runId, "apply");
    expect(applied.state).toBe("applied");
    expect(readFileSync(join(f.directory, "note.txt"), "utf8")).toBe("edited by the child");
    expect(existsSync(f.worktrees[0]?.path ?? "")).toBe(false);
    expect(await worktree(f, runId, "apply")).toMatchObject({ state: "applied", files: [] });
  } finally {
    await f.close();
  }
});

test("Discard drops an isolated child's work and leaves the workspace untouched", async () => {
  const f = await fixture({
    git: true,
    execute: async () => {
      writeFileSync(join(f.worktrees[0]?.root ?? "", "note.txt"), "unwanted");
      return done;
    },
  });
  try {
    const child = await f.children.start(f.start("iso", "worktree"), caller, () => {});
    const runId = child.child.execution.runId;
    await finished(f, runId);
    expect((await worktree(f, runId, "discard")).state).toBe("discarded");
    expect(readFileSync(join(f.directory, "note.txt"), "utf8")).toBe("authorized note");
    expect(existsSync(f.worktrees[0]?.path ?? "")).toBe(false);
  } finally {
    await f.close();
  }
});

test("a running child has no diff to take yet, and a child outside a repository cannot be isolated", async () => {
  const release = gate<void>();
  const f = await fixture({
    git: true,
    execute: async () => {
      await release.promise;
      return done;
    },
  });
  const plain = await fixture();
  try {
    const child = await f.children.start(f.start("iso", "worktree"), caller, () => {});
    await expect(worktree(f, child.child.execution.runId, "apply")).rejects.toThrow(
      "still working",
    );
    await expect(
      plain.children.start(plain.start("iso", "worktree"), caller, () => {}),
    ).rejects.toThrow("worktree isolation failed");
    const shared = await f.children.start(f.start("shared"), caller, () => {});
    await expect(worktree(f, shared.child.execution.runId, "diff")).rejects.toThrow(
      "no isolated worktree",
    );
  } finally {
    release.resolve();
    await f.close();
    await plain.close();
  }
});

test("Stop cancels every child and removes the worktrees nobody applied", async () => {
  const both = gate<void>();
  let entered = 0;
  let aborted = 0;
  const f = await fixture({
    git: true,
    active: 2,
    execute: async (_admitted, _role, signal) => {
      if (++entered === 2) both.resolve();
      const stopped = gate<void>();
      signal.addEventListener("abort", () => stopped.resolve());
      if (signal.aborted) stopped.resolve();
      await stopped.promise;
      aborted++;
      return { outcome: "interrupted", text: null, retirement: "quiescent" };
    },
  });
  try {
    await f.children.start(f.start("one", "worktree"), caller, () => {});
    await f.children.start(f.start("two", "worktree"), caller, () => {});
    await both.promise;
    expect(f.worktrees.map((tree) => existsSync(tree.path))).toEqual([true, true]);
    f.children.stop(f.parent.execution.runId);
    await f.children.join(f.parent.execution.runId);
    expect(aborted).toBe(2);
    expect(f.worktrees.map((tree) => existsSync(tree.path))).toEqual([false, false]);
    const results = await f.journal.children.read(f.parent.execution.runId);
    expect(results.map((child) => child.outcome)).toEqual(["interrupted", "interrupted"]);
  } finally {
    await f.close();
  }
});

test("another tool of the starting package may apply a child's work, another package may not", async () => {
  const f = await fixture({ git: true, execute: async () => done });
  try {
    const child = await f.children.start(f.start("iso", "worktree"), caller, () => {});
    const runId = child.child.execution.runId;
    await finished(f, runId);
    const effect = {
      kind: "child.worktree" as const,
      parentRunId: f.parent.execution.runId,
      childRunId: runId,
      action: "diff" as const,
    };
    await expect(
      f.children.worktree(effect, { ...caller, contributionId: "delegate-apply" }, () => {}),
    ).resolves.toMatchObject({ state: "active" });
    await expect(
      f.children.worktree(effect, { ...caller, packageId: "other" }, () => {}),
    ).rejects.toThrow("not-authorized");
  } finally {
    await f.close();
  }
});
