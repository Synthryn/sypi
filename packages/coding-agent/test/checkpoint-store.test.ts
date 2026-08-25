import { describe, expect, it } from "vitest";
import { CheckpointStore, type CheckpointCommandRunner } from "../src/core/checkpoint-store.ts";

describe("checkpoint store package seam", () => {
  it("uses injected state path for every shadow git call", async () => {
    const calls: string[][] = [];
    const run: CheckpointCommandRunner = async (_command, args) => {
      calls.push(args);
      return { code: 0, stdout: "", stderr: "" };
    };
    const store = new CheckpointStore(
      run,
      "/project",
      undefined,
      (cwd) => `/state/${cwd.slice(1)}`,
    );
    expect(await store.head()).toBeUndefined();
    expect(calls).toEqual([
      ["-C", "/project", "--git-dir", "/state/project", "--work-tree", "/project", "init"],
      [
        "-C",
        "/project",
        "--git-dir",
        "/state/project",
        "--work-tree",
        "/project",
        "rev-parse",
        "--verify",
        "--quiet",
        "HEAD",
      ],
    ]);
  });
});
