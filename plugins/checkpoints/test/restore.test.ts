import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  apply,
  lastRevertible,
  lastUndone,
  revertible,
  undoTargets,
  type Direction,
  type Target,
} from "../src/restore.ts";
import { fileAt, sandbox, settings, turnAt } from "./helpers.ts";

const boxes: ReturnType<typeof sandbox>[] = [];
const make = (files: Record<string, string> = {}) => {
  const box = sandbox(files);
  boxes.push(box);
  return box;
};
afterEach(() => boxes.splice(0).forEach((box) => box.remove()));

type Box = ReturnType<typeof sandbox>;
const turns = (box: Box) => box.checkpoints.turns("session");
const run = (box: Box, targets: readonly Target[], direction: Direction, force = false) =>
  apply(box.checkpoints, "session", targets, direction, settings(), force);
const undoLast = (box: Box, force = false) => {
  const turn = lastRevertible(turns(box));
  const targets = turn ? revertible(turn).map((file): Target => ({ turn, file })) : [];
  return run(box, targets, "undo", force);
};
const redo = (box: Box, force = false) => run(box, lastUndone(turns(box)), "redo", force);

/** Two turns: #1 edits a and creates c, #2 edits a again and deletes b. */
function twoTurns() {
  const box = make({ "a.txt": "a0\n", "b.txt": "b0\n" });
  box.agentWrites("r1", "a.txt", "a1\n");
  box.agentWrites("r1", "c.txt", "c1\n");
  box.agentWrites("r2", "a.txt", "a2\n");
  box.agentDeletes("r2", "b.txt");
  box.settle();
  return box;
}

describe("undo", () => {
  it("puts a whole turn back, including a recreated and a removed file", () => {
    const box = twoTurns();
    const outcome = undoLast(box);
    expect(outcome.done.toSorted()).toEqual(["a.txt", "b.txt"]);
    expect([box.read("a.txt"), box.read("b.txt")]).toEqual(["a1\n", "b0\n"]);
    expect(box.exists("c.txt")).toBe(true);
    undoLast(box);
    expect([box.read("a.txt"), box.exists("c.txt")]).toEqual(["a0\n", false]);
  });

  it("restores a single file and leaves the rest of the turn", () => {
    const box = twoTurns();
    const turn = turnAt(box, 1);
    const outcome = run(box, [{ turn, file: fileAt(turn, 0) }], "undo");
    expect(outcome.done).toEqual(["a.txt"]);
    expect([box.read("a.txt"), box.exists("b.txt")]).toEqual(["a1\n", false]);
  });

  it("does not need git", () => {
    const box = twoTurns();
    expect(box.exists(".git")).toBe(false);
    expect(undoLast(box).done.length).toBe(2);
  });

  it("rewinds several turns, newest first", () => {
    const box = twoTurns();
    const outcome = run(box, undoTargets(turns(box)), "undo");
    expect(outcome.conflicts).toEqual([]);
    expect([box.read("a.txt"), box.read("b.txt"), box.exists("c.txt")]).toEqual([
      "a0\n",
      "b0\n",
      false,
    ]);
  });

  // Windows keeps no permission bits.
  it.skipIf(process.platform === "win32")("keeps the permission bits of a restored file", () => {
    const box = make({ "run.sh": "#!/bin/sh\n" });
    chmodSync(join(box.workspace, "run.sh"), 0o755);
    box.agentDeletes("r1", "run.sh");
    box.settle();
    undoLast(box);
    expect(statSync(join(box.workspace, "run.sh")).mode & 0o777).toBe(0o755);
  });
});

