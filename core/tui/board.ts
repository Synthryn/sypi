/**
 * jardopi-core/tui/board — the first-class Convention-A board (components tier,
 * T-337).
 *
 * A jardopi board mounts a bare `SelectList` (or a custom board component) via
 * `ctx.ui.custom(factory, { overlay: false })`, which Pi renders in place of the
 * editor — directly above the statusline. Unlike Pi's own native selectors that
 * leaves no gap, so a board's last row butts the statusline and is hard to read.
 * The board type owns that chrome: `boardWithSeparator` appends one trailing
 * blank separator row (restoring the break native `/model` has) and an optional
 * key-legend row, and `mountBoard` drives the whole anchored-mount handshake.
 *
 * The board is also the source of the **open/close events**. Every board mounts
 * through `boardWithSeparator`, so wrapping fires `open` and the host's dispose
 * of the wrapper fires `close`, through a typed listener registry — the L1-legal
 * seam a consumer (jardopi-statusline's footer separator) uses to know a board
 * is on screen without importing any board-owning extension. `openBoardCount`
 * is the compatibility read over that registry.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getSelectListTheme } from "@earendil-works/pi-coding-agent";
import type {
  Component,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
} from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import type { LineBuilder } from "./layout.ts";
import {
  installBoardMouse,
  type MouseRegionTarget,
  type MouseTerminal,
  type TerminalInputRegistrar,
} from "./mouse.ts";

/** A mounted Convention-A board — a component with Pi's optional dispose hook. */
export type Board = Component & { dispose?: () => void };

/**
 * A board's inner component that opts into mouse routing by exposing the region
 * mouse events drive. Only honored on a `height: "full"` board (the T-341
 * scope); an anchored board never reads it.
 */
export type MouseAwareComponent = Component & {
  readonly mouseTarget?: MouseRegionTarget;
};

/** A board lifecycle transition. */
export type BoardEvent = "open" | "close";

/** Notified on every board open/close, receiving the resulting open count. */
export type BoardListener = (event: BoardEvent, openCount: number) => void;

/** One token per currently-mounted board (removed by the wrapper's dispose). */
const openBoards = new Set<symbol>();

/** Registered open/close listeners (the real-events registry). */
const listeners = new Set<BoardListener>();

/**
 * Subscribe to board open/close events; returns an unsubscribe function. The
 * listener fires after the count updates, so it always sees the settled state.
 */
export function onBoardEvent(listener: BoardListener): () => void {
  listeners.add(listener);
  return (): void => {
    listeners.delete(listener);
  };
}

/** How many Convention-A boards are currently open (0 when none). */
export function openBoardCount(): number {
  return openBoards.size;
}

/** Drop all open-board tracking and listeners (tests-only escape hatch). */
export function resetOpenBoards(): void {
  openBoards.clear();
  listeners.clear();
}

/** Record a board open and notify listeners with the new count. */
function markOpen(token: symbol): void {
  openBoards.add(token);
  const count = openBoards.size;
  for (const listener of listeners) listener("open", count);
}

/** Record a board close (idempotent) and notify listeners with the new count. */
function markClosed(token: symbol): void {
  if (!openBoards.delete(token)) return;
  const count = openBoards.size;
  for (const listener of listeners) listener("close", count);
}

/** Anchored above the prompt (default) or full-height (the T-341 mouse seam). */
export type BoardHeight = "anchored" | "full";

export interface BoardOptions {
  /**
   * An optional key-legend row (`↑↓ move · ⏎ pick · esc cancel`), rendered by
   * the board below the content. Pass a builder so the legend fits the width;
   * paint it with the caller's theme before handing it over.
   */
  readonly legend?: LineBuilder;
  /**
   * Anchored boards sit above the prompt and get the trailing separator row so
   * they don't butt the statusline. `"full"` is reserved for the full-height
   * variant (T-341 mouse support) and owns its own bottom edge — no separator.
   */
  readonly height?: BoardHeight;
}

