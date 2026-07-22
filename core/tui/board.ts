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
  OverlayOptions,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
  SizeValue,
} from "@earendil-works/pi-tui";
import { SelectList } from "@earendil-works/pi-tui";
import type { Fg } from "../card.ts";
import { card } from "./card.ts";
import type { LineBuilder } from "./layout.ts";
import {
  installBoardMouse,
  type MouseRegionTarget,
  type MouseTerminal,
  type TerminalInputRegistrar,
} from "./mouse.ts";
import { boundTheme, span } from "./span.ts";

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

/**
 * Where a board sits: `"anchored"` above the prompt (default), `"full"`
 * full-height (the T-341 mouse seam), or `"centered"` — a floating framed card
 * over the undisturbed transcript (T-346), for transient editing surfaces.
 */
export type BoardHeight = "anchored" | "full" | "centered";

export interface BoardOptions {
  /**
   * An optional key-legend row (`↑↓ move · ⏎ pick · esc cancel`). Anchored/full
   * boards render it below the content painted by the caller; a `"centered"`
   * board draws it (plain, painted dim by the frame) on the frame's bottom rule
   * as the footer legend — so pass plain text there, not a pre-painted line.
   */
  readonly legend?: LineBuilder;
  /**
   * Anchored boards sit above the prompt and get the trailing separator row so
   * they don't butt the statusline. `"full"` and `"centered"` own their own
   * bottom edge — no separator.
   */
  readonly height?: BoardHeight;
  /**
   * Title shown on the top rule of a `"centered"` board's frame. Ignored by
   * anchored/full boards (which have no frame of their own).
   */
  readonly title?: string;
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
  const anchored = (options.height ?? "anchored") === "anchored";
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
 * The host seam a board's `build` receives alongside `done`. `requestRender`
 * asks the host TUI to repaint after async work resolves outside a keypress
 * (a login/logout/fetch that finishes between keystrokes) — the seam a board
 * that mutates itself in place needs so the new state actually shows. Derived
 * from the host `tui.requestRender` and **feature-detected**: a no-op on a host
 * that doesn't expose it (Pi version drift), so a board that calls it never
 * crashes on an older host.
 */
export interface BoardHost {
  readonly requestRender: () => void;
}

/** The `build` callback shape: wire the inner component to `done`, and to the host. */
export type BoardBuild<T> = (done: (result: T) => void, host: BoardHost) => Component;

/** Derive a drift-safe {@link BoardHost} from the factory's `tui` (no-op if absent). */
function boardHost(tui: unknown): BoardHost {
  const raw =
    typeof tui === "object" && tui !== null
      ? (tui as { requestRender?: unknown }).requestRender
      : undefined;
  if (typeof raw !== "function") return { requestRender: (): void => {} };
  const request = raw as () => void;
  return {
    requestRender: (): void => {
      request.call(tui);
    },
  };
}

/**
 * Mount a board through the Convention-A anchored-mount handshake: build the
 * inner component (wired to `done` and the {@link BoardHost}), wrap it in the
 * board chrome, and resolve whatever `done` reports. `"anchored"`/`"full"` mount
 * in place of the editor via `ctx.ui.custom(..., { overlay: false })`;
 * `"centered"` floats a framed card over the transcript (feature-detected — see
 * {@link mountCentered}). `build`'s second arg (the host) is optional to
 * receive — existing single-arg callers keep working unchanged.
 */
export function mountBoard<T>(
  ctx: Pick<ExtensionContext, "ui">,
  build: BoardBuild<T>,
  options: BoardOptions = {},
): Promise<T> {
  const height = options.height ?? "anchored";
  if (height === "centered") return mountCentered(ctx, build, options);
  const full = height === "full";
  return ctx.ui.custom<T>(
    (tui, _theme, _keybindings, done) => {
      const inner = build(done, boardHost(tui));
      const board = boardWithSeparator(inner, options);
      if (full) attachBoardMouse(board, inner, tui, ctx);
      return board;
    },
    { overlay: false },
  );
}

/** Centered-overlay sizing: a comfortable modal, capped so it never sprawls wide. */
const CENTERED_WIDTH_CAP = 90;
const CENTERED_WIDTH_FRACTION = 0.7;
const CENTERED_MIN_WIDTH = 40;
const CENTERED_MAX_HEIGHT: SizeValue = "80%";
/** Extra left inset inside the frame body, for generous internal padding. */
const CENTERED_BODY_PAD = 2;

/**
 * Sizing for the centered overlay: `70%` of the terminal width, capped at
 * {@link CENTERED_WIDTH_CAP} so it stays a modal on wide terminals and floored
 * at {@link CENTERED_MIN_WIDTH} so it stays usable. Falls back to a `"70%"`
 * percentage when the column count is unknown (the host clamps it either way).
 */
function centeredOverlayOptions(): OverlayOptions {
  const cols = process.stdout.columns;
  const width: SizeValue =
    typeof cols === "number" && cols > 0
      ? Math.max(
          CENTERED_MIN_WIDTH,
          Math.min(CENTERED_WIDTH_CAP, Math.floor(cols * CENTERED_WIDTH_FRACTION)),
        )
      : "70%";
  return { anchor: "center", width, maxHeight: CENTERED_MAX_HEIGHT };
}

/**
 * Mount a board as a centered floating card (T-346). The host's overlay support
 * is **feature-detected**: our vendored `@earendil-works/pi-coding-agent` types
 * declare `custom`'s `overlayOptions` (`anchor`/`width`/`maxHeight`), and the
 * interactive host routes them through `TUI.showOverlay`. On a host too old to
 * support it (Pi version drift), the overlay mount rejects — we catch that,
 * surface a one-line diagnostic, and fall back to the anchored in-editor mount
 * so the board still works. It never crashes.
 */
async function mountCentered<T>(
  ctx: Pick<ExtensionContext, "ui">,
  build: BoardBuild<T>,
  options: BoardOptions,
): Promise<T> {
  try {
    return await ctx.ui.custom<T>(
      (tui, theme, _keybindings, done) => {
        const inner = build(done, boardHost(tui));
        const framed = framedBoard(inner, {
          title: options.title ?? "",
          legend: options.legend,
          fg: boundTheme(theme).fg,
        });
        return boardWithSeparator(framed, { height: "centered" });
      },
      { overlay: true, overlayOptions: centeredOverlayOptions() },
    );
  } catch {
    // Host without centered-overlay support (Pi version drift): degrade to the
    // anchored in-editor mount so the board still works — never crash.
    ctx.ui.notify("board: centered overlay unsupported — using anchored layout", "warning");
    return ctx.ui.custom<T>(
      (tui, _theme, _keybindings, done) =>
        boardWithSeparator(build(done, boardHost(tui)), { ...options, height: "anchored" }),
      { overlay: false },
    );
  }
}

/** The centered frame's build inputs — the title, footer legend, and painter. */
interface FramedBoardSpec {
  readonly title: string;
  readonly legend: LineBuilder | undefined;
  readonly fg: Fg;
}

/**
 * Wrap a board's inner component in a polished centered-overlay frame (T-346): a
 * titled {@link card} with generous internal padding (a blank row above and
 * below, a {@link CENTERED_BODY_PAD}-column left inset) and the key legend on
 * the bottom rule as the footer. The inner component renders into the padded
 * body; `handleInput`/`invalidate`/`dispose` forward to it unchanged so keyboard
 * nav and cleanup behave exactly as they do anchored. The `card` borders auto-fit
 * every width and floor at pathological widths, so the frame can never wrap.
 */
function framedBoard(inner: Component, spec: FramedBoardSpec): Board {
  const { title, legend, fg } = spec;
  const wrapper: Board = {
    render: (width: number): string[] => {
      const frameInner = Math.max(1, width - 4); // between "│ " and " │"
      const contentWidth = Math.max(1, frameInner - CENTERED_BODY_PAD);
      const lead = " ".repeat(CENTERED_BODY_PAD);
      const bodyLines = inner.render(contentWidth).map((line) => lead + line);
      const legendText = legend?.(frameInner)[0];
      return card({
        title: span("accent", title),
        body: ["", ...bodyLines, ""],
        fg,
        ...(legendText !== undefined && legendText !== "" ? { hint: legendText } : {}),
      })(width);
    },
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
  if (innerDispose !== undefined) {
    wrapper.dispose = (): void => {
      innerDispose.call(inner);
    };
  }
  return wrapper;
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
