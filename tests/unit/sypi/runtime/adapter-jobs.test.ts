import { expect, it } from "vitest";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import type { JobActivity } from "../../../../packages/client/src/run-activity.ts";
import { createRuntimeAdapter } from "../../../../apps/sypi/src/runtime/adapter.ts";

const job: JobActivity = {
  jobId: "job-1",
  callId: "call-1",
  label: "pnpm test",
  status: "running",
  startedAt: 5,
  endedAt: null,
  exitCode: null,
  signal: null,
  outputBytes: 0,
  tail: "",
};

it("a background job follows the runtime's reports until it ends and then stays as it ended", () => {
  const client = createClientStore({ schedule: () => () => undefined });
  const adapter = createRuntimeAdapter(client);
  const empty = replayEventProjection(
    new TextEncoder().encode(
      `${JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
        cursor: "0",
        state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "active" },
        recent: [],
      })}\n`,
    ),
    [],
  );
  if (empty.status !== "applied") throw new Error("test snapshot must be valid");
  const base = { profile: { label: "Default" }, projection: empty.projection, transcript: [] };
  const ingest = (...jobs: JobActivity[]) => {
    adapter.ingest({ ...base, activity: { todos: [], intent: null, tools: [], asks: [], jobs } });
    client.flush();
  };
  ingest(job);
  expect(client.get().entities.jobs["job-1"]).toMatchObject({
    sessionId: "s",
    label: "pnpm test",
    status: "running",
  });
  ingest({ ...job, outputBytes: 11, tail: "all green\n" });
  expect(client.get().entities.jobs["job-1"]).toMatchObject({
    outputBytes: 11,
    tail: "all green\n",
  });
  ingest({
    ...job,
    status: "exited",
    exitCode: 0,
    endedAt: 9,
    outputBytes: 11,
    tail: "all green\n",
  });
  expect(client.get().entities.jobs["job-1"]).toMatchObject({ status: "exited", exitCode: 0 });
  // A snapshot that still says running (an older readback) does not undo it.
  ingest(job);
  expect(client.get().entities.jobs["job-1"]?.status).toBe("exited");
});