/**
 * Wrap a board component in the standard Convention-A chrome: an optional
 * key-legend row and, for anchored boards, one trailing separator row above the
 * statusline. `handleInput` / `invalidate` / `dispose` forward to the inner
 * component unchanged, and the wrapper drives the open-board signal — open on
 * wrap, closed on the host's dispose.
 */
export function boardWithSeparator(inner: Component, options: BoardOptions = {}): Board {
  const token = Symbol("jardopi-board");
  markOpen(token);
  const anchored = (options.height ?? "anchored") !== "full";
  const legend = options.legend;
  const wrapper: Board = {
    render: (width: number): string[] => [
      ...inner.render(width),
      ...(legend !== undefined ? legend(width) : []),
      ...(anchored ? [""] : []),
    ],
    invalidate: (): void => {
      inner.invalidate();
    },
  };
  if (inner.handleInput !== undefined) {
    wrapper.handleInput = (data: string): void => {
      inner.handleInput?.(data);
    };
  }
  const innerDispose = (inner as Board).dispose;
  wrapper.dispose = (): void => {
    markClosed(token);
    innerDispose?.call(inner);
  };
  return wrapper;
}

/**
 * Mount a board through the Convention-A anchored-mount handshake: build the
 * inner component (wired to `done`), wrap it in the board chrome, and resolve
 * whatever `done` reports. The one place `ctx.ui.custom(..., { overlay: false })`
 * is called for a board — every picker and board flow funnels through here.
 */
export function mountBoard<T>(
  ctx: Pick<ExtensionContext, "ui">,
  build: (done: (result: T) => void) => Component,
  options: BoardOptions = {},
): Promise<T> {
  const full = (options.height ?? "anchored") === "full";
  return ctx.ui.custom<T>(
    (tui, _theme, _keybindings, done) => {
      const inner = build(done);
      const board = boardWithSeparator(inner, options);
      if (full) attachBoardMouse(board, inner, tui, ctx);
      return board;
    },
    { overlay: false },
  );
}

/** Pull `tui.terminal` (the write surface) if the host exposes it (drift-safe). */
function extractTerminal(tui: unknown): MouseTerminal | undefined {
  if (typeof tui !== "object" || tui === null) return undefined;
  const terminal = (tui as { terminal?: unknown }).terminal;
  if (typeof terminal !== "object" || terminal === null) return undefined;
  return typeof (terminal as { write?: unknown }).write === "function"
    ? (terminal as MouseTerminal)
    : undefined;
}

/** Pull `ctx.ui.onTerminalInput` if the host exposes it (interactive mode only). */
function extractOnTerminalInput(
  ctx: Pick<ExtensionContext, "ui">,
): TerminalInputRegistrar | undefined {
  const ui = ctx.ui as { onTerminalInput?: unknown };
  const register = ui.onTerminalInput;
  return typeof register === "function" ? (register.bind(ui) as TerminalInputRegistrar) : undefined;
}

/**
 * Wire mouse into a full-height board when its inner component exposes a
 * `mouseTarget`. Enables tracking, and threads mouse routing through both the
 * host's `onTerminalInput` (which consumes the bytes so they never leak into
 * the editor) and the board's own `handleInput` (the path hosts/harnesses that
 * lack `onTerminalInput` deliver raw bytes on). The board's `dispose` is wrapped
 * so tracking is always torn down, even if the inner dispose throws.
 */
function attachBoardMouse(
  board: Board,
  inner: Component,
  tui: unknown,
  ctx: Pick<ExtensionContext, "ui">,
): void {
  const target = (inner as MouseAwareComponent).mouseTarget;
  if (target === undefined) return;
  const mouse = installBoardMouse({
    terminal: extractTerminal(tui),
    onTerminalInput: extractOnTerminalInput(ctx),
    target,
  });

  const forwardInput = board.handleInput;
  board.handleInput = (data: string): void => {
    if (mouse.handle(data)) return; // consumed a mouse report — don't forward as a key
    forwardInput?.(data);
  };

  const priorDispose = board.dispose;
  board.dispose = (): void => {
    try {
      mouse.dispose();
    } finally {
      priorDispose?.();
    }
  };
}

