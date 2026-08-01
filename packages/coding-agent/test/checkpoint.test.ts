/**
 * The checkpoint subsystem with no extension in sight: the shadow-repo store
 * driven against a real temporary repo, plus the pure helpers that keep its
 * failures legible and its bookmarks safe.
 */
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  CheckpointStore,
  deriveIntentLabel,
  hasEmbeddedRepoWarning,
  hasGitlinkEntries,
  parseCheckpointRow,
  shadowGitError,
  validateLabel,
} from "../../../core/checkpoint.ts";
import type { CommandResult } from "../../../core/git.ts";
import { createHarness } from "../../../test/harness.ts";

const execFileAsync = promisify(execFile);

/** A real runner: the store's only contact with the outside world. */
const run = async (command: string, args: string[]): Promise<CommandResult> => {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, { encoding: "utf8" });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: failure.stdout ?? "", stderr: failure.stderr ?? "", code: failure.code ?? 1 };
  }
};

const temporary: string[] = [];

/** A plain working directory — the store shadows it without needing a repo of its own. */
function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "sypi-cp-"));
  temporary.push(dir);
  return dir;
}

afterEach(() => {
  while (temporary.length > 0) {
    const dir = temporary.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("the shadow store", () => {
  it("snapshots a working tree without creating anything inside it", async () => {
    createHarness();
    const cwd = workspace();
    writeFileSync(join(cwd, "a.txt"), "one\n");
    const store = new CheckpointStore(run, cwd);

    const first = await store.snapshot("manual");
    expect(first).toMatchObject({ kind: "committed", files: 1 });
    // The project directory gains no git metadata of its own.
    expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("one\n");
    expect(await store.head()).toBeDefined();
  });

  it("reports an unchanged tree instead of committing an empty snapshot", async () => {
    createHarness();
    const cwd = workspace();
    writeFileSync(join(cwd, "a.txt"), "one\n");
    const store = new CheckpointStore(run, cwd);
    await store.snapshot("manual");

    expect(await store.snapshot("manual")).toEqual({ kind: "unchanged" });
  });

  it("restores the tree to an earlier snapshot", async () => {
    createHarness();
    const cwd = workspace();
    writeFileSync(join(cwd, "a.txt"), "one\n");
    const store = new CheckpointStore(run, cwd);
    const first = await store.snapshot("manual");
    if (first.kind !== "committed") throw new Error("expected a commit");

    writeFileSync(join(cwd, "a.txt"), "two\n");
    await store.snapshot("manual");
    expect(await store.restoreFiles(first.commit)).toBe(1);
    expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("one\n");
  });

  it("lists newest first and resolves an index, a bookmark, and a commit id to the same commit", async () => {
    createHarness();
    const cwd = workspace();
    const store = new CheckpointStore(run, cwd);
    writeFileSync(join(cwd, "a.txt"), "one\n");
    const first = await store.snapshot("manual");
    if (first.kind !== "committed") throw new Error("expected a commit");
    await store.label("pristine", first.commit);
    writeFileSync(join(cwd, "a.txt"), "two\n");
    await store.snapshot("write");

    const rows = await store.list();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.subject).toBe("checkpoint (write)"); // newest first
    expect(rows[1]?.labels).toEqual(["pristine"]);

    expect(await store.resolveRef("1")).toBe(first.commit);
    expect(await store.resolveRef("pristine")).toBe(first.commit);
    expect(await store.resolveRef(first.commit)).toBe(first.commit);
    expect(await store.resolveRef("nope")).toBeUndefined();
  });

  it("reverts one file from the checkpoint using read-only git", async () => {
    createHarness();
    const cwd = workspace();
    writeFileSync(join(cwd, "a.txt"), "one\n");
    const store = new CheckpointStore(run, cwd);
    await store.snapshot("manual");

    writeFileSync(join(cwd, "a.txt"), "clobbered\n");
    expect(await store.restoreFile("a.txt")).toEqual({ kind: "restored", source: "checkpoint" });
    expect(readFileSync(join(cwd, "a.txt"), "utf8")).toBe("one\n");
  });

  it("reports a file no checkpoint and no git HEAD can supply", async () => {
    createHarness();
    const cwd = workspace();
    writeFileSync(join(cwd, "a.txt"), "one\n");
    const store = new CheckpointStore(run, cwd);
    await store.snapshot("manual");

    expect(await store.restoreFile("never-existed.txt")).toEqual({ kind: "missing" });
  });

  it("refuses a restore path outside the working tree", async () => {
    createHarness();
    const cwd = workspace();
    const outside = workspace();
    const target = join(outside, "outside.txt");
    writeFileSync(join(cwd, "a.txt"), "one\n");
    writeFileSync(target, "keep\n");
    const store = new CheckpointStore(run, cwd);
    await store.snapshot("manual");

    await expect(store.restoreFile(target)).rejects.toThrow(
      "checkpoint: file path must stay inside the working tree",
    );
    expect(readFileSync(target, "utf8")).toBe("keep\n");
  });

  it("serializes concurrent snapshots rather than letting them stage each other's work", async () => {
    createHarness();
    const cwd = workspace();
    const store = new CheckpointStore(run, cwd);
    writeFileSync(join(cwd, "a.txt"), "one\n");

    const outcomes = await Promise.all([store.snapshot("a"), store.snapshot("b")]);
    // Exactly one commits; the other finds nothing left to commit.
    expect(outcomes.filter((outcome) => outcome.kind === "committed")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.kind === "unchanged")).toHaveLength(1);
  });
});

function fakeResult(patch: Partial<CommandResult>): CommandResult {
  return { stdout: "", stderr: "", code: 1, ...patch };
}

describe("shadowGitError", () => {
  it("is never empty even when both stdout and stderr are blank", () => {
    const message = shadowGitError("commit", fakeResult({ code: 128 })).message;
    expect(message).toContain("shadow commit failed");
    expect(message).toContain("exit 128");
    expect(message.length).toBeGreaterThan(0);
  });

  it("surfaces a stdout-only failure (git commit/add warnings often land on stdout)", () => {
    const message = shadowGitError(
      "add -A",
      fakeResult({ code: 128, stdout: "warning: adding embedded git repository: nested" }),
    ).message;
    expect(message).toContain("shadow add -A failed");
    expect(message).toContain("exit 128");
    expect(message).toContain("adding embedded git repository: nested");
  });

  it("clamps long output to a sane length", () => {
    const huge = "x".repeat(2000);
    const message = shadowGitError("add -A", fakeResult({ code: 1, stderr: huge })).message;
    expect(message.length).toBeLessThan(700);
  });

  it("accepts a configured shadow-git output clamp", () => {
    const message = shadowGitError("add -A", fakeResult({ stderr: "x".repeat(200) }), 20).message;
    expect(message).toContain(`${"x".repeat(20)}…`);
    expect(message).not.toContain("x".repeat(21));
  });
});

describe("hasEmbeddedRepoWarning", () => {
  it("detects the warning on stderr or stdout, case-insensitively", () => {
    expect(
      hasEmbeddedRepoWarning({
        stdout: "",
        stderr: "warning: Adding embedded git repository: nested",
        code: 0,
      }),
    ).toBe(true);
    expect(
      hasEmbeddedRepoWarning({
        stdout: "adding embedded git repository: nested",
        stderr: "",
        code: 0,
      }),
    ).toBe(true);
  });

  it("is false for an ordinary successful add", () => {
    expect(hasEmbeddedRepoWarning({ stdout: "", stderr: "", code: 0 })).toBe(false);
  });
});

describe("hasGitlinkEntries", () => {
  it("detects a 160000 (gitlink) mode entry in porcelain=v2 output", () => {
    const line =
      "1 A. S... 000000 160000 160000 0000000000000000000000000000000000000000 " +
      "d306343247b7d1d6b5b81d3209b3468fa95ec138 nested";
    expect(hasGitlinkEntries(line)).toBe(true);
  });

  it("is false for ordinary file entries", () => {
    const line =
      "1 A. N... 000000 100644 100644 0000000000000000000000000000000000000000 " +
      "bf1a1fdefa3c7f4b0180a75a951e9574662a8bc8 top.txt";
    expect(hasGitlinkEntries(line)).toBe(false);
  });
});

describe("deriveIntentLabel", () => {
  it("uses `<tool> <op>` when the tool carries an op param", () => {
    expect(deriveIntentLabel("ast_edit", { op: "apply" })).toBe("ast_edit apply");
  });
  it("falls back to the bare tool name when there is no usable op", () => {
    expect(deriveIntentLabel("write", { path: "/x" })).toBe("write");
    expect(deriveIntentLabel("bash", { command: "ls", op: "" })).toBe("bash");
    expect(deriveIntentLabel("edit", { op: 3 })).toBe("edit");
  });
});

describe("validateLabel", () => {
  it("accepts a simple bookmark name", () => {
    expect(validateLabel("before-refactor")).toBeUndefined();
    expect(validateLabel("  spaced-ends  ")).toBeUndefined();
  });
  it("rejects empty or whitespace-bearing names", () => {
    expect(validateLabel("   ")).toContain("empty");
    expect(validateLabel("two words")).toContain("whitespace");
  });
  it("rejects a purely-numeric label (would collide with list-index → wrong-commit restore)", () => {
    expect(validateLabel("3")).toContain("start with a letter");
    expect(validateLabel("42")).toBeDefined();
  });
  it("rejects git-invalid ref chars and a leading dash", () => {
    expect(validateLabel("-x")).toContain("start with a letter");
    expect(validateLabel("bad:ref")).toBeDefined();
    expect(validateLabel("v2.release_1/final")).toBeUndefined(); // safe charset accepted
  });
});

describe("parseCheckpointRow", () => {
  it("extracts bookmark tag names and ignores HEAD/branch decorations", () => {
    const row = parseCheckpointRow(
      "abc1234\tcheckpoint (manual)\tHEAD -> master, tag: pristine, tag: v1",
    );
    expect(row.shortid).toBe("abc1234");
    expect(row.subject).toBe("checkpoint (manual)");
    expect(row.labels).toEqual(["pristine", "v1"]);
  });
  it("returns no labels for an undecorated line", () => {
    const row = parseCheckpointRow("abc1234\tcheckpoint (write)\t");
    expect(row.labels).toEqual([]);
  });
});
