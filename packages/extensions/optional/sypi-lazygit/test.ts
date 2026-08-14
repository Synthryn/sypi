import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it } from "vitest";
import { visibleWidth, type Component, type TUI } from "@synthryn/sypi-tui";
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
  readonly killSignals: Array<string | undefined> = [];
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

  kill(signal?: string): void {
    this.killed = true;
    this.killSignals.push(signal);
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

  it("frames and fits short, normal, and large PTY viewports", async () => {
    const cases = [
      {
        terminal: { columns: 80, rows: 20 },
        modal: { columns: 80, rows: 20 },
        inner: { columns: 74, rows: 16 },
        overlay: {
          fullscreen: true,
          dimBackground: true,
          pointerPolicy: "full",
        },
        legend: "click/scroll · 1–5 side panels · 0 diff · esc back · q quit · ? help",
      },
      {
        terminal: { columns: 80, rows: 24 },
        modal: { columns: 72, rows: 21 },
        inner: { columns: 66, rows: 17 },
        overlay: {
          anchor: "center",
          width: 72,
          maxHeight: "90%",
          dimBackground: true,
          pointerPolicy: "full",
        },
        legend: "click/scroll · 1–5 side · 0 diff · esc back · q quit",
      },
      {
        terminal: { columns: 120, rows: 40 },
        modal: { columns: 108, rows: 36 },
        inner: { columns: 102, rows: 32 },
        overlay: {
          anchor: "center",
          width: 108,
          maxHeight: "90%",
          dimBackground: true,
          pointerPolicy: "full",
        },
        legend: "click/scroll · 1–5 side panels · 0 diff · esc back · q quit · ? help",
      },
      {
        terminal: { columns: 200, rows: 60 },
        modal: { columns: 120, rows: 54 },
        inner: { columns: 114, rows: 50 },
        overlay: {
          anchor: "center",
          width: 120,
          maxHeight: "90%",
          dimBackground: true,
          pointerPolicy: "full",
        },
        legend: "click/scroll · 1–5 side panels · 0 diff · esc back · q quit · ? help",
      },
    ] as const;

    for (const testCase of cases) {
      const pty = new FakePty();
      let spawnedWith: LazyGitPtyOptions | undefined;
      let signalRender: (() => void) | undefined;
      const rendered = new Promise<void>((resolve) => {
        signalRender = resolve;
      });
      const tui = {
        terminal: testCase.terminal,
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
        const surface = await create(
          tui,
          {
            fg: (_color: string, text: string): string => text,
            bg: (_color: string, text: string): string => text,
            bold: (text: string): string => text,
          },
          {},
          (value) => resolveDone?.(value),
        );
        expect(overlayOptions()).toEqual(testCase.overlay);

        surface.render(testCase.modal.columns);
        await Promise.resolve();
        expect(spawnedWith?.cols).toBe(testCase.inner.columns);
        expect(spawnedWith?.rows).toBe(testCase.inner.rows);

        const overlayColumn = Math.floor((testCase.terminal.columns - testCase.modal.columns) / 2);
        const overlayRow = Math.floor((testCase.terminal.rows - testCase.modal.rows) / 2);
        const innerColumn = overlayColumn + 4;
        const innerRow = overlayRow + 2;
        surface.inputLayer?.handleInput({ type: "key", data: "j" });
        surface.inputLayer?.handleInput({
          type: "pointer",
          action: "press",
          button: 0,
          rawButton: 0,
          column: innerColumn + 2,
          row: innerRow + 3,
          data: "",
        });
        surface.inputLayer?.handleInput({
          type: "pointer",
          action: "press",
          button: 0,
          rawButton: 0,
          column: innerColumn - 1,
          row: innerRow,
          data: "",
        });
        surface.inputLayer?.handleInput({
          type: "pointer",
          action: "wheel",
          delta: -1,
          rawButton: 64,
          column: innerColumn + 2,
          row: innerRow + 3,
          data: "",
        });
        expect(pty.writes).toEqual(["j", "\u001b[<0;3;4M", "\u001b[<64;3;4M"]);

        pty.emitData(
          `\u001b[1;1H${"L".repeat(testCase.inner.columns)}` +
            `\u001b[${testCase.inner.rows};1H${"Z".repeat(testCase.inner.columns)}`,
        );
        await rendered;
        const modalLines = surface.renderViewport?.(testCase.modal.columns, testCase.modal.rows);
        if (modalLines === undefined) throw new Error("expected lazygit viewport renderer");
        expect(modalLines).toHaveLength(testCase.modal.rows);
        expect(modalLines.every((line) => visibleWidth(line) === testCase.modal.columns)).toBe(
          true,
        );
        expect(modalLines[0]).toContain("lazygit");
        expect(modalLines[0]?.startsWith("╭─ ")).toBe(true);
        expect(modalLines.at(-1)).toContain(testCase.legend);
        expect(modalLines.at(-1)?.startsWith("╰─ ")).toBe(true);
        expect(modalLines.at(-1)?.endsWith("╯")).toBe(true);
        expect(modalLines[2]).toContain("L".repeat(testCase.inner.columns));
        expect(modalLines.at(-3)).toContain("Z".repeat(testCase.inner.columns));
        expect(modalLines.slice(2, -2).join("\n")).not.toContain("…");

        pty.emitExit(0);
        const result = await done;
        surface.dispose?.();
        return result;
      };
      const ctx = {
        cwd: "/repo",
        ui: { custom },
      } as unknown as ExtensionCommandContext;

      await expect(
        openLazygit(ctx, {
          onPty: (value) => expect(value).toBe(pty),
          ptySpawn: (_command, args, spawnOptions) => {
            expect(args).toEqual(["--screen-mode", "normal"]);
            spawnedWith = spawnOptions;
            return pty;
          },
        }),
      ).resolves.toEqual({ kind: "exit", code: 0, signal: null });
      expect(pty.resizes).toEqual([]);
      expect(pty.killed).toBe(false);
    }
  });

  it("shows a resize prompt instead of launching lazygit below its minimum height", async () => {
    const pty = new FakePty();
    const terminalSize = { columns: 80, rows: 12 };
    let spawnedWith: LazyGitPtyOptions | undefined;
    const tui = {
      terminal: terminalSize,
      requestRender: (): void => undefined,
    } as unknown as TUI;
    const custom = async (
      factory: unknown,
      options: unknown,
    ): Promise<LazyGitResult | undefined> => {
      if (typeof options !== "object" || options === null) {
        throw new Error("expected lazygit modal options");
      }
      const create = factory as (
        hostTui: TUI,
        theme: unknown,
        keybindings: unknown,
        done: (value: LazyGitResult | undefined) => void,
      ) => Component | Promise<Component>;
      let surface: Component | undefined;
      let resolveDone: ((value: LazyGitResult | undefined) => void) | undefined;
      const done = new Promise<LazyGitResult | undefined>((resolve) => {
        resolveDone = resolve;
      });
      surface = await create(
        tui,
        {
          fg: (_color: string, text: string): string => text,
          bg: (_color: string, text: string): string => text,
          bold: (text: string): string => text,
        },
        {},
        (value) => resolveDone?.(value),
      );
      const overlayOptions = Reflect.get(options, "overlayOptions");
      if (typeof overlayOptions !== "function") {
        throw new Error("expected lazygit overlay options function");
      }
      expect(overlayOptions()).toEqual({
        fullscreen: true,
        dimBackground: true,
        pointerPolicy: "full",
      });
      const lines = surface.renderViewport?.(80, 12);
      if (lines === undefined) throw new Error("expected lazygit viewport renderer");
      expect(lines).toHaveLength(12);
      expect(lines.every((line) => visibleWidth(line) === 80)).toBe(true);
      expect(lines[0]).toContain("lazygit · repo");
      expect(lines.join("\n")).toContain("terminal too short");
      expect(lines.join("\n")).toContain("resize to 16+ rows");
      expect(lines.at(-1)).toContain("esc close");
      expect(surface.cancelClaim?.isActive()).toBe(true);
      expect(pty.killed).toBe(false);

      terminalSize.columns = 20;
      const narrowLines = surface.renderViewport?.(20, 12);
      if (narrowLines === undefined) throw new Error("expected narrow resize prompt renderer");
      expect(narrowLines.every((line) => visibleWidth(line) === 20)).toBe(true);
      expect(narrowLines.join("\n")).toContain("need 16+ rows");
      expect(narrowLines.at(-1)).toContain("esc close");

      terminalSize.columns = 80;
      terminalSize.rows = 20;
      expect(overlayOptions()).toEqual({
        fullscreen: true,
        dimBackground: true,
        pointerPolicy: "full",
      });
      const activeLines = surface.renderViewport?.(80, 20);
      if (activeLines === undefined) throw new Error("expected resized lazygit renderer");
      await Promise.resolve();
      expect(spawnedWith?.cols).toBe(74);
      expect(spawnedWith?.rows).toBe(16);
      expect(activeLines).toHaveLength(20);
      expect(activeLines[0]).toContain("lazygit · repo");
      expect(activeLines.at(-1)).toContain("esc back");
      expect(surface.cancelClaim?.isActive()).toBe(false);
      surface.inputLayer?.handleInput({ type: "key", data: "j" });
      expect(pty.writes).toEqual(["j"]);

      terminalSize.rows = 24;
      expect(overlayOptions()).toEqual({
        anchor: "center",
        width: 72,
        maxHeight: "90%",
        dimBackground: true,
        pointerPolicy: "full",
      });
      surface.renderViewport?.(72, 21);
      expect(pty.resizes).toEqual([[66, 17]]);
      surface.inputLayer?.handleInput({
        type: "pointer",
        action: "press",
        button: 0,
        rawButton: 0,
        column: 10,
        row: 6,
        data: "",
      });
      expect(pty.writes).toEqual(["j", "\u001b[<0;3;4M"]);

      terminalSize.rows = 12;
      const blockedAgain = surface.renderViewport?.(80, 12);
      if (blockedAgain === undefined) throw new Error("expected resized prompt renderer");
      expect(blockedAgain.join("\n")).toContain("terminal too short");
      expect(surface.cancelClaim?.isActive()).toBe(true);
      surface.inputLayer?.handleInput({ type: "key", data: "k" });
      expect(pty.writes).toEqual(["j", "\u001b[<0;3;4M"]);
      surface.cancelClaim?.settle({ kind: "keyboard", data: "\u001b" });
      const result = await done;
      expect(result).toBeUndefined();
      expect(surface.cancelClaim?.isActive()).toBe(false);
      surface.dispose?.();
      return result;
    };
    const ctx = {
      cwd: "/repo",
      ui: { custom },
    } as unknown as ExtensionCommandContext;

    await expect(
      openLazygit(ctx, {
        ptySpawn: (_command, _args, spawnOptions) => {
          spawnedWith = spawnOptions;
          return pty;
        },
      }),
    ).resolves.toBeUndefined();
    expect(pty.killSignals).toEqual([process.platform === "win32" ? undefined : "SIGTERM"]);
  });

  it("forwards Escape to lazygit and closes when the child exits", async () => {
    const pty = new FakePty();
    const tui = {
      terminal: { columns: 100, rows: 30 },
      requestRender: (): void => undefined,
    } as unknown as TUI;
    const custom = async (
      factory: unknown,
      _options: unknown,
    ): Promise<LazyGitResult | undefined> => {
      const create = factory as (
        hostTui: TUI,
        theme: unknown,
        keybindings: unknown,
        done: (value: LazyGitResult | undefined) => void,
      ) => Component | Promise<Component>;
      let surface: Component | undefined;
      let resolveDone: ((value: LazyGitResult | undefined) => void) | undefined;
      const done = new Promise<LazyGitResult | undefined>((resolve) => {
        resolveDone = resolve;
      });
      surface = await create(
        tui,
        {
          fg: (_color: string, text: string): string => text,
          bg: (_color: string, text: string): string => text,
          bold: (text: string): string => text,
        },
        {},
        (value) => {
          surface?.dispose?.();
          resolveDone?.(value);
        },
      );
      surface.renderViewport?.(90, 27);
      await Promise.resolve();
      surface.inputLayer?.handleInput({ type: "key", data: "j" });
      expect(surface.cancelClaim?.rung).toBe("focused-layer");
      expect(surface.cancelClaim?.isActive()).toBe(false);
      surface.inputLayer?.handleInput({ type: "key", data: "\u001b" });
      expect(pty.writes).toEqual(["j", "\u001b"]);
      pty.emitExit(0);
      const result = await done;
      surface.dispose?.();
      return result;
    };
    const ctx = {
      cwd: "/repo",
      ui: { custom },
    } as unknown as ExtensionCommandContext;

    await expect(openLazygit(ctx, { ptySpawn: () => pty })).resolves.toEqual({
      kind: "exit",
      code: 0,
      signal: null,
    });
    expect(pty.writes).toEqual(["j", "\u001b"]);
    expect(pty.killSignals).toEqual([]);
  });
});
