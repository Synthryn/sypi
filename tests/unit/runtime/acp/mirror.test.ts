import { describe, expect, it } from "vitest";
import type { AcpToolFrame } from "../../../../packages/runtime/src/acp/frames.ts";
import {
  ActionMirror,
  unifiedDiff,
  type ActionCard,
} from "../../../../packages/runtime/src/acp/mirror.ts";

const ROOT = "/work/project";

function setup(terminals: Record<string, string> = {}) {
  const started: ActionCard[] = [];
  const settled: ActionCard[] = [];
  const mirror = new ActionMirror(
    ROOT,
    { started: (card) => void started.push(card), settled: (card) => void settled.push(card) },
    (id) => terminals[id],
  );
  return { mirror, started, settled };
}

const frame = (toolCallId: string, rest: Partial<AcpToolFrame> = {}): AcpToolFrame => ({
  toolCallId,
  content: [],
  locations: [],
  ...rest,
});
const diff = {
  type: "diff" as const,
  path: `${ROOT}/src/a.ts`,
  oldText: "one\ntwo\n",
  newText: "one\n2\n",
};

describe("an edit the agent ran under another call id than its permission request", () => {
  it("shows the diff only the permission request carried, when the request came first", () => {
    const { mirror, started } = setup();
    mirror.echo(frame("permission-1", { kind: "edit", content: [diff] }));
    mirror.frame(
      frame("run-9", {
        kind: "edit",
        status: "in_progress",
        locations: [{ path: `${ROOT}/src/a.ts` }],
      }),
    );
    expect(started).toHaveLength(1);
    expect(mirror.cards()[0]).toMatchObject({
      tool: "edit",
      target: "src/a.ts",
      diff: { path: "src/a.ts", newText: "one\n2\n" },
    });
  });

  it("shows it too when the execution frames came first", () => {
    const { mirror } = setup();
    mirror.frame(frame("run-9", { kind: "edit", locations: [{ path: "src/a.ts" }] }));
    expect(mirror.cards()[0]?.diff).toBeUndefined();
    mirror.echo(frame("permission-1", { kind: "edit", content: [diff] }));
    expect(mirror.cards()[0]?.diff?.newText).toBe("one\n2\n");
  });

  it("gives a second edit of the same file its own diff, not the first one's", () => {
    const second = { ...diff, oldText: "one\n2\n", newText: "one\n3\n" };
    const { mirror } = setup();
    const edit = (id: string) =>
      frame(id, { kind: "edit", locations: [{ path: "src/a.ts" }], status: "in_progress" });
    mirror.frame(edit("run-1"));
    mirror.echo(frame("permission-1", { kind: "edit", content: [diff] }));
    mirror.frame(edit("run-2"));
    expect(mirror.cards()[1]?.diff).toBeUndefined();
    mirror.echo(frame("permission-2", { kind: "edit", content: [second] }));
    expect(mirror.cards().map((card) => card.diff?.newText)).toEqual(["one\n2\n", "one\n3\n"]);
  });

  it("does not hand one file's diff to an edit of another file or another kind", () => {
    const { mirror } = setup();
    mirror.echo(frame("permission-1", { kind: "edit", content: [diff] }));
    mirror.frame(frame("run-1", { kind: "edit", locations: [{ path: "src/b.ts" }] }));
    mirror.frame(frame("run-2", { kind: "read", locations: [{ path: "src/a.ts" }] }));
    expect(mirror.cards().map((card) => card.diff)).toEqual([undefined, undefined]);
  });

  it("leaves a failed card of the file alone and gives the retry the diff, in either order", () => {
    const failed = frame("run-1", {
      kind: "edit",
      status: "failed",
      locations: [{ path: "src/a.ts" }],
    });
    const retry = frame("run-2", {
      kind: "edit",
      status: "in_progress",
      locations: [{ path: "src/a.ts" }],
    });
    const permission = frame("permission-1", { kind: "edit", content: [diff] });
    for (const echoFirst of [false, true]) {
      const { mirror } = setup();
      mirror.frame(failed);
      if (echoFirst) mirror.echo(permission);
      mirror.frame(retry);
      if (!echoFirst) mirror.echo(permission);
      const [first, second] = mirror.cards();
      expect(first).toMatchObject({ id: "run-1", status: "failed" });
      expect(first?.diff).toBeUndefined();
      expect(second?.diff?.newText).toBe("one\n2\n");
    }
  });

  it("prefers the running card whose id is the request's own", () => {
    const { mirror } = setup();
    const edit = (id: string) =>
      frame(id, { kind: "edit", locations: [{ path: "src/a.ts" }], status: "in_progress" });
    mirror.frame(edit("permission-1"));
    mirror.frame(edit("run-2"));
    mirror.echo(frame("permission-1", { kind: "edit", content: [diff] }));
    expect(mirror.cards().map((card) => card.diff !== undefined)).toEqual([true, false]);
  });
});

describe("a card's life", () => {
  it("settles what never reported an outcome when the message ends", () => {
    const { mirror, settled } = setup();
    mirror.frame(
      frame("c1", { kind: "execute", status: "in_progress", rawInput: { command: "npm test" } }),
    );
    mirror.frame(
      frame("c2", { kind: "execute", status: "completed", rawInput: { command: "ls" } }),
    );
    expect(settled.map((card) => card.id)).toEqual(["c2"]);
    mirror.settleAll("completed");
    expect(settled.map((card) => [card.id, card.status])).toEqual([
      ["c2", "completed"],
      ["c1", "completed"],
    ]);
    expect(mirror.cards().map((card) => card.target)).toEqual(["npm test", "ls"]);
  });

  it("ends an unfinished card as stopped when the turn was stopped", () => {
    const { mirror } = setup();
    mirror.frame(frame("c1", { kind: "execute", rawInput: { command: "sleep 9" } }));
    mirror.settleAll("stopped");
    expect(mirror.cards()[0]?.status).toBe("stopped");
  });

  it("keeps a failed card failed and takes its output and exit code", () => {
    const { mirror } = setup();
    mirror.frame(frame("c1", { kind: "execute", rawInput: { command: "false" } }));
    mirror.frame(frame("c1", { status: "failed", rawOutput: { output: "boom", exitCode: 1 } }));
    mirror.settleAll("completed");
    expect(mirror.cards()[0]).toMatchObject({ status: "failed", output: "boom", exitCode: 1 });
  });

  it("leaves a command SyPi ran for the agent to its own card", () => {
    const { mirror, started } = setup({ "terminal-1": "hi\n" });
    mirror.frame(
      frame("c1", { kind: "execute", content: [{ type: "terminal", terminalId: "terminal-1" }] }),
    );
    expect(started).toEqual([]);
  });
});

describe("unifiedDiff", () => {
  it("is one hunk of just the changed lines, with their counts", () => {
    expect(
      unifiedDiff({ path: "a.ts", oldText: "one\ntwo\nthree", newText: "one\n2\nthree" }),
    ).toEqual({
      text: "--- a.ts\n+++ a.ts\n@@ -2,1 +2,1 @@\n-two\n+2",
      added: 1,
      removed: 1,
    });
  });

  it("treats a new file as all additions", () => {
    expect(unifiedDiff({ path: "n.ts", oldText: null, newText: "a\nb" })).toMatchObject({
      added: 2,
      removed: 0,
    });
  });
});
