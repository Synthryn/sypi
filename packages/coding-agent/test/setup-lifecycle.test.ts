import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SETUP_INTERACTION_CONTRACT,
  SETUP_SURFACE_TEST_MATRIX,
  SetupLifecycle,
  setupActionForInput,
} from "../src/core/setup-lifecycle.ts";

const roots: string[] = [];

function lifecycle(): SetupLifecycle {
  const root = mkdtempSync(join(tmpdir(), "sypi-setup-lifecycle-"));
  roots.push(root);
  return new SetupLifecycle(root);
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("setup lifecycle", () => {
  it("persists each completed step independently and resumes from the next step", () => {
    const setup = lifecycle();

    expect(setup.resume()).toMatchObject({ completed: [], next: "connection", dismissed: false });
    expect(setup.complete("connection")).toMatchObject({
      completed: ["connection"],
      next: "authentication",
    });
    expect(JSON.parse(readFileSync(setup.path, "utf8"))).toEqual({
      version: 1,
      draft: { version: 1, completed: ["connection"] },
    });
    expect(setup.resume()).toMatchObject({ completed: ["connection"], next: "authentication" });
    expect(setup.fileMode()).toBe(0o600);
  });

  it("does not block non-TTY or resumed startup and performs no startup write", () => {
    const setup = lifecycle();

    expect(setup.startup({ isTty: false, resumed: false })).toBeUndefined();
    expect(setup.startup({ isTty: true, resumed: true })).toBeUndefined();
    expect(existsSync(setup.path)).toBe(false);
    expect(setup.startup({ isTty: true, resumed: false })).toMatchObject({ next: "connection" });
    expect(existsSync(setup.path)).toBe(false);
  });

  it("skips without changing draft/default values and explicit resume reopens it", () => {
    const setup = lifecycle();
    setup.complete("connection");

    expect(setup.skip()).toMatchObject({ completed: ["connection"], dismissed: true });
    expect(setup.startup({ isTty: true, resumed: false })).toBeUndefined();
    expect(setup.resume()).toMatchObject({ completed: ["connection"], dismissed: false });
  });

  it("requires restart confirmation and clears only a valid owned draft", () => {
    const setup = lifecycle();
    setup.complete("connection");

    expect(setup.restart(false)).toBeUndefined();
    expect(setup.read()).toMatchObject({
      kind: "ready",
      state: { draft: { completed: ["connection"] } },
    });
    expect(setup.restart(true)).toMatchObject({
      completed: [],
      next: "connection",
      dismissed: false,
    });
    expect(setup.read()).toEqual({ kind: "ready", state: { version: 1 } });
  });

  it("migrates a valid legacy draft only on an explicit write and leaves malformed state recoverable", () => {
    const setup = lifecycle();
    writeFileSync(
      setup.path,
      JSON.stringify({ version: 0, completed: ["connection"], dismissed: true }),
    );

    expect(setup.read()).toMatchObject({ kind: "ready", state: { dismissedVersion: 1 } });
    expect(setup.resume()).toMatchObject({ completed: ["connection"], dismissed: false });
    expect(JSON.parse(readFileSync(setup.path, "utf8"))).toEqual({
      version: 1,
      draft: { version: 1, completed: ["connection"] },
    });

    writeFileSync(setup.path, "not json");
    expect(setup.read().kind).toBe("invalid");
    expect(() => setup.restart(true)).toThrow("invalid state file");
    expect(readFileSync(setup.path, "utf8")).toBe("not json");
  });

  it("holds keyboard and pointer parity across the required presentation matrix", () => {
    expect(SETUP_INTERACTION_CONTRACT).toEqual([
      { action: "confirm", keyboard: "enter", pointer: "confirm" },
      { action: "cancel", keyboard: "escape", pointer: "cancel" },
      { action: "help", keyboard: "?", pointer: "help" },
    ]);
    expect(setupActionForInput({ kind: "keyboard", key: "enter" })).toBe("confirm");
    expect(setupActionForInput({ kind: "pointer", target: "confirm" })).toBe("confirm");
    expect(setupActionForInput({ kind: "keyboard", key: "escape" })).toBe("cancel");
    expect(setupActionForInput({ kind: "pointer", target: "cancel" })).toBe("cancel");
    expect(setupActionForInput({ kind: "keyboard", key: "?" })).toBe("help");
    expect(setupActionForInput({ kind: "pointer", target: "help" })).toBe("help");
    expect(SETUP_SURFACE_TEST_MATRIX).toEqual({
      widths: [20, 80, 160],
      motion: ["full", "reduced", "none"],
      colorDepth: ["none", "ansi16", "ansi256", "truecolor"],
    });
  });
});
