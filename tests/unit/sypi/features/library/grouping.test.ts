import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { arrange } from "../../../../../apps/sypi/src/features/library/order.ts";
import { worktreeOf } from "../../../../../apps/sypi/src/features/library/worktree.ts";
import type { LibrarySession } from "../../../../../apps/sypi/src/runtime/control.ts";
import type { SessionForkLink } from "../../../../../apps/sypi/src/runtime/fork-control.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function repoWithWorktree() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sypi-group-")));
  roots.push(root);
  const main = join(root, "app");
  const linked = join(root, "app-feature");
  mkdirSync(join(main, ".git", "worktrees", "feature"), { recursive: true });
  mkdirSync(join(main, "src"));
  mkdirSync(linked);
  writeFileSync(join(main, ".git", "worktrees", "feature", "commondir"), "../..\n");
  writeFileSync(join(linked, ".git"), `gitdir: ${join(main, ".git", "worktrees", "feature")}\n`);
  const other = join(root, "plain");
  mkdirSync(other);
  return { main, linked, other };
}

const session = (id: string, workspace: string | undefined, updatedAt: number): LibrarySession =>
  ({ id, title: id, sequence: String(updatedAt), workspace }) as unknown as LibrarySession;

describe("grouping sessions by worktree", () => {
  it("puts a linked worktree under the same repository as its main checkout", () => {
    const { main, linked, other } = repoWithWorktree();
    expect(worktreeOf(join(main, "src")).repository).toBe(worktreeOf(linked).repository);
    expect(worktreeOf(linked).worktree).toBe(linked);
    expect(worktreeOf(linked).label).toBe("app · app-feature");
    expect(worktreeOf(other).repository).toBe(other);
  });

  it("keeps list order inside a group and orders groups by their first session", () => {
    const { main, linked, other } = repoWithWorktree();
    const sessions = [
      session("a", main, 50),
      session("b", other, 40),
      session("c", linked, 30),
      session("d", main, 20),
      session("e", undefined, 10),
    ];
    const arranged = arrange(
      sessions,
      "recent",
      (s) => s.id,
      undefined,
      (s) =>
        s.workspace === undefined
          ? { repository: "", worktree: "", label: "No folder" }
          : worktreeOf(s.workspace),
    );
    expect(arranged.rows.map((s) => s.id)).toEqual(["a", "d", "c", "b", "e"]);
    expect([...arranged.headers]).toEqual([
      ["a", "app"],
      ["c", "app · app-feature"],
      ["b", "plain"],
      ["e", "No folder"],
    ]);
  });

  it("draws no headers when grouping is off", () => {
    const arranged = arrange([session("a", "/x", 1)], "recent", (s) => s.id, undefined);
    expect(arranged.headers.size).toBe(0);
  });
});

it("does not indent a fork under a session of another group", () => {
  const sessions = [
    session("parent", "/a", 3),
    session("other", "/b", 2),
    session("fork", "/b", 1),
  ];
  const arranged = arrange(
    sessions,
    "recent",
    (s) => s.id,
    new Map([["fork", { sessionId: "fork", parentSessionId: "parent" } as SessionForkLink]]),
    (s) => ({ repository: s.workspace ?? "", worktree: "", label: s.workspace ?? "" }),
  );
  expect(arranged.rows.map((s) => s.id)).toEqual(["parent", "other", "fork"]);
  expect(arranged.depth.get("fork")).toBe(0);
});
