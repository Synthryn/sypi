import { describe, expect, it } from "vitest";
import type { SessionInfo } from "../src/core/session-manager.ts";
import { buildSessionTree } from "../src/modes/interactive/components/session-selector.ts";

function makeSession(id: string, modified: string, parent?: string): SessionInfo {
  return {
    path: `/sessions/${id}.jsonl`,
    id,
    cwd: "",
    ...(parent === undefined ? {} : { parentSessionPath: `/sessions/${parent}.jsonl` }),
    created: new Date(0),
    modified: new Date(modified),
    messageCount: 1,
    firstMessage: "(no messages)",
    allMessagesText: "",
  };
}

describe("session tree ordering", () => {
  it("ranks a root by the latest activity in its subtree, not by its own mtime", () => {
    const sessions = [
      makeSession("quiet-root", "2026-01-01T00:00:00.000Z"),
      makeSession("busy-child", "2026-01-03T00:00:00.000Z", "quiet-root"),
      makeSession("recent-root", "2026-01-02T00:00:00.000Z"),
    ];

    const roots = buildSessionTree(sessions);

    expect(roots.map((node) => node.session.id)).toEqual(["quiet-root", "recent-root"]);
  });

  it("orders children by their own subtree activity", () => {
    const sessions = [
      makeSession("root", "2026-01-01T00:00:00.000Z"),
      makeSession("older-branch", "2026-01-02T00:00:00.000Z", "root"),
      makeSession("newer-branch", "2026-01-03T00:00:00.000Z", "root"),
      makeSession("leaf", "2026-01-04T00:00:00.000Z", "older-branch"),
    ];

    const roots = buildSessionTree(sessions);

    expect(roots).toHaveLength(1);
    expect(roots[0]?.children.map((node) => node.session.id)).toEqual([
      "older-branch",
      "newer-branch",
    ]);
  });
});
