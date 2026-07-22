/**
 * test/e2e/board-harness — mount a Convention-A board against a real `TUI`.
 *
 * A jardopi board is a factory with the exact shape `ctx.ui.custom` invokes:
 * `(tui, theme, keybindings, done) => Component`. `mountBoard` wires that factory
 * to a real pi-tui `TUI` driving a {@link VirtualTerminal}, focuses the returned
 * component, and starts the render loop — so pressing a key drives real
 * `handleInput` → real render → the emulator grid, exactly as it would live.
 *
 * `mountViaCustom` goes one level up: it hands a fake `ctx` (only `ui.custom` is
 * live) to a caller that mounts *through* `ctx.ui.custom`, so shipping code like
 * core's `pickValue` is exercised end to end rather than reconstructed.
 *
 * Only public pi-tui exports are used to build the rig (`TUI`, `getKeybindings`);
 * the `theme` slot is a structural placeholder because every board under test
 * takes its styling through its own params, never the factory's `theme` arg.
 */
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, KeybindingsManager } from "@earendil-works/pi-tui";
import { getKeybindings, TUI } from "@earendil-works/pi-tui";
import { VirtualTerminal } from "./virtual-terminal.ts";

/** Named keystrokes → the raw bytes a real terminal emits for them. */
export const KEYS = {
  up: "\x1b[A",
  down: "\x1b[B",
  left: "\x1b[D",
  right: "\x1b[C",
  enter: "\r",
  escape: "\x1b",
  tab: "\t",
  space: " ",
} as const;

export type KeyName = keyof typeof KEYS;

/** The Convention-A board factory — the exact shape `ctx.ui.custom` invokes. */
export type BoardFactory<T> = (
  tui: TUI,
  theme: Theme,
  keybindings: KeybindingsManager,
  done: (result: T) => void,
) => Component | Promise<Component>;

export interface MountOptions {
  readonly cols?: number;
  readonly rows?: number;
}

/** A live board: drive keys/resizes, read the grid, await the factory's `done`. */
export interface MountedBoard<T> {
  readonly tui: TUI;
  readonly vt: VirtualTerminal;
  /** Resolves with the value the factory passed to `done()`. */
  readonly done: Promise<T>;
  /** Send a named key, then settle one render frame. */
  press(key: KeyName): Promise<void>;
  /** Send raw bytes (keystrokes/mouse), then settle one render frame. */
  send(bytes: string): Promise<void>;
  /** Resize the terminal, then settle one render frame. */
  resize(cols: number, rows: number): Promise<void>;
  /** The visible viewport as right-trimmed lines. */
  viewport(): string[];
  /** The viewport joined by newlines (convenience for substring asserts). */
  screen(): string;
  /** Dispose the component (if it exposes `dispose`) and stop the TUI. */
  dispose(): void;
}

// Most boards read styling through their own params (a `SelectListTheme`, a
// `BoardStyle`, …), but a centered/framed board paints through the factory's
// `theme` arg via `boundTheme(theme).fg` — so the stub supplies identity
// fg/bg/bold (return the text unchanged) rather than an empty object that would
// throw when a frame paints.
const TEST_THEME = {
  fg: (_color: unknown, text: string): string => text,
  bg: (_role: unknown, text: string): string => text,
  bold: (text: string): string => text,
} as unknown as Theme;

/** Placeholder resolver, replaced synchronously by each Promise executor below. */
const NOOP = (): void => {};

/** Let pending renders run, then drain the emulator's write buffer. */
async function settleFrame(board: { tui: TUI; vt: VirtualTerminal }): Promise<void> {
  board.tui.requestRender(true);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await board.vt.flush();
}

/** Mount a board factory against a real TUI + virtual terminal and start it. */
export async function mountBoard<T>(
  factory: BoardFactory<T>,
  options: MountOptions = {},
): Promise<MountedBoard<T>> {
  const cols = options.cols ?? 80;
  const rows = options.rows ?? 24;
  const vt = new VirtualTerminal(cols, rows);
  const tui = new TUI(vt);

  let resolveDone: (value: T) => void = NOOP;
  const done = new Promise<T>((resolve) => {
    resolveDone = resolve;
  });

  const component = await factory(tui, TEST_THEME, getKeybindings(), (value) => resolveDone(value));
  tui.addChild(component);
  tui.setFocus(component);
  tui.start();
  await settleFrame({ tui, vt });

  return {
    tui,
    vt,
    done,
    async press(key: KeyName): Promise<void> {
      vt.sendInput(KEYS[key]);
      await settleFrame({ tui, vt });
    },
    async send(bytes: string): Promise<void> {
      vt.sendInput(bytes);
      await settleFrame({ tui, vt });
    },
    async resize(nextCols: number, nextRows: number): Promise<void> {
      vt.resize(nextCols, nextRows);
      await settleFrame({ tui, vt });
    },
    viewport(): string[] {
      return vt.viewport();
    },
    screen(): string {
      return vt.viewport().join("\n");
    },
    dispose(): void {
      const disposable = component as Component & { dispose?: () => void };
      disposable.dispose?.();
      tui.stop();
    },
  };
}

/**
 * Drive shipping code that mounts through `ctx.ui.custom`. `run` receives a fake
 * `ctx` whose only live method is `ui.custom` (which routes to {@link mountBoard});
 * the returned `board` drives the mounted UI and `result` is the promise `run`
 * (e.g. `pickValue`) resolves with once the factory calls `done`.
 */
export async function mountViaCustom<T>(
  run: (ctx: Pick<ExtensionContext, "ui">) => Promise<T>,
  options: MountOptions = {},
): Promise<{ board: MountedBoard<T>; result: Promise<T> }> {
  let resolveBoard: (board: MountedBoard<T>) => void = NOOP;
  const boardReady = new Promise<MountedBoard<T>>((resolve) => {
    resolveBoard = resolve;
  });

  const custom = (factory: BoardFactory<T>): Promise<T> =>
    mountBoard<T>(factory, options).then((board) => {
      resolveBoard(board);
      return board.done;
    });

  // Only `ui.custom` is exercised by the boards under test; the rest of the
  // `ui` surface is intentionally absent, so the shape is bridged by assertion.
  const ctx = { ui: { custom } } as unknown as Pick<ExtensionContext, "ui">;
  const result = run(ctx);
  const board = await boardReady;
  return { board, result };
}
