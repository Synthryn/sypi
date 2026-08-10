import { describe, expect, it } from "vitest";
import {
  MAX_RENDERED_RUNS,
  formatElapsed,
  normalizeRunsSnapshot,
  renderRunsMarkup,
  statusLabel,
} from "./runs.js";

function snapshot(records: readonly Record<string, unknown>[], capabilities?: unknown) {
  return {
    session: { id: "session-1" },
    agents: [{ sessionId: "session-1", availableAgents: ["coder", "reviewer"], records }],
    ...(capabilities === undefined ? {} : { capabilities }),
  };
}

describe("remote runs surface", () => {
  it("normalizes the active session into stable, useful rows", () => {
    const model = normalizeRunsSnapshot(
      snapshot([
        {
          id: "done-1",
          name: "reviewer",
          task: "Review the change",
          status: "done",
          startedAt: 1_000,
          finishedAt: 91_000,
          summary: "review complete",
          model: "luna",
          toolCalls: 4,
        },
        {
          id: "run-1",
          name: "coder",
          task: "Build the screen",
          status: "running",
          startedAt: 1_000,
          summary: "writing the screen",
          unreadCount: 2,
          toolCalls: 7,
          worktree: "/tmp/agent-1",
        },
        {
          id: "approval-1",
          name: "tester",
          task: "Run checks",
          status: "needs-approval",
          startedAt: 61_000,
        },
      ]),
      121_000,
    );

    expect(model.enabled).toBe(true);
    expect(model.availableAgents).toEqual(["coder", "reviewer"]);
    expect(model.records.map((run) => run.id)).toEqual(["run-1", "approval-1", "done-1"]);
    expect(model.records[0]).toMatchObject({
      name: "coder",
      status: "running",
      model: "Model not reported",
      elapsed: "2m 00s",
      unread: 2,
      toolCalls: 7,
    });
    expect(model.records[1]).toMatchObject({ status: "needs-approval", unread: 1 });
    expect(model.active).toBe(1);
    expect(model.attention).toBe(1);
  });

  it("reports capability-disabled hosts honestly", () => {
    const model = normalizeRunsSnapshot(snapshot([], { multiAgent: false }));
    expect(model.enabled).toBe(false);
    expect(model.reason).toContain("multi-agent");
    expect(renderRunsMarkup(model)).toContain("unavailable on this host");
  });

  it("reads the manifest form of an unavailable optional module", () => {
    const model = normalizeRunsSnapshot(
      snapshot([], {
        manifest: {
          modules: [
            {
              id: "multi-agent",
              status: "unavailable",
              enabled: false,
              available: false,
              reason: "extension is not installed",
            },
          ],
        },
      }),
    );
    expect(model.enabled).toBe(false);
    expect(model.reason).toBe("extension is not installed");
  });

  it("bounds large DOM output while retaining search and required actions", () => {
    const records = Array.from({ length: MAX_RENDERED_RUNS + 25 }, (_, index) => ({
      id: `agent-${index}`,
      name: `agent-${index}`,
      task: `Task ${index}`,
      status: "running",
      startedAt: 1_000,
    }));
    const model = normalizeRunsSnapshot(snapshot(records), 2_000);
    const markup = renderRunsMarkup(model);
    expect((markup.match(/class="runs-card /gu) ?? []).length).toBe(MAX_RENDERED_RUNS);
    expect(markup).toContain("Showing 80 of 105 matching runs");
    expect(markup).toContain('data-run-action="inspect"');
    expect(markup).toContain('data-run-action="open"');
    expect(markup).toContain('data-run-action="steer"');
    expect(markup).toContain('data-run-action="cancel"');
  });

  it("filters by status and safely escapes task content", () => {
    const model = normalizeRunsSnapshot(
      snapshot([
        {
          id: "one",
          name: "one",
          task: "<unsafe>",
          status: "failed",
          startedAt: 1,
          result: "failure",
        },
        { id: "two", name: "two", task: "ship", status: "done", startedAt: 1 },
      ]),
      2_000,
    );
    const markup = renderRunsMarkup(model, { filter: "finished", search: "unsafe" });
    expect(markup).toContain("one");
    expect(markup).toContain("&lt;unsafe&gt;");
    expect(markup).not.toContain(">unsafe<");
    expect(markup).not.toContain('data-run-id="two"');
  });

  it("formats elapsed time without a live clock dependency", () => {
    expect(formatElapsed(1_000, 2_000)).toBe("1s");
    expect(formatElapsed(1_000, 62_000)).toBe("1m 01s");
    expect(formatElapsed(1_000, 3_661_000)).toBe("1h 01m");
    expect(formatElapsed(1_000, 90_061_000)).toBe("1d 01h");
    expect(statusLabel("needs_approval")).toBe("Needs approval");
  });
});
