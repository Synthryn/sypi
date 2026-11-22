import { describe, expect, it } from "vitest";
import type { ChildWorkStatus } from "../../../../packages/protocol/src/child-work-contract.ts";
import { agentsFromQueue } from "./subagents.ts";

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
