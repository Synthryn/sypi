import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import type { Component, TUI } from "@synthryn/sypi-tui";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import { cleanupActiveHarnesses, createHarness } from "../../../../test/harness.ts";
import {
  isLazygitInstalled,
  openLazygit,
  registerLazygit,
  runLazygit,
  type LazyGitResult,
} from "./src/index.ts";

class FakeChild extends EventEmitter {
  killed = false;

  kill(): boolean {
    this.killed = true;
    return true;
  }
}

afterEach(cleanupActiveHarnesses);

describe("sypi-lazygit", () => {
  it("registers /git and reports a missing optional binary", async () => {
    const harness = createHarness();
    await harness.load((api) =>
      registerLazygit(api, {
        isInstalled: async () => false,
      }),
    );

    await harness.runCommand("git");

    expect(harness.notifications).toEqual([
      {
        message:
          "git: lazygit is not installed or not on PATH — install lazygit, then run /git again",
        level: "warning",
      },
    ]);
  });

  it("opens the current project through the command loop when lazygit is present", async () => {
    const harness = createHarness();
    let openedCwd: string | undefined;
    await harness.load((api) =>
      registerLazygit(api, {
        isInstalled: async () => true,
        open: async (ctx) => {
          openedCwd = ctx.cwd;
          return { kind: "exit", code: 0, signal: null };
        },
      }),
    );

    await harness.runCommand("git");

    expect(openedCwd).toBe(harness.cwd);
    expect(harness.notifications).toEqual([]);
  });

  it("keeps non-interactive runs fail-open", async () => {
    const harness = createHarness();
    harness.mode = "print";
    await harness.load((api) =>
      registerLazygit(api, {
        isInstalled: async () => {
          throw new Error("must not probe outside tui mode");
        },
      }),
    );

    await harness.runCommand("git");

    expect(harness.notifications).toEqual([
      { message: "git: /git requires an interactive terminal", level: "warning" },
    ]);
  });

  it("checks lazygit through the host execution seam", async () => {
    const api = {
      exec: async (): Promise<{ readonly code: number }> => ({ code: 0 }),
    } as unknown as ExtensionAPI;
    await expect(isLazygitInstalled(api, "/repo")).resolves.toBe(true);

    const unavailable = {
      exec: async (): Promise<{ readonly code: number }> => ({ code: 1 }),
    } as unknown as ExtensionAPI;
    await expect(isLazygitInstalled(unavailable, "/repo")).resolves.toBe(false);
  });

  it("launches with inherited stdio and shell-free arguments", async () => {
    const child = new FakeChild();
    let received:
      | {
          readonly command: string;
          readonly args: readonly string[];
          readonly cwd: unknown;
          readonly shell: unknown;
          readonly stdio: unknown;
        }
      | undefined;
    let observedChild: ChildProcess | undefined;
    const resultPromise = runLazygit("/repo", {
      onChild: (value) => {
        observedChild = value;
      },
      spawn: (command, args, options) => {
        received = {
          command,
          args,
          cwd: options.cwd,
          shell: options.shell,
          stdio: options.stdio,
        };
        return child as unknown as ChildProcess;
      },
    });
    child.emit("close", 0, null);

    const result = await resultPromise;
    expect(result).toEqual({ kind: "exit", code: 0, signal: null });
    expect(observedChild).toBe(child);
    expect(received).toEqual({
      command: "lazygit",
      args: [],
      cwd: "/repo",
      shell: false,
      stdio: "inherit",
    });
  });

  it("can complete a real child-process handoff without lazygit installed", async () => {
    await expect(
      runLazygit(process.cwd(), {
        command: process.execPath,
        args: ["-e", "process.exit(0)"],
      }),
    ).resolves.toEqual({ kind: "exit", code: 0, signal: null });
  });

  it("pauses and resumes the host TUI around lazygit", async () => {
    const child = new FakeChild();
    const calls: string[] = [];
    const tui = {
      stop: (): void => {
        calls.push("stop");
      },
      start: (): void => {
        calls.push("start");
      },
      requestRender: (): void => {
        calls.push("render");
      },
    } as unknown as TUI;
    const custom = async (
      factory: unknown,
      options: unknown,
    ): Promise<LazyGitResult | undefined> => {
      expect(options).toEqual({ overlay: false });
      const create = factory as (
        hostTui: TUI,
        theme: unknown,
        keybindings: unknown,
        done: (value: LazyGitResult | undefined) => void,
      ) => Component;
      return new Promise((resolve) => {
        const surface = create(tui, {}, {}, resolve);
        child.emit("close", 0, null);
        queueMicrotask(() => surface.dispose?.());
      });
    };
    const ctx = {
      cwd: "/repo",
      ui: { custom },
    } as unknown as ExtensionCommandContext;

    const result = await openLazygit(ctx, {
      onChild: (value) => {
        expect(value).toBe(child);
      },
      spawn: () => child as unknown as ChildProcess,
    });

    expect(result).toEqual({ kind: "exit", code: 0, signal: null });
    expect(calls).toEqual(["stop", "start", "render"]);
  });
});
