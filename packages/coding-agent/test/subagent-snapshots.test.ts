import { describe, expect, it } from "vitest";
import type { SubagentAgentDef } from "../src/core/subagent-facade.ts";
import {
  AgentManager,
  type ManagerDeps,
  type SubagentAgentSnapshot,
} from "../src/core/subagent-manager.ts";

const DEF: SubagentAgentDef = { name: "coder", description: "", prompt: "" };

function managerDeps(over: Partial<ManagerDeps>): ManagerDeps {
  return {
    repoRoot: "/repo",
    worktreeRoot: "/worktrees",
    git: async (): Promise<void> => {},
    launch: () => ({ wait: new Promise<{ ok: boolean }>(() => {}), cancel: (): void => {} }),
    summarize: async (): Promise<string> => "working",
    now: (): number => 1_000,
    idFor: (ordinal): string => `agent-${ordinal + 1}`,
    onChange: (): void => {},
    ...over,
  };
}

describe("AgentManager snapshots", () => {
  it("isolates and freezes live reads and change notifications", async () => {
    const changes: Array<readonly SubagentAgentSnapshot[]> = [];
    const manager = new AgentManager(
      managerDeps({
        onChange: (records) => {
          changes.push(records);
        },
      }),
    );

    const spawned = await manager.spawn(DEF, "task");
    const initial = changes[0]?.[0];
    if (initial === undefined) throw new Error("initial snapshot missing");
    const spawnedTail = spawned.tail;
    if (spawnedTail === undefined) throw new Error("spawned tail missing");
    expect(Object.isFrozen(spawned)).toBe(true);
    expect(Object.isFrozen(spawnedTail)).toBe(true);
    expect(Reflect.set(spawned, "summary", "tampered")).toBe(false);
    expect(Reflect.set(spawnedTail, 0, "tampered")).toBe(false);
    expect(Object.isFrozen(changes[0])).toBe(true);
    expect(Object.isFrozen(initial)).toBe(true);
    expect(Object.isFrozen(initial["tail"])).toBe(true);
    expect(initial).not.toBe(spawned);

    expect(Reflect.set(initial, "summary", "tampered")).toBe(false);
    expect(manager.status(spawned.id)?.summary).toBe("starting");

    const firstList = manager.list();
    const first = firstList[0];
    if (first === undefined) throw new Error("list snapshot missing");
    expect(Object.isFrozen(firstList)).toBe(true);
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.tail)).toBe(true);
    expect(manager.list()[0]).not.toBe(first);

    manager.appendTail(spawned.id, ["new activity"]);
    expect(first.tail).toEqual([]);
    expect(manager.status(spawned.id)?.tail).toEqual(["new activity"]);
    expect(changes[0]?.[0]?.["summary"]).toBe("starting");
  });

  it("clones settled records across wait, history, and activity views", async () => {
    let settle: ((outcome: { ok: boolean; result?: string }) => void) | undefined;
    const manager = new AgentManager(
      managerDeps({
        launch: () => ({
          wait: new Promise<{ ok: boolean; result?: string }>((resolve) => {
            settle = resolve;
          }),
          cancel: (): void => {},
        }),
        pruneWorktree: async (): Promise<void> => {},
      }),
    );
    const spawned = await manager.spawn(DEF, "task", { worktree: true });
    const handoff = JSON.stringify({
      version: 1,
      status: "done",
      summary: "finished",
      findings: ["one"],
      nextSteps: ["two"],
      confidence: "high",
      artifacts: [{ type: "note", text: "three" }],
    });
    settle?.({ ok: true, result: handoff });
    await Promise.resolve();
    await Promise.resolve();

    const waited = await manager.waitFor(spawned.id);
    if (waited === undefined) throw new Error("wait snapshot missing");
    expect(Object.isFrozen(waited)).toBe(true);
    expect(Object.isFrozen(waited.handoff)).toBe(true);
    expect(Object.isFrozen(waited.handoff?.findings)).toBe(true);
    expect(Object.isFrozen(waited.handoff?.nextSteps)).toBe(true);
    expect(Object.isFrozen(waited.handoff?.artifacts)).toBe(true);
    const artifact = waited.handoff?.artifacts[0];
    if (artifact === undefined) throw new Error("handoff artifact missing");
    expect(Object.isFrozen(artifact)).toBe(true);
    expect(Reflect.set(artifact, "text", "tampered")).toBe(false);
    expect(Reflect.set(waited, "result", "tampered")).toBe(false);
    expect(manager.status(spawned.id)?.result).toBe(handoff);
    expect(manager.status(spawned.id)?.handoff?.artifacts[0]).toEqual({
      type: "note",
      text: "three",
    });

    const history = manager.history();
    const entry = manager.historyEntry(spawned.id);
    if (entry === undefined) throw new Error("history snapshot missing");
    expect(Object.isFrozen(history)).toBe(true);
    expect(Object.isFrozen(entry)).toBe(true);
    expect(entry).not.toBe(waited);
    expect(Reflect.set(entry, "summary", "tampered")).toBe(false);
    expect(manager.status(spawned.id)?.summary).toBe("finished");

    await manager.prune(spawned.id);
    const activity = manager.activity();
    expect(Object.isFrozen(activity)).toBe(true);
    expect(Object.isFrozen(activity.current)).toBe(true);
    expect(Object.isFrozen(activity.timeline)).toBe(true);
    expect(activity.current).toEqual([]);
    const timelineEntry = activity.timeline[0];
    if (timelineEntry === undefined) throw new Error("timeline snapshot missing");
    expect(Object.isFrozen(timelineEntry)).toBe(true);
    expect(timelineEntry).not.toBe(entry);
    expect(manager.historyEntry(spawned.id)?.result).toBe(handoff);
  });
});
