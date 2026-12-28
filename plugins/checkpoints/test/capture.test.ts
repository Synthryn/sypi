import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { apply, undoTargets } from "../src/restore.ts";
import { fileAt, sandbox, settings, turnAt } from "./helpers.ts";

const boxes: ReturnType<typeof sandbox>[] = [];
afterEach(() => boxes.splice(0).forEach((box) => box.remove()));

function repo(files: Record<string, string>) {
  const box = sandbox(files);
  boxes.push(box);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: box.workspace, stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
  return box;
}

const turn = { id: "run-1", label: "build", prompt: "run the build" };

describe("captureCommands", () => {
  it("catches files a command changed, created and deleted, and undo puts them back", () => {
    const box = repo({ "keep.txt": "kept\n", "gone.txt": "bye\n", "edit.txt": "old\n" });
    const config = settings({ captureCommands: true });
    box.checkpoints.beforeCommand("session", turn, "b1", 1 << 26);
    box.put("edit.txt", "new\n");
    box.put("made.txt", "fresh\n");
    rmSync(join(box.workspace, "gone.txt"));
    box.checkpoints.settle("session", config);

    const recorded = turnAt(box, 0);
    expect(recorded.files.map((file) => file.path).toSorted()).toEqual([
      "edit.txt",
      "gone.txt",
      "made.txt",
    ]);
    expect(recorded.prompt).toBe("run the build");

    const outcome = apply(
      box.checkpoints,
      "session",
      undoTargets([recorded]),
      "undo",
      config,
      false,
    );
    expect(outcome.conflicts).toEqual([]);
    expect([box.read("edit.txt"), box.read("gone.txt"), box.exists("made.txt")]).toEqual([
      "old\n",
      "bye\n",
      false,
    ]);
  });

  it("keeps an edit's own first bytes when a command then changes the same file", () => {
    const box = repo({ "a.txt": "one\n" });
    const config = settings({ captureCommands: true });
    box.agentWrites("run-1", "a.txt", "two\n", config, "x");
    box.checkpoints.beforeCommand("session", turn, "b9", 1 << 26);
    box.put("a.txt", "three\n");
    box.checkpoints.settle("session", config);
    const file = fileAt(turnAt(box, 0), 0);
    expect(box.checkpoints.store.get(file.before as string)?.toString()).toBe("one\n");
    expect(box.checkpoints.store.get(file.after as string)?.toString()).toBe("three\n");
  });

  it("records nothing outside a git repository or when no file changed", () => {
    const plain = sandbox({ "a.txt": "x\n" });
    boxes.push(plain);
    plain.checkpoints.beforeCommand("session", turn, "b1", 1 << 26);
    plain.put("a.txt", "y\n");
    plain.checkpoints.settle("session", settings({ captureCommands: true }));
    expect(plain.checkpoints.turns("session")).toEqual([]);

    const box = repo({ "a.txt": "x\n" });
    box.checkpoints.beforeCommand("session", turn, "b1", 1 << 26);
    box.checkpoints.settle("session", settings({ captureCommands: true }));
    expect(box.checkpoints.turns("session")).toEqual([]);
  });
});

describe("a command that changed more files than are kept", () => {
  it("says how many an undo leaves as they are", () => {
    const names = Array.from({ length: 260 }, (_, i) => `f${String(i).padStart(3, "0")}`);
    const box = repo(Object.fromEntries(names.map((name) => [name, "old\n"])));
    const config = settings({ captureCommands: true });
    box.checkpoints.beforeCommand("session", turn, "b1", 1 << 26);
    for (const name of names) box.put(name, "new\n");
    box.checkpoints.settle("session", config);
    expect(turnAt(box, 0)).toMatchObject({ unkept: 4 });
  }, 300_000);
});
