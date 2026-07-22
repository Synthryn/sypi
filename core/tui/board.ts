/**
 * jardopi-core/tui/board — the first-class Convention-A board (components
 * tier).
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
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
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
import { boundTheme, span, type ThemeBg } from "./span.ts";

/** A mounted Convention-A board — a component with Pi's optional dispose hook. */
export type Board = Component & { dispose?: () => void };

/**
 * A board's inner component that opts into mouse routing by exposing the region
 * mouse events drive. Only honored on a `height: "full"` board; an anchored
 * board never reads it.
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
 * full-height (the mouse seam), or `"centered"` — a floating framed card
 * over the undisturbed transcript, for transient editing surfaces.
 */
export type BoardHeight = "anchored" | "full" | "centered";

export interface BoardOptions {
  /**
   * An optional key-legend row (`↑↓ move · ⏎ pick · q/esc cancel`). Anchored/full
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
  /**
   * Opt a `"centered"` board into click-only mouse so a left-tap on a row selects
   * it — the mobile win where hunting arrows on a soft keyboard is painful. Off
   * by default; ignored by anchored/full boards. Click-only tracking
   * ({@link MOUSE_TRACKING_ON_CLICK}, no any-motion) so the phone keeps its
   * native tap-scroll and long-press-copy — hover is intentionally absent. Only
   * honored when the inner component exposes a {@link MouseRegionTarget} whose
   * `hitTest` reads overlay-frame rows (row 0 = the card's top rule); otherwise a
   * no-op. Leave it off for a scroll-heavy board where stealing the tap would
   * strand scrolling, and note it assumes the board fills the screen (the narrow/
   * short case Fix 1 produces on a phone), so a desktop mid-screen float is
   * pointedly not wired.
   */
  readonly tapSelect?: boolean;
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
      // `q` is a universal close: an iOS soft keyboard has no Esc (the single
      // hardest key to reach on a phone), so a bare `q` is translated to Esc for
      // the inner component — every board closes on `q` centrally, and Esc itself
      // still closes. (A board whose inner consumes a free-text `q` is the rare
      // exception; no UI-kit board does.)
      inner.handleInput?.(data === "q" ? "\x1b" : data);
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
 * Below this column count a centered board goes (near-)full-width instead of a
 * modal — an iPhone portrait viewport (~40-55 cols) where a floored-at-40 modal
 * either overflows a 39-col screen or wastes half a 57-col one.
 */
const CENTERED_NARROW_COLS = 60;
/**
 * Below this row count a centered board goes full-height (drops the 80% cap) — a
 * phone's low-teens-row viewport, where an 80% cap wastes the few rows there are.
 */
const CENTERED_SHORT_ROWS = 20;

/**
 * The centered overlay's width for a terminal `cols`. A wide terminal
 * (≥ {@link CENTERED_NARROW_COLS}) keeps the historical modal — `70%` of the
 * width, capped at {@link CENTERED_WIDTH_CAP}, floored at {@link
 * CENTERED_MIN_WIDTH} — byte-for-byte unchanged. A narrow terminal goes
 * (near-)full-width (the column count itself). An unknown count falls back to
 * `"70%"` (the host clamps it). Every branch is overflow-guarded (`min(_, cols)`)
 * so the overlay width never exceeds the screen.
 */
export function centeredBoardWidth(cols: number | undefined): SizeValue {
  if (typeof cols !== "number" || cols <= 0) return "70%";
  if (cols < CENTERED_NARROW_COLS) return cols;
  const modal = Math.max(
    CENTERED_MIN_WIDTH,
    Math.min(CENTERED_WIDTH_CAP, Math.floor(cols * CENTERED_WIDTH_FRACTION)),
  );
  return Math.min(modal, cols);
}

/**
 * The centered overlay's max height for a terminal `rows`: the historical `"80%"`
 * modal cap on a tall (or unknown-height) terminal, but full height (`"100%"`) on
 * a short one (< {@link CENTERED_SHORT_ROWS} rows), where the cap would strand the
 * few rows a phone has.
 */
export function centeredBoardMaxHeight(rows: number | undefined): SizeValue {
  if (typeof rows === "number" && rows > 0 && rows < CENTERED_SHORT_ROWS) return "100%";
  return CENTERED_MAX_HEIGHT;
}

/**
 * Sizing for the centered overlay, feature-detecting the terminal dimensions
 * (`process.stdout.columns`/`rows`, undefined on a non-TTY host). Wide/tall keeps
 * the historical modal; narrow/short goes (near-)full-width and full-height for a
 * phone. See {@link centeredBoardWidth} / {@link centeredBoardMaxHeight}.
 */
function centeredOverlayOptions(): OverlayOptions {
  return {
    anchor: "center",
    width: centeredBoardWidth(process.stdout.columns),
    maxHeight: centeredBoardMaxHeight(process.stdout.rows),
  };
}

/**
 * Rows the centered frame spends above the inner component's first list row: the
 * card's top rule (row 0) and the leading blank body row (row 1). A mouse
 * hit-test on a centered board subtracts this so an overlay-frame click row maps
 * to the inner list's own row. See {@link framedBoard} (`body: ["", ...]`).
 */
const CENTERED_FRAME_TOP_ROWS = 2;

/**
 * The theme bg role a centered board's panel fills with — a subtle, theme-driven
 * background that reads on both light and dark. `customMessageBg` is the real
 * host {@link ThemeBg} token the statusline already uses for its chip cells; the
 * host exposes no dedicated "card" bg role on `theme.bg` (that name lives only in
 * the HTML-export palette), so the panel reuses the one subtle fill token that
 * exists.
 */
const CENTERED_PANEL_BG: ThemeBg = "customMessageBg";

/** SGR that resets only the background colour (leaves the foreground alone). */
const BG_RESET = "\x1b[49m";
/** SGR that resets all attributes (fg + bg) — re-armed so the panel survives it. */
const FULL_RESET = "\x1b[0m";

/**
 * Build the opaque-panel line wrapper for a centered board, or `undefined` when
 * no usable bg is available — an identity/test theme, an unknown role, or a host
 * whose `theme.bg` throws (Pi version drift): every such case degrades to no
 * panel bg, never a crash. The wrapper arms the panel bg at the start of a line
 * and **re-arms** it after every embedded reset (`\x1b[0m`/`\x1b[49m`) an inner
 * row carries — e.g. a `SelectList`'s selected row resets its own highlight bg
 * mid-line — so the fill stays a solid block edge to edge, then closes the bg at
 * the line's end. Pure SGR, zero visible width, so card geometry is untouched.
 */
function centeredPanelBg(theme: Theme): ((line: string) => string) | undefined {
  const { bg } = boundTheme(theme);
  try {
    const marker = " ";
    const probe = bg(CENTERED_PANEL_BG, marker);
    const at = probe.indexOf(marker);
    // at <= 0 ⇒ a no-op bg with no opening SGR (identity/test theme) — no panel.
    if (at <= 0) return undefined;
    const open = probe.slice(0, at);
    return (line: string): string =>
      open +
      line.replaceAll(FULL_RESET, FULL_RESET + open).replaceAll(BG_RESET, BG_RESET + open) +
      BG_RESET;
  } catch {
    // Unknown role or a host without a working theme.bg — degrade to no panel bg.
    return undefined;
  }
}

/**
 * Mount a board as a centered floating card. The host's overlay support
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
          panelBg: centeredPanelBg(theme),
        });
        const board = boardWithSeparator(framed, { height: "centered" });
        if (options.tapSelect === true) {
          attachBoardMouse(board, inner, tui, ctx, {
            clickOnly: true,
            rowOffset: CENTERED_FRAME_TOP_ROWS,
          });
        }
        return board;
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
  /**
   * The opaque-panel line wrapper (from {@link centeredPanelBg}), or `undefined`
   * when the theme has no usable bg. Passed straight to {@link card} so every
   * frame line sits on one solid panel over the transcript.
   */
  readonly panelBg: ((line: string) => string) | undefined;
}