describe("files changed outside the agent", () => {
  it("writes nothing and names the file until the user agrees", () => {
    const box = twoTurns();
    box.put("a.txt", "mine\n");
    const outcome = undoLast(box);
    expect(outcome.conflicts).toEqual([{ path: "a.txt", why: "changed since" }]);
    expect(outcome.done).toEqual([]);
    expect([box.read("a.txt"), box.exists("b.txt")]).toEqual(["mine\n", false]);
  });

  it("notices a deleted file and a file that appeared where the agent deleted one", () => {
    const box = twoTurns();
    box.put("b.txt", "someone made this\n");
    box.put("a.txt", "x\n");
    expect(undoLast(box).conflicts).toEqual([
      { path: "a.txt", why: "changed since" },
      { path: "b.txt", why: "exists again" },
    ]);
  });

  it("overwrites on request and the overwritten file can be redone", () => {
    const box = twoTurns();
    box.put("a.txt", "mine\n");
    const outcome = undoLast(box, true);
    expect(outcome.done.toSorted()).toEqual(["a.txt", "b.txt"]);
    expect(box.read("a.txt")).toBe("a1\n");
    redo(box);
    expect([box.read("a.txt"), box.exists("b.txt")]).toEqual(["mine\n", false]);
  });

  it("checks each step of a multi-turn rewind against what the step before leaves", () => {
    const box = twoTurns();
    box.put("c.txt", "mine\n");
    expect(run(box, undoTargets(turns(box)), "undo").conflicts).toEqual([
      { path: "c.txt", why: "changed since" },
    ]);
    expect(box.read("a.txt")).toBe("a2\n");
  });

  it("does not follow a symlinked folder out of the workspace", () => {
    const box = make({ "d/a.txt": "a0\n" });
    box.agentWrites("r1", "d/a.txt", "a1\n");
    box.settle();
    box.put("d/a.txt", "a1\n");
    mkdirSync(join(box.root, "outside"));
    const real = join(box.workspace, "d");
    const moved = join(box.root, "outside", "d");
    renameSync(real, moved);
    symlinkSync(moved, real);
    const outcome = undoLast(box);
    expect(outcome.unavailable).toEqual([{ path: "d/a.txt", why: "outside the workspace" }]);
    expect(readFileSync(join(moved, "a.txt"), "utf8")).toBe("a1\n");
  });
});

describe("redo", () => {
  it("brings back the most recently undone turn", () => {
    const box = twoTurns();
    undoLast(box);
    undoLast(box);
    expect(redo(box).done).toEqual(["a.txt", "c.txt"]);
    expect([box.read("a.txt"), box.read("c.txt")]).toEqual(["a1\n", "c1\n"]);
    expect(redo(box).done.toSorted()).toEqual(["a.txt", "b.txt"]);
    expect([box.read("a.txt"), box.exists("b.txt")]).toEqual(["a2\n", false]);
  });

  it("refuses when the file changed after the undo", () => {
    const box = twoTurns();
    undoLast(box);
    box.put("a.txt", "mine\n");
    const outcome = redo(box);
    expect(outcome.conflicts).toEqual([{ path: "a.txt", why: "changed since" }]);
    expect(box.read("a.txt")).toBe("mine\n");
  });

  it("is empty when nothing was undone, and undo is empty again after redo", () => {
    const box = twoTurns();
    expect(lastUndone(turns(box))).toEqual([]);
    undoLast(box);
    redo(box);
    expect(lastUndone(turns(box))).toEqual([]);
    expect(lastRevertible(turns(box))?.n).toBe(2);
  });
});

describe("what cannot be restored", () => {
  it("lists a file too large to have been kept instead of guessing", () => {
    const box = make({ "big.txt": "x".repeat(4096) });
    const config = settings({ maxFileBytes: 1024 });
    box.agentWrites("r1", "big.txt", "y", config);
    box.settle(config);
    const turn = turnAt(box, 0);
    const outcome = run(box, [{ turn, file: fileAt(turn, 0) }], "undo");
    expect(outcome.unavailable).toEqual([{ path: "big.txt", why: "too large to keep" }]);
    expect(box.read("big.txt")).toBe("y");
  });
});
