import { describe, expect, it } from "vitest";
import { latestRun } from "../../../../../apps/sypi/src/features/statusline/segments.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";

describe("statusline run state", () => {
  it("reads approval while a tool call waits for an answer, and the run's status after", () => {
    const client = createClientStore();
    client.push(
      { type: "session.opened", sessionId: "s", seq: 1, title: "" },
      { type: "run.started", sessionId: "s", seq: 2, runId: "r" },
      { type: "approval.requested", sessionId: "s", seq: 3, approvalId: "a", prompt: "run" },
    );
    client.flush();
    client.switchSession("s");
    expect(latestRun(client.get())).toBe("approval");
    client.push({
      type: "approval.resolved",
      sessionId: "s",
      seq: 4,
      approvalId: "a",
      approved: true,
    });
    client.flush();
    expect(latestRun(client.get())).toBe("running");
  });
});