/**
 * Wrap a board's inner component in a polished centered-overlay frame: a
 * titled {@link card} with generous internal padding (a blank row above and
 * below, a {@link CENTERED_BODY_PAD}-column left inset) and the key legend on
 * the bottom rule as the footer. The inner component renders into the padded
 * body; `handleInput`/`invalidate`/`dispose` forward to it unchanged so keyboard
 * nav and cleanup behave exactly as they do anchored. The `card` borders auto-fit
 * every width and floor at pathological widths, so the frame can never wrap.
 */
function framedBoard(inner: Component, spec: FramedBoardSpec): Board {
  const { title, legend, fg, panelBg } = spec;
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
        ...(panelBg !== undefined ? { panelBg } : {}),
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

/** Per-attach mouse tuning: click-only tracking and a frame-row offset. */
interface AttachMouseOptions {
  /** Enable click-only tracking (no any-motion) — for a centered/touch board. */
  readonly clickOnly?: boolean;
  /** Subtract this many frame rows from a hit-test row (a centered card's chrome). */
  readonly rowOffset?: number;
}

/**
 * Shift a region's hit-test rows down by `topRows`, so a click reported in
 * overlay-frame coordinates (row 0 = the card's top rule) maps to the inner
 * list's own rows. Rows inside the chrome (above the list) hit nothing. The
 * scroll/hover/activate callbacks are index-based, so they pass through.
 */
function frameOffsetTarget(target: MouseRegionTarget, topRows: number): MouseRegionTarget {
  return {
    hitTest: (row): number | undefined =>
      row < topRows ? undefined : target.hitTest(row - topRows),
    scrollBy: (delta): void => target.scrollBy(delta),
    hover: (index): void => target.hover(index),
    activate: (index): void => target.activate(index),
  };
}

/**
 * Wire mouse into a board when its inner component exposes a `mouseTarget`.
 * Enables tracking (any-motion by default, or click-only via `mouseOptions` for a
 * centered/touch board), and threads mouse routing through both the host's
 * `onTerminalInput` (which consumes the bytes so they never leak into the editor)
 * and the board's own `handleInput` (the path hosts/harnesses that lack
 * `onTerminalInput` deliver raw bytes on). The board's `dispose` is wrapped so
 * tracking is always torn down, even if the inner dispose throws.
 */
function attachBoardMouse(
  board: Board,
  inner: Component,
  tui: unknown,
  ctx: Pick<ExtensionContext, "ui">,
  mouseOptions: AttachMouseOptions = {},
): void {
  const rawTarget = (inner as MouseAwareComponent).mouseTarget;
  if (rawTarget === undefined) return;
  const rowOffset = mouseOptions.rowOffset ?? 0;
  const target = rowOffset > 0 ? frameOffsetTarget(rawTarget, rowOffset) : rawTarget;
  const mouse = installBoardMouse({
    terminal: extractTerminal(tui),
    onTerminalInput: extractOnTerminalInput(ctx),
    target,
    clickOnly: mouseOptions.clickOnly ?? false,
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

/**
 * Chrome rows a centered board spends around its list — the framed card's top
 * rule (title), a leading blank body row, the bottom rule (legend), the anchored
 * separator, and one line of breathing room: five rows that are not the list.
 */
const CENTERED_CHROME_ROWS = 5;
/** Smallest list window {@link rowBudget} returns — a board is never < this tall. */
const ROW_BUDGET_FLOOR = 3;
/**
 * The historical fixed budget — the value {@link rowBudget} returns when the row
 * count is unknown, and the **ceiling** it never exceeds. Capping here is what
 * keeps a tall desktop terminal byte-identical (always 12); the budget only ever
 * shrinks below it, on a genuinely short terminal.
 */
const ROW_BUDGET_MAX = 12;

/**
 * The list-row budget for a board: terminal `rows` minus the centered chrome
 * ({@link CENTERED_CHROME_ROWS}), clamped to `[`{@link ROW_BUDGET_FLOOR}`, `
 * {@link ROW_BUDGET_MAX}`]`. Feature-detects the terminal height
 * (`process.stdout.rows` — undefined on a non-TTY host or under the test runner)
 * and returns the historical fixed 12 when it is unknown. Capped at 12 so a tall
 * desktop terminal is unchanged (byte-identical) and only a real short terminal
 * (a phone's low-teens rows) shrinks the window. Exported clean for
 * jardopi-tasks/context (T-360), which size their own scroll windows from it.
 */
export function rowBudget(rows: number | undefined = process.stdout.rows): number {
  if (typeof rows !== "number" || !Number.isFinite(rows) || rows <= 0) return ROW_BUDGET_MAX;
  const derived = Math.floor(rows) - CENTERED_CHROME_ROWS;
  return Math.min(ROW_BUDGET_MAX, Math.max(ROW_BUDGET_FLOOR, derived));
}

/** Standard row budget — an anchored board/picker shows at most this many rows. */
export const BOARD_MAX_VISIBLE = rowBudget();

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
 * mounts the picker full-height and wires **mouse**: the wheel moves the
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
