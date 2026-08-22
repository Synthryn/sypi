import { describe, expect, it } from "vitest";

import {
  ModeLeaseManager,
  type ModeController,
  type ModePriorState,
  type TerminalMode,
} from "../src/index.ts";

interface ControllerState {
  readonly prior: Readonly<Partial<Record<TerminalMode, ModePriorState>>>;
  readonly calls: string[];
}

interface Deferred<Value> {
  readonly promise: Promise<Value>;
  resolve(value: Value): void;
}

function deferred<Value>(): Deferred<Value> {
  let resolvePromise: ((value: Value) => void) | undefined;
  const promise = new Promise<Value>((resolve) => {
    resolvePromise = resolve;
  });
  return {
    promise,
    resolve(value) {
      if (resolvePromise === undefined) throw new Error("missing deferred resolver");
      resolvePromise(value);
    },
  };
}

function controller(state: ControllerState): ModeController {
  return {
    read(mode) {
      return state.prior[mode] ?? "disabled";
    },
    set(mode, enabled) {
      state.calls.push(`${mode}:${enabled ? "enabled" : "disabled"}`);
    },
  };
}

function modeCall(mode: TerminalMode, enabled: boolean): string {
  return `${mode}:${enabled ? "enabled" : "disabled"}`;
}

describe("SyTUI mode leases", () => {
  it("ref-counts a mode and restores it only after the final release", async () => {
    const state: ControllerState = { prior: {}, calls: [] };
    const manager = new ModeLeaseManager(controller(state));
    const first = await manager.acquire("raw", { surfaceId: "app", surfaceKind: "fullscreen" });
    const second = await manager.acquire("raw", { surfaceId: "app", surfaceKind: "fullscreen" });

    expect(state.calls).toEqual(["raw:enabled"]);
    await expect(first.release()).resolves.toMatchObject({ restored: false, record: { count: 1 } });
    await expect(second.release()).resolves.toMatchObject({ restored: true, record: { count: 0 } });
    expect(state.calls).toEqual(["raw:enabled", "raw:disabled"]);
    expect(manager.snapshot.leases).toHaveLength(0);
  });

  it("shares one TTY-global mode lease across surfaces", async () => {
    const state: ControllerState = { prior: {}, calls: [] };
    const manager = new ModeLeaseManager(controller(state));
    const first = await manager.acquire("raw", {
      surfaceId: "first",
      surfaceKind: "fullscreen",
    });
    const second = await manager.acquire("raw", {
      surfaceId: "second",
      surfaceKind: "inline",
    });

    expect(state.calls).toEqual(["raw:enabled"]);
    expect(manager.snapshot.leases).toMatchObject([
      { mode: "raw", surfaceId: "first", count: 1 },
      { mode: "raw", surfaceId: "second", count: 1 },
    ]);

    await first.release();
    expect(state.calls).toEqual(["raw:enabled"]);
    await expect(second.release()).resolves.toMatchObject({
      surfaceId: "second",
      restored: true,
    });
    expect(state.calls).toEqual(["raw:enabled", "raw:disabled"]);
  });

  it("uses one physical mode key for prior state, capacity, and teardown", async () => {
    let reads = 0;
    const calls: string[] = [];
    const manager = new ModeLeaseManager(
      {
        read() {
          reads += 1;
          return "disabled" as const;
        },
        set(mode, enabled) {
          calls.push(modeCall(mode, enabled));
        },
      },
      { maxLeases: 1 },
    );

    const first = await manager.acquire("raw", {
      surfaceId: "first",
      surfaceKind: "fullscreen",
    });
    const second = await manager.acquire("raw", {
      surfaceId: "second",
      surfaceKind: "inline",
    });

    expect(reads).toBe(1);
    expect(manager.snapshot.leases).toMatchObject([
      { mode: "raw", surfaceId: "first", priorState: "disabled" },
      { mode: "raw", surfaceId: "second", priorState: "disabled" },
    ]);
    await expect(
      manager.acquire("cursor", { surfaceId: "third", surfaceKind: "fullscreen" }),
    ).rejects.toMatchObject({ code: "SYTUI_MODE_LIMIT_EXCEEDED" });
    await second.release();
    await first.release();
    expect(calls).toEqual(["raw:enabled", "raw:disabled"]);
  });

  it("bounds queued logical surface entries independently of physical modes", async () => {
    const read = deferred<ModePriorState>();
    const manager = new ModeLeaseManager(
      {
        read: () => read.promise,
        set: () => undefined,
      },
      { maxLeases: 1, maxSurfaceEntries: 1 },
    );

    const first = manager.acquire("raw", {
      surfaceId: "first",
      surfaceKind: "fullscreen",
    });
    const second = manager.acquire("raw", {
      surfaceId: "second",
      surfaceKind: "inline",
    });
    read.resolve("disabled");

    await expect(first).resolves.toMatchObject({ mode: "raw", surfaceId: "first" });
    await expect(second).rejects.toMatchObject({
      code: "SYTUI_MODE_LIMIT_EXCEEDED",
      received: "surface-entry capacity",
    });
  });

  it("restores each TTY-global mode once across suspended surfaces", async () => {
    const state: ControllerState = { prior: {}, calls: [] };
    const manager = new ModeLeaseManager(controller(state));
    await manager.acquire("mouse", { surfaceId: "first", surfaceKind: "fullscreen" });
    await manager.acquire("mouse", { surfaceId: "second", surfaceKind: "inline" });

    await expect(manager.suspend()).resolves.toMatchObject({ errors: [] });
    expect(state.calls).toEqual(["mouse:enabled", "mouse:disabled"]);
    await expect(manager.resume()).resolves.toMatchObject({ errors: [] });
    expect(state.calls).toEqual(["mouse:enabled", "mouse:disabled", "mouse:enabled"]);
  });

  it("rejects an acquire queued after close", async () => {
    const state: ControllerState = { prior: {}, calls: [] };
    const manager = new ModeLeaseManager(controller(state));
    const closing = manager.close();
    const acquire = manager.acquire("mouse", {
      surfaceId: "late",
      surfaceKind: "fullscreen",
    });

    await expect(closing).resolves.toMatchObject({ errors: [] });
    await expect(acquire).rejects.toMatchObject({ code: "SYTUI_MODE_CLOSED" });
    expect(state.calls).toEqual([]);
  });

  it("serializes a pending acquire before close restores and succeeds", async () => {
    const read = deferred<ModePriorState>();
    const calls: string[] = [];
    const manager = new ModeLeaseManager({
      read: () => read.promise,
      set(mode, enabled) {
        calls.push(modeCall(mode, enabled));
      },
    });

    const acquire = manager.acquire("mouse", {
      surfaceId: "pending",
      surfaceKind: "fullscreen",
    });
    const closing = manager.close();
    await Promise.resolve();
    expect(calls).toEqual([]);

    read.resolve("disabled");
    await expect(acquire).resolves.toMatchObject({ mode: "mouse" });
    await expect(closing).resolves.toMatchObject({ errors: [] });
    expect(calls).toEqual(["mouse:enabled", "mouse:disabled"]);
    expect(manager.snapshot.leases).toEqual([]);
    await expect(
      manager.acquire("mouse", { surfaceId: "late", surfaceKind: "fullscreen" }),
    ).rejects.toMatchObject({ code: "SYTUI_MODE_CLOSED" });
    expect(calls).toEqual(["mouse:enabled", "mouse:disabled"]);
  });

  it("rejects a late acquire while a close waits for an earlier operation", async () => {
    const read = deferred<ModePriorState>();
    const calls: string[] = [];
    const manager = new ModeLeaseManager({
      read: () => read.promise,
      set(mode, enabled) {
        calls.push(modeCall(mode, enabled));
      },
    });

    const pending = manager.acquire("raw", {
      surfaceId: "pending",
      surfaceKind: "fullscreen",
    });
    const closing = manager.close();
    const late = manager.acquire("mouse", {
      surfaceId: "late",
      surfaceKind: "fullscreen",
    });

    read.resolve("disabled");
    await expect(pending).resolves.toMatchObject({ mode: "raw" });
    await expect(closing).resolves.toMatchObject({ errors: [] });
    await expect(late).rejects.toMatchObject({ code: "SYTUI_MODE_CLOSED" });
    expect(calls).toEqual(["raw:enabled", "raw:disabled"]);
  });

  it("retries close after a failed restoration and recovers later", async () => {
    const calls: string[] = [];
    let setMode: ModeController["set"] = (mode, enabled) => {
      calls.push(modeCall(mode, enabled));
    };
    const manager = new ModeLeaseManager({
      read: () => "disabled",
      set: (mode, enabled) => setMode(mode, enabled),
    });
    await manager.acquire("mouse", { surfaceId: "app", surfaceKind: "fullscreen" });

    setMode = (mode, enabled) => {
      calls.push(modeCall(mode, enabled));
      throw new Error("restore failed");
    };
    const failed = await manager.close();
    expect(failed.errors).toHaveLength(1);
    expect(manager.snapshot).toMatchObject({
      suspended: false,
      leases: [{ mode: "mouse", state: "restoring", count: 1 }],
    });

    setMode = (mode, enabled) => {
      calls.push(modeCall(mode, enabled));
    };
    const recovered = await manager.close();
    expect(recovered.errors).toEqual([]);
    expect(recovered.restored).toMatchObject([{ mode: "mouse", state: "released", count: 0 }]);
    expect(manager.snapshot.leases).toEqual([]);
    expect(calls).toEqual(["mouse:enabled", "mouse:disabled", "mouse:disabled"]);
  });

  it("restores active modes in reverse acquisition order", async () => {
    const state: ControllerState = { prior: {}, calls: [] };
    const manager = new ModeLeaseManager(controller(state));

    await manager.acquire("raw", { surfaceId: "app", surfaceKind: "fullscreen" });
    await manager.acquire("cursor", { surfaceId: "app", surfaceKind: "fullscreen" });
    const report = await manager.restoreAll();

    expect(report.errors).toEqual([]);
    expect(state.calls).toEqual([
      "raw:enabled",
      "cursor:enabled",
      "cursor:disabled",
      "raw:disabled",
    ]);
    expect(manager.snapshot.leases).toHaveLength(0);
  });

  it("restores a previously enabled mode to enabled", async () => {
    const state: ControllerState = { prior: { focus: "enabled" }, calls: [] };
    const manager = new ModeLeaseManager(controller(state));
    const token = await manager.acquire("focus", { surfaceId: "inline", surfaceKind: "inline" });

    await token.release();
    expect(state.calls).toEqual(["focus:enabled", "focus:enabled"]);
  });

  it("rejects alternate-screen ownership by an inline surface", async () => {
    const manager = new ModeLeaseManager(controller({ prior: {}, calls: [] }));

    await expect(
      manager.acquire("alternate-screen", { surfaceId: "inline", surfaceKind: "inline" }),
    ).rejects.toThrow("SYTUI_MODE_INVALID_SURFACE");
  });

  it("restores leases on suspend and reacquires them on resume", async () => {
    const state: ControllerState = { prior: {}, calls: [] };
    const manager = new ModeLeaseManager(controller(state));
    await manager.acquire("mouse", { surfaceId: "app", surfaceKind: "fullscreen" });

    await expect(manager.suspend()).resolves.toMatchObject({ errors: [] });
    expect(manager.snapshot.suspended).toBe(true);
    await expect(manager.resume()).resolves.toMatchObject({ errors: [] });
    expect(manager.snapshot.suspended).toBe(false);
    expect(state.calls).toEqual(["mouse:enabled", "mouse:disabled", "mouse:enabled"]);
  });

  it("retries a mode that failed to suspend instead of treating it as restored", async () => {
    const state: ControllerState = { prior: {}, calls: [] };
    let setMode: ModeController["set"] = (mode, enabled) => {
      state.calls.push(modeCall(mode, enabled));
    };
    const manager = new ModeLeaseManager({
      read: () => "disabled",
      set: (mode, enabled) => setMode(mode, enabled),
    });
    await manager.acquire("mouse", { surfaceId: "app", surfaceKind: "fullscreen" });

    setMode = () => {
      throw new Error("disable failed");
    };
    const failedSuspend = await manager.suspend();
    expect(failedSuspend.errors).toHaveLength(1);
    expect(failedSuspend.errors[0]).toMatchObject({ code: "SYTUI_MODE_CONTROLLER_FAILURE" });
    expect(manager.snapshot).toMatchObject({ suspended: false, leases: [{ state: "acquired" }] });

    setMode = (mode, enabled) => {
      state.calls.push(modeCall(mode, enabled));
    };
    await expect(manager.suspend()).resolves.toMatchObject({ errors: [] });
    expect(manager.snapshot).toMatchObject({ suspended: true, leases: [{ state: "released" }] });
    expect(state.calls).toEqual(["mouse:enabled", "mouse:disabled"]);
  });

  it("retains a failed resume as suspended and retries it", async () => {
    const state: ControllerState = { prior: {}, calls: [] };
    let setMode: ModeController["set"] = (mode, enabled) => {
      state.calls.push(modeCall(mode, enabled));
    };
    const manager = new ModeLeaseManager({
      read: () => "disabled",
      set: (mode, enabled) => setMode(mode, enabled),
    });
    await manager.acquire("mouse", { surfaceId: "app", surfaceKind: "fullscreen" });
    await manager.suspend();

    setMode = () => {
      throw new Error("enable failed");
    };
    const failedResume = await manager.resume();
    expect(failedResume.errors).toHaveLength(1);
    expect(failedResume.errors[0]).toMatchObject({ code: "SYTUI_MODE_CONTROLLER_FAILURE" });
    expect(manager.snapshot).toMatchObject({ suspended: true, leases: [{ state: "released" }] });

    setMode = (mode, enabled) => {
      state.calls.push(modeCall(mode, enabled));
    };
    await expect(manager.resume()).resolves.toMatchObject({ errors: [] });
    expect(manager.snapshot).toMatchObject({ suspended: false, leases: [{ state: "acquired" }] });
    expect(state.calls).toEqual(["mouse:enabled", "mouse:disabled", "mouse:enabled"]);
  });

  it("makes duplicate token release safe", async () => {
    const state: ControllerState = { prior: {}, calls: [] };
    const manager = new ModeLeaseManager(controller(state));
    const token = await manager.acquire("bracketed-paste", {
      surfaceId: "app",
      surfaceKind: "fullscreen",
    });

    const first = await token.release();
    const second = await token.release();
    expect(second).toBe(first);
    expect(state.calls).toEqual(["bracketed-paste:enabled", "bracketed-paste:disabled"]);
  });

  it("does not release a later mode generation through a stale token", async () => {
    const state: ControllerState = { prior: {}, calls: [] };
    const manager = new ModeLeaseManager(controller(state));
    const stale = await manager.acquire("raw", { surfaceId: "app", surfaceKind: "fullscreen" });

    await expect(manager.restoreAll()).resolves.toMatchObject({ errors: [] });
    const currentFirst = await manager.acquire("raw", {
      surfaceId: "app",
      surfaceKind: "fullscreen",
    });
    const currentSecond = await manager.acquire("raw", {
      surfaceId: "app",
      surfaceKind: "fullscreen",
    });

    const staleResult = await stale.release();
    await expect(stale.release()).resolves.toBe(staleResult);
    expect(staleResult).toMatchObject({
      mode: "raw",
      surfaceId: "app",
      restored: true,
      record: { count: 0 },
      error: null,
    });
    expect(manager.snapshot.leases).toMatchObject([
      { mode: "raw", surfaceId: "app", count: 2, state: "acquired" },
    ]);
    expect(state.calls).toEqual(["raw:enabled", "raw:disabled", "raw:enabled"]);

    await expect(currentFirst.release()).resolves.toMatchObject({
      restored: false,
      record: { count: 1 },
    });
    await expect(currentSecond.release()).resolves.toMatchObject({
      restored: true,
      record: { count: 0 },
    });
    expect(state.calls).toEqual(["raw:enabled", "raw:disabled", "raw:enabled", "raw:disabled"]);
  });
});
