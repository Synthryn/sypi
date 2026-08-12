import { describe, expect, it } from "vitest";
import {
  firstRunStartupAction,
  repairFirstRunFromStartup,
  resumeStartupAfterRepairRetry,
  shouldRunFirstTimeSetup,
  showFirstTimeSetup,
} from "../src/cli/startup-ui.ts";
import { FIRST_RUN_SCENE_REVISION, SettingsManager } from "../src/core/settings-manager.ts";
import type { SettingsScope, SettingsStorage } from "../src/core/settings-storage.ts";

class MemorySettingsStorage implements SettingsStorage {
  global: string | undefined;
  project: string | undefined;
  readonly writes: SettingsScope[] = [];

  constructor(global?: Record<string, unknown>, project?: Record<string, unknown>) {
    this.global = global === undefined ? undefined : JSON.stringify(global);
    this.project = project === undefined ? undefined : JSON.stringify(project);
  }

  withLock(scope: SettingsScope, fn: (current: string | undefined) => string | undefined): void {
    const current = scope === "global" ? this.global : this.project;
    const next = fn(current);
    if (next === undefined) return;
    this.writes.push(scope);
    if (scope === "global") {
      this.global = next;
    } else {
      this.project = next;
    }
  }
}

describe("first-run receipt recovery", () => {
  it("records scene revision and confirmed answers in one global write", async () => {
    const storage = new MemorySettingsStorage({ defaultModel: "existing/model" });
    const manager = SettingsManager.fromStorage(storage, { projectTrusted: false });
    storage.writes.length = 0;

    manager.completeFirstRun("dark", false, 123, {
      provider: "bundled",
      model: "local-small",
    });
    await manager.flush();

    expect(storage.writes).toEqual(["global"]);
    expect(JSON.parse(storage.global ?? "")).toMatchObject({
      theme: "dark",
      enableAnalytics: false,
      defaultProvider: "bundled",
      defaultModel: "local-small",
      firstRun: {
        completedAt: 123,
        sceneRevision: FIRST_RUN_SCENE_REVISION,
        outcome: "completed",
        answers: {
          theme: "dark",
          shareAnalytics: false,
          modelSelection: { provider: "bundled", model: "local-small" },
        },
      },
    });
  });

  it("migrates a valid legacy receipt without writing or reasking confirmed choices", () => {
    const storage = new MemorySettingsStorage({
      theme: "dark",
      enableAnalytics: false,
      defaultProvider: "bundled",
      defaultModel: "local-small",
      firstRun: { completedAt: 123, revision: 1, outcome: "completed" },
    });
    const manager = SettingsManager.fromStorage(storage, { projectTrusted: false });

    expect(manager.getFirstRunState()).toEqual({
      status: "complete",
      completion: {
        completedAt: 123,
        sceneRevision: FIRST_RUN_SCENE_REVISION,
        outcome: "completed",
        answers: {
          theme: "dark",
          shareAnalytics: false,
          modelSelection: { provider: "bundled", model: "local-small" },
        },
      },
    });
    expect(storage.writes).toEqual([]);
    expect(firstRunStartupAction(manager)).toEqual({ kind: "defer" });
  });

  it("keeps pending state on resumed startup and declined replay", async () => {
    const pending = SettingsManager.inMemory();
    expect(await showFirstTimeSetup(pending, { launch: "resume" })).toBe("continue");
    expect(pending.getFirstRunState()).toEqual({
      status: "pending",
      defaults: { shareAnalytics: false },
    });

    const replay = SettingsManager.inMemory({
      defaultProvider: "bundled",
      defaultModel: "local-small",
      firstRun: {
        completedAt: 123,
        sceneRevision: FIRST_RUN_SCENE_REVISION,
        outcome: "completed",
        answers: {
          theme: "dark",
          shareAnalytics: false,
          modelSelection: { provider: "bundled", model: "local-small" },
        },
      },
    });
    const before = replay.getGlobalSettings();
    let confirmations = 0;

    expect(
      await showFirstTimeSetup(replay, {
        launch: "replay",
        confirmReplay: async (completion) => {
          confirmations += 1;
          expect(completion.answers?.modelSelection).toEqual({
            provider: "bundled",
            model: "local-small",
          });
          return false;
        },
      }),
    ).toBe("continue");

    expect(confirmations).toBe(1);
    expect(replay.getGlobalSettings()).toEqual(before);
  });

  it("routes malformed receipts to repair without recreating or overwriting them", () => {
    const malformed = JSON.stringify({
      defaultProvider: "bundled",
      defaultModel: "local-small",
      firstRun: { completedAt: 123, sceneRevision: 99, outcome: "completed" },
    });
    const storage = new MemorySettingsStorage();
    storage.global = malformed;
    const manager = SettingsManager.fromStorage(storage, { projectTrusted: false });

    expect(firstRunStartupAction(manager)).toMatchObject({ kind: "repair" });
    expect(shouldRunFirstTimeSetup(manager)).toBe(true);
    expect(shouldRunFirstTimeSetup(manager, "resume")).toBe(false);
    expect(() => manager.completeFirstRun("dark", false, 456)).toThrow(
      "repair malformed first-run completion",
    );
    expect(storage.global).toBe(malformed);
    expect(storage.writes).toEqual([]);
  });

  it("keeps a --setup replay request across a repair retry", async () => {
    const manager = SettingsManager.inMemory({
      defaultProvider: "bundled",
      defaultModel: "local-small",
      firstRun: {
        completedAt: 123,
        sceneRevision: FIRST_RUN_SCENE_REVISION,
        outcome: "completed",
        answers: {
          theme: "dark",
          shareAnalytics: false,
          modelSelection: { provider: "bundled", model: "local-small" },
        },
      },
    });
    let confirmations = 0;

    await expect(
      resumeStartupAfterRepairRetry(manager, {
        launch: "replay",
        confirmReplay: async () => {
          confirmations += 1;
          return false;
        },
      }),
    ).resolves.toBe("continue");

    expect(confirmations).toBe(1);
  });

  it("repairs a receipt only after the startup repair action and preserves valid choices", async () => {
    const storage = new MemorySettingsStorage({
      theme: "synthryn",
      enableAnalytics: true,
      defaultProvider: "bundled",
      defaultModel: "local-small",
      firstRun: { completedAt: 123, sceneRevision: 99, outcome: "completed" },
    });
    const manager = SettingsManager.fromStorage(storage, { projectTrusted: false });

    await repairFirstRunFromStartup(manager, () => 456);

    expect(storage.writes).toEqual(["global"]);
    expect(manager.getFirstRunState()).toEqual({
      status: "complete",
      completion: {
        completedAt: 456,
        sceneRevision: FIRST_RUN_SCENE_REVISION,
        outcome: "completed",
        answers: {
          theme: "synthryn",
          shareAnalytics: true,
          modelSelection: { provider: "bundled", model: "local-small" },
        },
      },
    });
  });
});
