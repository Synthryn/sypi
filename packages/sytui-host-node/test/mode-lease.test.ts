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
});
