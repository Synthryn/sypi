import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CheckpointLifecycle, type CheckpointStorePort } from "../src/core/checkpoint-lifecycle.ts";

function store(overrides: Pick<CheckpointStorePort, "snapshot" | "head">): CheckpointStorePort {
  return {
    ...overrides,
    label: async () => undefined,
    list: async () => [],
    resolveRef: async () => undefined,
    restoreFiles: async () => 0,
    restoreFile: async () => ({ kind: "missing" }),
  };
}

function lifecycle(
  stores: Map<string, CheckpointStorePort>,
  records: unknown[],
): CheckpointLifecycle {
  return new CheckpointLifecycle({
    run: async () => ({ code: 0, stdout: "", stderr: "" }),
    config: () => ({ listLimit: 20, execOutputClamp: 500 }),
    record: (entry) => records.push(entry),
    createStore: (cwd) => {
      const storeForCwd = stores.get(cwd);
      if (storeForCwd === undefined) throw new Error(`missing store: ${cwd}`);
      return storeForCwd;
    },
  });
}

describe("checkpoint lifecycle", () => {
  it("has no root extension carrier", () => {
    expect(existsSync(new URL("../../../extensions/sypi-checkpoint", import.meta.url))).toBe(false);
  });

  it("records committed automatic snapshots and tracks pre-turn commit per cwd", async () => {
    const records: unknown[] = [];
    const stores = new Map<string, CheckpointStorePort>([
      [".", store({ snapshot: async () => ({ kind: "unchanged" }), head: async () => "head-one" })],
      [
        "..",
        store({
          snapshot: async () => ({ kind: "committed", commit: "fork-two", files: 1 }),
          head: async () => "fork-two",
        }),
      ],
    ]);
    const subject = lifecycle(stores, records);
    await subject.onTurnStart(".", "entry-one");
    await subject.onBeforeFork("..", "entry-two");
    expect(subject.preTurnCommit(".")).toBe("head-one");
    expect(records).toEqual([
      { commit: "head-one", trigger: "turn start", entryId: "entry-one" },
      { commit: "fork-two", trigger: "fork", entryId: "entry-two" },
    ]);
  });

  it("swallows snapshot failure so tool-result flow cannot fail", async () => {
    const subject = lifecycle(
      new Map([
        [
          ".",
          store({
            snapshot: async () => {
              throw new Error("git unavailable");
            },
            head: async () => undefined,
          }),
        ],
      ]),
      [],
    );
    expect(await subject.onSuccessfulToolResult({ cwd: ".", trigger: "write" })).toBeUndefined();
  });
});
