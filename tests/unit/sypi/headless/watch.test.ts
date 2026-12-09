import { describe, expect, it } from "vitest";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import { createRuntimeAdapter } from "../../../../apps/sypi/src/runtime/adapter.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { watchRun, type HeadlessEvent } from "../../../../apps/sypi/src/headless/watch.ts";

const execution = (runId: string) => ({
  profileId: "p",
  runId,
  generation: "g",
  configRevision: "c",
});

const projection = (state: Record<string, unknown>) => {
  const replay = replayEventProjection(
    new TextEncoder().encode(
      `${JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
        cursor: "0",
        state: { completedStreams: [], runtime: "active", ...state },
        recent: [],
      })}\n`,
    ),
    [],
  );
  if (replay.status !== "applied") throw new Error("test snapshot must be valid");
  return replay.projection;
};

const detail = { tool: "command", arguments: "argv: x", scope: "x" };

describe("watchRun approvals", () => {
  it("reports only the approvals the run itself raised", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    const adapter = createRuntimeAdapter(client);
    const profile = { label: "P" };
    adapter.ingest({
      profile,
      projection: projection({ submissions: [], waitingApprovals: [] }),
      transcript: [],
    });
    const events: HeadlessEvent[] = [];
    watchRun(client, (event) => events.push(event));
    adapter.ingest({
      profile,
      projection: projection({
        submissions: [
          {
            submissionId: "sub-1",
            clientId: "c",
            disposition: "started",
            execution: execution("run-a"),
            terminal: null,
          },
        ],
        waitingApprovals: [
          {
            approvalId: "own",
            submissionId: "sub-1",
            clientId: "c",
            execution: execution("run-a"),
          },
        ],
      }),
      transcript: [
        { id: "tool-sub-1-1", kind: "tool", status: "running", tool: "command", content: "" },
      ],
      // One approval from the run's own execution (a package's), one from another session's.
      waitingElsewhere: ["package", "foreign"],
      approvalRuns: { package: "run-a", foreign: "run-other" },
      approvalDetails: { own: detail, package: detail, foreign: detail },
    });
    client.flush();
    const asked = events.flatMap((event) =>
      event.type === "approval_request" ? [event.approvalId] : [],
    );
    expect(asked.toSorted()).toEqual(["own", "package"]);
    // The TUI still lists the other session's request.
    expect(client.get().entities.approvals["foreign"]?.status).toBe("pending");
  });
});

describe("watchRun runs", () => {
  it("ignores a run another session starts on the same runtime", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    client.push({ type: "session.opened", sessionId: "s1", seq: 1, title: "Mine" });
    client.push({ type: "session.opened", sessionId: "s2", seq: 1, title: "Other" });
    client.switchSession("s1");
    const events: HeadlessEvent[] = [];
    watchRun(client, (event) => events.push(event));
    client.push({ type: "run.started", sessionId: "s2", seq: 2, runId: "foreign" });
    client.push({
      type: "run.finished",
      sessionId: "s2",
      seq: 3,
      runId: "foreign",
      status: "done",
    });
    client.flush();
    expect(events).toEqual([]);
    client.push({ type: "run.started", sessionId: "s1", seq: 2, runId: "mine" });
    client.push({ type: "run.finished", sessionId: "s1", seq: 3, runId: "mine", status: "done" });
    client.flush();
    expect(events).toEqual([{ type: "done", ok: true, awaitingAsyncWork: false, runs: 1 }]);
  });
});
