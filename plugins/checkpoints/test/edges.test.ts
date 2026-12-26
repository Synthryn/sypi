import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { Checkpoints } from "../src/checkpoints.ts";
import { apply, lastRevertible, lastUndone, undoTargets } from "../src/restore.ts";
import { sandbox, settings } from "./helpers.ts";

const boxes: { remove(): void }[] = [];
const make = (files: Record<string, string>) => {
  const box = sandbox(files);
  boxes.push(box);
  return box;
};
afterEach(() => {
  for (const box of boxes.splice(0)) box.remove();
});
const undo = (box: { checkpoints: Checkpoints }, checkpoints = box.checkpoints) => {
  const turn = lastRevertible(checkpoints.turns("session"));
  return apply(checkpoints, "session", turn ? undoTargets([turn]) : [], "undo", settings(), false);
};

it("reports text the user added after the agent's write, before anything settled it", () => {
  const box = make({ "a.txt": "a0\n" });
  box.agentWrites("r1", "a.txt", "a1\n");
  appendFileSync(join(box.workspace, "a.txt"), "mine\n");
  box.settle();
  expect(undo(box).conflicts).toEqual([{ path: "a.txt", why: "changed since" }]);
  expect(box.read("a.txt")).toBe("a1\nmine\n");
});

it("reports the user's edit that the agent wrote over", () => {
  const box = make({ "a.txt": "a0\n" });
  box.agentWrites("r1", "a.txt", "a1\n");
  box.put("a.txt", "a1\nmine\n");
  box.agentWrites("r1", "a.txt", "a2\nmine\n");
  box.settle();
  expect(undo(box).conflicts).toEqual([
    { path: "a.txt", why: "was changed between the agent's edits" },
  ]);
  expect(box.read("a.txt")).toBe("a2\nmine\n");
});

it("redoes and re-records after an undo without a false conflict", () => {
  const box = make({ "a.txt": "a0\n" });
  box.agentWrites("r1", "a.txt", "a1\n");
  expect(undo(box).done).toEqual(["a.txt"]);
  box.agentWrites("r1", "a.txt", "a2\n");
  expect(undo(box)).toMatchObject({ done: ["a.txt"], conflicts: [] });
  const redo = apply(
    box.checkpoints,
    "session",
    lastUndone(box.checkpoints.turns("session")),
    "redo",
    settings(),
    false,
  );
  expect(redo.done).toEqual(["a.txt"]);
  expect(box.read("a.txt")).toBe("a2\n");
});

it("keeps a right record when one file cannot be put back, also after a restart", () => {
  const box = make({ "a.txt": "a0\n", "d/b.txt": "b0\n" });
  box.agentWrites("r1", "a.txt", "a1\n");
  box.agentDeletes("r1", "d/b.txt");
  box.settle();
  rmSync(join(box.workspace, "d"), { recursive: true });
  writeFileSync(join(box.workspace, "d"), "now a file\n");
  const first = undo(box);
  expect(first.done).toEqual(["a.txt"]);
  expect(first.unavailable.map((entry) => entry.path)).toEqual(["d/b.txt"]);
  const again = new Checkpoints(box.workspace, join(box.root, "data"));
  const files = again.turns("session")[0]?.files ?? [];
  expect(files.map((file) => file.undone !== undefined)).toEqual([true, false]);
  expect(readdirSync(box.workspace).toSorted()).toEqual(["a.txt", "d"]);
});

it("captures a command in a subfolder without adding objects to the repository", () => {
  const box = make({ "sub/a.txt": "a0\n" });
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: box.workspace,
      env: {
        PATH: process.env["PATH"],
        HOME: "/nonexistent",
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@example.invalid",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@example.invalid",
      },
    }).toString();
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "base");
  const sub = new Checkpoints(join(box.workspace, "sub"), join(box.root, "data"));
  const before = git("count-objects", "-v");
  sub.beforeCommand("session", { id: "r1", label: "" }, "b1", 1 << 26);
  writeFileSync(join(box.workspace, "sub/a.txt"), "a1\n");
  writeFileSync(join(box.workspace, "sub/new.bin"), Buffer.alloc(2 << 20, 7));
  sub.settle("session", settings({ captureCommands: true }));
  expect(git("count-objects", "-v")).toBe(before);
  expect(
    sub
      .turns("session")[0]
      ?.files.map((file) => file.path)
      .toSorted(),
  ).toEqual(["a.txt", "new.bin"]);
  undo(box, sub);
  expect(box.read("sub/a.txt")).toBe("a0\n");
  expect(statSync(join(box.workspace, "sub/new.bin"), { throwIfNoEntry: false })).toBeUndefined();
});

it("sees a command's same-size edit made in the second the index was written", () => {
  const box = make({ "a.txt": "a0\n" });
  const file = join(box.workspace, "a.txt");
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: box.workspace,
      env: { PATH: process.env["PATH"], HOME: "/nonexistent" },
    });
  const second = 1_700_000_000;
  git("init", "-q");
  // The change time cannot be set, so git is told to go by the modification time alone.
  git("config", "core.trustctime", "false");
  utimesSync(file, second, second);
  git("add", "-A");
  utimesSync(join(box.workspace, ".git/index"), second, second);
  const checkpoints = new Checkpoints(box.workspace, join(box.root, "data"));
  checkpoints.beforeCommand("session", { id: "r1", label: "" }, "b1", 1 << 26);
  writeFileSync(file, "a1\n");
  utimesSync(file, second, second);
  checkpoints.settle("session", settings({ captureCommands: true }));
  expect(checkpoints.turns("session")[0]?.files.map((change) => change.path)).toEqual(["a.txt"]);
});