/** Standard row budget — an anchored board/picker shows at most this many rows. */
export const BOARD_MAX_VISIBLE = 12;

/** Standard column layout for anchored boards and pickers. */
export const BOARD_LAYOUT: SelectListLayoutOptions = {
  minPrimaryColumnWidth: 12,
  maxPrimaryColumnWidth: 48,
};

/**
 * A Convention-A submenu: a bare `SelectList` of `items` mounted in place of the
 * editor (folded onto `mountBoard`), resolving the chosen value (Esc →
 * undefined). `listTheme` defaults to the live theme (`getSelectListTheme()`);
 * tests pass an identity theme so the list builds without an initialized theme.
 *
 * `height` defaults to `"anchored"` (the classic picker). Passing `"full"`
 * mounts the picker full-height and wires **mouse** (T-341): the wheel moves the
 * selection, hovering highlights a row, and a left-click selects it — the one
 * consumer that proves the full-height mouse seam.
 */
export async function pickValue(
  ctx: Pick<ExtensionContext, "ui">,
  items: SelectItem[],
  listTheme?: SelectListTheme,
  height: BoardHeight = "anchored",
): Promise<string | undefined> {
  return mountBoard<string | undefined>(
    ctx,
    (done) => buildPicker(items, listTheme ?? getSelectListTheme(), done, height === "full"),
    { height },
  );
}

/**
 * Map a 0-based frame-local row to the item index the `SelectList` paints there,
 * mirroring its own visible-window math (centered on `selectedIndex`, clamped so
 * the last page stays full). Returns undefined for rows below/above the list.
 */
export function selectListHitTest(
  row: number,
  selectedIndex: number,
  count: number,
  maxVisible: number,
): number | undefined {
  if (count <= 0 || row < 0) return undefined;
  const startIndex = Math.max(
    0,
    Math.min(selectedIndex - Math.floor(maxVisible / 2), Math.max(0, count - maxVisible)),
  );
  const visibleCount = Math.min(maxVisible, count);
  if (row >= visibleCount) return undefined;
  const index = startIndex + row;
  return index < count ? index : undefined;
}

/**
 * Build the picker's inner component. Anchored → the bare `SelectList`. Full →
 * the same list wrapped as a {@link MouseAwareComponent}: a `mouseTarget` drives
 * the list through its public surface, mirroring the keyboard selection so hover
 * highlight, wheel scroll and click-select all read the true selected row.
 */
function buildPicker(
  items: SelectItem[],
  listTheme: SelectListTheme,
  done: (result: string | undefined) => void,
  full: boolean,
): MouseAwareComponent {
  const list = new SelectList(items, BOARD_MAX_VISIBLE, listTheme, BOARD_LAYOUT);
  list.onSelect = (item): void => done(item.value);
  list.onCancel = (): void => done(undefined);
  if (!full) return list;

  // Track the selected index out-of-band (SelectList keeps it private): seed at
  // 0, keep it in step with keyboard nav via onSelectionChange, and drive it
  // from mouse events. pickValue never filters, so items and the list's visible
  // set stay identical — indexOf by reference is exact.
  let index = 0;
  list.onSelectionChange = (item): void => {
    const found = items.indexOf(item);
    if (found >= 0) index = found;
  };
  const target: MouseRegionTarget = {
    hitTest: (row): number | undefined =>
      selectListHitTest(row, index, items.length, BOARD_MAX_VISIBLE),
    scrollBy: (delta): void => {
      index = Math.max(0, Math.min(index + delta, items.length - 1));
      list.setSelectedIndex(index);
    },
    hover: (i): void => {
      index = i;
      list.setSelectedIndex(i);
    },
    activate: (i): void => {
      const item = items[i];
      if (item !== undefined) done(item.value);
    },
  };
  return {
    render: (width): string[] => list.render(width),
    invalidate: (): void => list.invalidate(),
    handleInput: (data): void => list.handleInput(data),
    mouseTarget: target,
  };
}
