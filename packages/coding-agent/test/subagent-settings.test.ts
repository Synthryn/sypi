import { describe, expect, it } from "vitest";
import type { SubagentAgentDef } from "../src/core/subagent-facade.ts";
import { AgentManager, type ManagerDeps } from "../src/core/subagent-manager.ts";
import {
  DEFAULT_SUBAGENT_SETTINGS,
  normalizeSubagentSettings,
} from "../src/core/subagent-settings.ts";

const DEF: SubagentAgentDef = { name: "coder", description: "", prompt: "" };

function managerDeps(over: Partial<ManagerDeps>): ManagerDeps {
  return {
    repoRoot: "/repo",
    worktreeRoot: "/worktrees",
    git: async () => {},
    launch: () => ({ wait: new Promise<{ ok: boolean }>(() => {}), cancel: () => {} }),
    summarize: async () => "working",
    now: () => 1_000,
    idFor: (ordinal) => `agent-${ordinal + 1}`,
    onChange: () => {},
    ...over,
  };
}

describe("subagent settings", () => {
  it("uses safe defaults and clamps malformed profile values", () => {
    expect(normalizeSubagentSettings(undefined)).toEqual(DEFAULT_SUBAGENT_SETTINGS);
    expect(
      normalizeSubagentSettings({
        maxConcurrent: 999,
        shutdownWaitMs: -1,
        waitTimeoutMs: Number.NaN,
        monitorRefreshMs: 1,
        activityTailLines: 1,
        defaultWorktree: true,
        preserveCancelledWorktrees: true,
      }),
    ).toEqual({
      ...DEFAULT_SUBAGENT_SETTINGS,
      maxConcurrent: 32,
      shutdownWaitMs: 1_000,
      monitorRefreshMs: 100,
      activityTailLines: 8,
      defaultWorktree: true,
      preserveCancelledWorktrees: true,
    });
  });

  it("reads the active limit and tail size dynamically", async () => {
    let limit = 1;
    let tailSize = 2;
    const manager = new AgentManager(
      managerDeps({
        maxConcurrent: () => limit,
        activityTailLines: () => tailSize,
      }),
    );
    const first = await manager.spawn(DEF, "first");
    await expect(manager.spawn(DEF, "blocked")).rejects.toThrow(/concurrency limit/);
    limit = 2;
    const second = await manager.spawn(DEF, "second");
    manager.appendTail(second.id, ["one", "two", "three"]);
    expect(manager.status(second.id)?.tail).toEqual(["two", "three"]);
    tailSize = 1;
    manager.appendTail(first.id, ["latest"]);
    manager.appendTail(first.id, ["newest"]);
    expect(manager.status(first.id)?.tail).toEqual(["newest"]);
  });

  it("can preserve an isolated worktree when cancellation is configured to do so", async () => {
    let settle: ((outcome: { ok: boolean }) => void) | undefined;
    const pruned: string[] = [];
    const manager = new AgentManager(
      managerDeps({
        preserveCancelledWorktrees: true,
        launch: () => ({
          wait: new Promise<{ ok: boolean }>((resolve) => {
            settle = resolve;
          }),
          cancel: () => {},
        }),
        pruneWorktree: async (record) => {
          pruned.push(record.id);
        },
      }),
    );
    const record = await manager.spawn(DEF, "task", { worktree: true });
    manager.cancel(record.id);
    settle?.({ ok: false });
    await Promise.resolve();
    await Promise.resolve();
    expect(pruned).toEqual([]);
    expect(manager.status(record.id)?.status).toBe("canceled");
  });
});
