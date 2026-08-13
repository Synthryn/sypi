import { EventEmitter } from "node:events";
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
  type LazyGitPty,
  type LazyGitPtyOptions,
  type LazyGitResult,
} from "./src/index.ts";

class FakePty extends EventEmitter implements LazyGitPty {
  killed = false;
  readonly writes: string[] = [];
  readonly resizes: Array<readonly [number, number]> = [];

  onData(listener: (data: string) => void): void {
    this.on("data", listener);
  }

  onExit(listener: (event: { readonly exitCode: number; readonly signal?: number }) => void): void {
    this.on("exit", listener);
  }

  write(data: string): void {
    this.writes.push(data);
  }

  resize(columns: number, rows: number): void {
    this.resizes.push([columns, rows]);
  }

  kill(): void {
    this.killed = true;
  }

  emitData(data: string): void {
    this.emit("data", data);
  }

  emitExit(exitCode: number, signal?: number): void {
    this.emit("exit", { exitCode, ...(signal === undefined ? {} : { signal }) });
  }
}

afterEach(cleanupActiveHarnesses);

describe("sypi-lazygit", () => {
  it("registers /lazygit and reports a missing optional binary", async () => {
    const harness = createHarness();
    await harness.load((api) =>
      registerLazygit(api, {
        isInstalled: async () => false,
      }),
    );

    expect(harness.commands.get("lazygit")?.hidden).toBeUndefined();
    expect(harness.commands.get("git")?.hidden).toBe(true);

    await harness.runCommand("lazygit");

    expect(harness.notifications).toEqual([
      {
        message:
          "lazygit: lazygit is not installed or not on PATH — install lazygit, then run /lazygit again",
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

    await harness.runCommand("lazygit");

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

    await harness.runCommand("lazygit");

    expect(harness.notifications).toEqual([
      { message: "lazygit: /lazygit requires an interactive terminal", level: "warning" },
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

  it("launches through a PTY with shell-free arguments", async () => {
    const pty = new FakePty();
    let received:
      | {
          readonly command: string;
          readonly args: readonly string[];
          readonly cwd: string;
          readonly name: string;
          readonly cols: number;
          readonly rows: number;
          readonly term: string | undefined;
        }
      | undefined;
    let observedPty: LazyGitPty | undefined;
    const resultPromise = runLazygit("/repo", {
      onPty: (value) => {
        observedPty = value;
      },
      ptySpawn: (command, args, options: LazyGitPtyOptions) => {
        received = {
          command,
          args,
          cwd: options.cwd,
          name: options.name,
          cols: options.cols,
          rows: options.rows,
          term: options.env.TERM,
        };
        return pty;
      },
    });
    pty.emitExit(0);

    const result = await resultPromise;
    expect(result).toEqual({ kind: "exit", code: 0, signal: null });
    expect(observedPty).toBe(pty);
    expect(received).toEqual({
      command: "lazygit",
      args: [],
      cwd: "/repo",
      name: "xterm-256color",
      cols: 80,
      rows: 24,
      term: "xterm-256color",
    });
  });

  it("shows lazygit in a centered modal without pausing the host TUI", async () => {
    const pty = new FakePty();
    let signalRender: (() => void) | undefined;
    const rendered = new Promise<void>((resolve) => {
      signalRender = resolve;
    });
    const tui = {
      terminal: {
        columns: 100,
        rows: 30,
      },
      requestRender: (): void => signalRender?.(),
    } as unknown as TUI;
    const custom = async (
      factory: unknown,
      options: unknown,
    ): Promise<LazyGitResult | undefined> => {
      if (typeof options !== "object" || options === null) {
        throw new Error("expected lazygit modal options");
      }
      const overlayOptions = Reflect.get(options, "overlayOptions");
      if (typeof overlayOptions !== "function") {
        throw new Error("expected lazygit overlay options function");
      }
      expect(overlayOptions()).toMatchObject({
        anchor: "center",
        width: 90,
        maxHeight: 30,
        dimBackground: true,
        pointerPolicy: "full",
      });
      expect(overlayOptions()).not.toHaveProperty("fullscreen");
      const create = factory as (
        hostTui: TUI,
        theme: unknown,
        keybindings: unknown,
        done: (value: LazyGitResult | undefined) => void,
      ) => Component | Promise<Component>;
      let resolveDone: ((value: LazyGitResult | undefined) => void) | undefined;
      const done = new Promise<LazyGitResult | undefined>((resolve) => {
        resolveDone = resolve;
      });
      const surface = await create(tui, {}, {}, (value) => {
        resolveDone?.(value);
      });
      surface.renderViewport?.(90, 30);
      await Promise.resolve();
      surface.inputLayer?.handleInput({ type: "key", data: "j" });
      pty.emitData("lazygit\n");
      await rendered;
      const modalLines = surface.renderViewport?.(90, 30);
      if (modalLines === undefined) throw new Error("expected lazygit viewport renderer");
      expect(modalLines.join("\n")).toContain("lazygit");
      pty.emitExit(0);
      const result = await done;
      surface.dispose?.();
      return result;
    };
    const ctx = {
      cwd: "/repo",
      ui: { custom },
    } as unknown as ExtensionCommandContext;

    const result = await openLazygit(ctx, {
      onPty: (value) => expect(value).toBe(pty),
      ptySpawn: () => pty,
    });

    expect(result).toEqual({ kind: "exit", code: 0, signal: null });
    expect(pty.writes).toEqual(["j"]);
    expect(pty.resizes).toEqual([]);
    expect(pty.killed).toBe(false);
  });
});
