import { describe, expect, it } from "vitest";
import type { ChildWorkStatus } from "../../../../packages/protocol/src/child-work-contract.ts";
import type { RuntimeEntry } from "../../../../apps/sypi/src/runtime/adapter.ts";
import {
  agentsFromQueue,
  createSubagentSource,
} from "../../../../apps/sypi/src/runtime/subagents.ts";

const ref = (runId: string) => ({
  identity: { runtimeId: "rt", historyId: "h", sessionId: `s-${runId}` },
  submissionId: `sub-${runId}`,
  execution: { profileId: "p", runId, generation: "1", configRevision: "c" },
});

const status = (runId: string, over: Partial<ChildWorkStatus> = {}): ChildWorkStatus => ({
  child: ref(runId),
  parent: ref("parent"),
  roleLabel: "Reviewer",
  model: "main-model",
  lifecycle: "running",
  outcome: null,
  retirement: "active",
  ...over,
});

describe("agentsFromQueue", () => {
  it("maps lifecycle and outcome to the states a person reads", () => {
    const states = agentsFromQueue(
      [
        status("a", { lifecycle: "queued" }),
        status("b"),
        status("c", { lifecycle: "stopping" }),
        status("d", { lifecycle: "terminal", outcome: "completed" }),
        status("e", { lifecycle: "terminal", outcome: "interrupted" }),
        status("f", { lifecycle: "terminal", outcome: "denied" }),
        status("g", { lifecycle: "terminal", outcome: "unknown" }),
      ],
      [],
      1000,
    ).map((agent) => agent.state);
    expect(states).toEqual([
      "queued",
      "running",
      "stopping",
      "completed",
      "stopped",
      "failed",
      "unknown",
    ]);
  });

  it("marks the children the runtime says work in their own worktree", () => {
    const agents = agentsFromQueue([status("a", { isolated: true }), status("b")], [], 1000);
    expect(agents.map((agent) => agent.isolated)).toEqual([true, undefined]);
  });

  it("keeps the first sight of start and end across readbacks", () => {
    const first = agentsFromQueue([status("a", { lifecycle: "queued" })], [], 1000);
    expect(first[0]?.startedAt).toBeUndefined();
    const running = agentsFromQueue([status("a")], first, 2000);
    expect(running[0]?.startedAt).toBe(2000);
    const done = agentsFromQueue(
      [status("a", { lifecycle: "terminal", outcome: "completed" })],
      running,
      5000,
    );
    expect(done[0]).toMatchObject({ startedAt: 2000, endedAt: 5000 });
    const later = agentsFromQueue(
      [status("a", { lifecycle: "terminal", outcome: "completed" })],
      done,
      9000,
    );
    expect(later[0]).toMatchObject({ startedAt: 2000, endedAt: 5000 });
  });

  it("names the serving model, carries the passed-over ones and turns the result into a transcript", () => {
    const [agent] = agentsFromQueue(
      [
        status("a", {
          lifecycle: "terminal",
          outcome: "completed",
          resultText: "All clear",
          served: {
            model: "alt-model",
            fellBackFrom: [{ model: "main-model", reason: "rate-limit" }],
          },
        }),
      ],
      [],
      1000,
    );
    expect(agent?.model).toBe("alt-model");
    expect(agent?.served?.fellBackFrom).toEqual([{ model: "main-model", reason: "rate-limit" }]);
    expect(agent?.transcript).toMatchObject([{ kind: "assistant", content: "All clear" }]);
  });

  it("falls back to the role's own model before anything served", () => {
    expect(agentsFromQueue([status("a")], [], 1)[0]?.model).toBe("main-model");
  });
});

const said = (id: string, content: string): RuntimeEntry => ({
  id,
  kind: "assistant",
  status: "completed",
  content,
});
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("the source's own entries per child", () => {
  it("reads a running child again on every readback so its entries stream, and a finished one once", async () => {
    const reads: string[] = [];
    let entries = [said("a1", "first")];
    const source = createSubagentSource(undefined, async (id) => {
      reads.push(id);
      return entries;
    });
    source.follow([status("a", { intent: "Reading the diff" })], 1000);
    await flush();
    expect(source.agents.get()[0]).toMatchObject({
      intent: "Reading the diff",
      transcript: [{ content: "first" }],
    });
    entries = [said("a1", "first"), said("a2", "second")];
    source.follow([status("a")], 2000);
    await flush();
    expect(source.agents.get()[0]?.transcript).toHaveLength(2);
    const ended = status("a", { lifecycle: "terminal", outcome: "completed", resultText: "done" });
    source.follow([ended], 3000);
    await flush();
    source.follow([ended], 4000);
    await flush();
    expect(reads).toEqual(["a", "a", "a"]);
    expect(source.agents.get()[0]?.transcript).toHaveLength(2);
  });

  it("keeps the result text while the runtime has no entries or the read fails", async () => {
    const source = createSubagentSource(undefined, async () => {
      throw new Error("gone");
    });
    source.follow(
      [status("a", { lifecycle: "terminal", outcome: "completed", resultText: "All clear" })],
      1,
    );
    await flush();
    expect(source.agents.get()[0]?.transcript).toMatchObject([{ content: "All clear" }]);
  });

  it("reads a child once more when it ended while an earlier read was still in flight", async () => {
    let release: (() => void) | undefined;
    let entries = [said("a1", "first")];
    let calls = 0;
    const source = createSubagentSource(undefined, async () => {
      const snapshot = entries;
      if (calls++ === 0) await new Promise<void>((resolve) => (release = resolve));
      return snapshot;
    });
    source.follow([status("a")], 1000);
    entries = [said("a1", "first"), said("a2", "final answer")];
    source.follow(
      [status("a", { lifecycle: "terminal", outcome: "completed", resultText: "done" })],
      2000,
    );
    release?.();
    await flush();
    await flush();
    expect(source.agents.get()[0]?.transcript).toHaveLength(2);
    expect(calls).toBe(2);
  });
});
