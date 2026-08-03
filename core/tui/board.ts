/**
 * sypi-core/tui/board — the first-class Convention-A board. Mounts a
 * component and owns the chrome plus the open/close event registry a
 * consumer (the HUD) reads without importing any board.
 */
import type { ExtensionContext, Theme } from "@synthryn/sypi-coding-agent";
import type {
  Component,
  OverlayOptions,
  SelectItem,
  SelectListLayoutOptions,
  SelectListTheme,
  SizeValue,
} from "@synthryn/sypi-tui";
import type { Fg } from "../../packages/coding-agent/src/core/card.ts";
import type { LineBuilder } from "../../packages/coding-agent/src/core/tui/layout.ts";
import {
  bindTheme as boundTheme,
  legacySpan as span,
  type LegacyStyledText as StyledText,
} from "../../packages/coding-agent/src/core/tui/span.ts";
import type { ThemeBg } from "../../packages/coding-agent/src/modes/interactive/theme/theme.ts";
import { card } from "./card.ts";
import {
  installBoardMouse,
  type MouseRegionTarget,
  type MouseTerminal,
  type TerminalInputRegistrar,
} from "./mouse.ts";
import { mountSurface, surfaceComponent, surfaceOf } from "./shell/mount.ts";
import { ListSurface, type SurfaceItem } from "./shell/surface.ts";

/** A mounted Convention-A board — a component with SyPi's optional dispose hook. */
export type Board = Component & { dispose?: () => void };

/** A board's inner component that opts into mouse routing (only honored on `height: "full"`). */
export type MouseAwareComponent = Component & {
  readonly mouseTarget?: MouseRegionTarget;
};

export type BoardEvent = "open" | "close";

export type BoardListener = (event: BoardEvent, openCount: number) => void;

const openBoards = new Set<symbol>();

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

export function openBoardCount(): number {
  return openBoards.size;
}

/** Drop all open-board tracking and listeners (tests-only escape hatch). */
export function resetOpenBoards(): void {
  openBoards.clear();
  listeners.clear();
}

function markOpen(token: symbol): void {
  openBoards.add(token);
  const count = openBoards.size;
  for (const listener of listeners) listener("open", count);
}

function markClosed(token: symbol): void {
  if (!openBoards.delete(token)) return;
  const count = openBoards.size;
  for (const listener of listeners) listener("close", count);
}

/** Where a board sits: `"anchored"` (default), `"full"`-height, or `"centered"` floating card. */
export type BoardHeight = "anchored" | "full" | "centered";

export interface BoardOptions {
  /**
   * Optional key-legend row. Anchored/full render it below the content;
   * `"centered"` draws it as the frame's bottom-rule footer (plain text).
   */
  readonly legend?: LineBuilder;
  /** Anchored boards get the trailing separator row; `"full"`/`"centered"` own their own bottom edge. */
  readonly height?: BoardHeight;
  /** Title on a `"centered"` board's frame top rule; ignored by anchored/full. */
  readonly title?: string;
  /**
   * Opt a `"centered"` board into click-only mouse so a tap selects a row —
   * the mobile win where hunting arrows on a soft keyboard is painful.
   */
  readonly tapSelect?: boolean;
}

/**
 * Wrap a board component in the standard Convention-A chrome: an optional
 * legend row and, for anchored boards, a trailing separator row. Drives the
 * open-board signal — open on wrap, closed on the host's dispose.
 */
export function boardWithSeparator(inner: Component, options: BoardOptions = {}): Board {
  const token = Symbol("sypi-board");
  markOpen(token);
  const anchored = (options.height ?? "anchored") === "anchored";
  const legend = options.legend;
  const wrapper: Board = {
    ...(inner.inputLayer === undefined ? {} : { inputLayer: inner.inputLayer }),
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
      // `q` is a universal close: an iOS soft keyboard has no Esc, so `q`
      // translates to Esc centrally for every board.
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
 * asks the host TUI to repaint after async work resolves outside a keypress.
 * Feature-detected: a no-op on a host that doesn't expose it (SyPi drift).
 */
export interface BoardHost {
  readonly requestRender: () => void;
  /** The board's colouring function, already bound — pass it into any core/tui builder. */
  readonly fg: Fg;
}

export type BoardBuild<T> = (done: (result: T) => void, host: BoardHost) => Component;

/** Identity colouring, for a host that hands the factory no usable theme. */
const PLAIN_FG: Fg = (_role, text) => text;

/**
 * The factory's `theme` as a bound {@link Fg}. Feature-detected: a host or a
 * test that passes no theme gets identity colouring rather than a crash.
 */
function boardFg(theme: unknown): Fg {
  if (typeof theme !== "object" || theme === null) return PLAIN_FG;
  const paint = (theme as { fg?: unknown }).fg;
  return typeof paint === "function" ? boundTheme(theme as Theme).fg : PLAIN_FG;
}

/** Derive a drift-safe {@link BoardHost} from the factory's `tui` (no-op if absent). */
function boardHost(tui: unknown, theme?: unknown): BoardHost {
  const fg = boardFg(theme);
  const raw =
    typeof tui === "object" && tui !== null
      ? (tui as { requestRender?: unknown }).requestRender
      : undefined;
  if (typeof raw !== "function") return { requestRender: (): void => {}, fg };
  const request = raw as () => void;
  return {
    fg,
    requestRender: (): void => {
      request.call(tui);
    },
  };
}

/**
 * Mount a board through the Convention-A anchored-mount handshake.
 * `"anchored"`/`"full"` mount in place of the editor; `"centered"` floats a
 * framed card over the transcript (feature-detected — see {@link mountCentered}).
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
    (tui, theme, _keybindings, done) => {
      const inner = build(done, boardHost(tui, theme));
      const board = boardWithSeparator(inner, options);
      if (!attachShell(board, inner, tui, ctx) && full) attachBoardMouse(board, inner, tui, ctx);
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
/** Below this column count a centered board goes (near-)full-width instead of a modal. */
const CENTERED_NARROW_COLS = 60;
/** Below this row count a centered board goes full-height (drops the 80% cap). */
const CENTERED_SHORT_ROWS = 20;

/**
 * The centered overlay's width for a terminal `cols`: a wide terminal keeps
 * the `70%`-capped modal, a narrow one goes (near-)full-width. Overflow-guarded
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

/** The centered overlay's max height: `"80%"` normally, `"100%"` on a short terminal. */
export function centeredBoardMaxHeight(rows: number | undefined): SizeValue {
  if (typeof rows === "number" && rows > 0 && rows < CENTERED_SHORT_ROWS) return "100%";
  return CENTERED_MAX_HEIGHT;
}

/**
 * Sizing for the centered overlay, feature-detecting the terminal dimensions.
 * See {@link centeredBoardWidth} / {@link centeredBoardMaxHeight}.
 */
function centeredOverlayOptions(): OverlayOptions {
  return {
    anchor: "center",
    width: centeredBoardWidth(process.stdout.columns),
    maxHeight: centeredBoardMaxHeight(process.stdout.rows),
  };
}

/**
 * Rows the centered frame spends above the inner component's first list row
 * (top rule + leading blank). A mouse hit-test subtracts this to map an
 * overlay-frame click row to the inner list's own row.
 */
const CENTERED_FRAME_TOP_ROWS = 2;

/** The theme bg role a centered board's panel fills with (no dedicated "card" bg role exists). */
const CENTERED_PANEL_BG: ThemeBg = "customMessageBg";

/** SGR that resets only the background colour (leaves the foreground alone). */
const BG_RESET = "\x1b[49m";
/** SGR that resets all attributes (fg + bg) — re-armed so the panel survives it. */
const FULL_RESET = "\x1b[0m";

/**
 * Build the opaque-panel line wrapper, or `undefined` when no usable bg is
 * available. Re-arms the bg after every embedded reset an inner row carries.
 */
function centeredPanelBg(theme: Theme): ((line: string) => string) | undefined {
  const { bg } = boundTheme(theme);
  try {
    const marker = "\u0000";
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
 * Mount a board as a centered floating card. Overlay support is
 * feature-detected: on a host too old to support it, the mount rejects and
 * we fall back to the anchored in-editor mount. Never crashes.
 */
async function mountCentered<T>(
  ctx: Pick<ExtensionContext, "ui">,
  build: BoardBuild<T>,
  options: BoardOptions,
): Promise<T> {
  try {
    return await ctx.ui.custom<T>(
      (tui, theme, _keybindings, done) => {
        const inner = build(done, boardHost(tui, theme));
        const framed = framedBoard(inner, {
          title: options.title ?? "",
          legend: options.legend,
          fg: boundTheme(theme).fg,
          panelBg: centeredPanelBg(theme),
        });
        const board = boardWithSeparator(framed, { height: "centered" });
        const shell = attachShell(board, inner, tui, ctx, { rowOffset: CENTERED_FRAME_TOP_ROWS });
        if (!shell && options.tapSelect === true) {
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
    // Host without centered-overlay support: degrade to anchored, never crash.
    ctx.ui.notify("board: centered overlay unsupported — using anchored layout", "warning");
    return ctx.ui.custom<T>(
      (tui, theme, _keybindings, done) =>
        boardWithSeparator(build(done, boardHost(tui, theme)), { ...options, height: "anchored" }),
      { overlay: false },
    );
  }
}

interface FramedBoardSpec {
  readonly title: string;
  readonly legend: LineBuilder | undefined;
  readonly fg: Fg;
  /** The opaque-panel line wrapper, or `undefined` when the theme has no usable bg. */
  readonly panelBg: ((line: string) => string) | undefined;
}

/**
 * Wrap a board's inner component in a polished centered-overlay frame: a
 * titled {@link card} with padding and the key legend as the footer.
 * `handleInput`/`invalidate`/`dispose` forward to the inner unchanged.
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

interface AttachMouseOptions {
  /**
   * `true` (default) arms click-only tracking (no any-motion): wheel still
   * scrolls while plain pointer motion never reaches the board. Pass `false`
   * only when the inner surface genuinely needs hover motion.
   */
  readonly clickOnly?: boolean;
  /** Subtract this many frame rows from a hit-test row (a centered card's chrome). */
  readonly rowOffset?: number;
}

/**
 * Shift a region's hit-test rows down by `topRows`, so an overlay-frame click
 * maps to the inner list's own rows. Rows inside the chrome hit nothing.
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
 * Wire a shell-native inner component: one router over both devices, tracking
 * armed from the surface's own pointer policy. Returns false when the inner is
 * a legacy component, so the caller falls back to {@link attachBoardMouse} —
 * a mount picks exactly one authority, never both.
 */
function attachShell(
  board: Board,
  inner: Component,
  tui: unknown,
  ctx: Pick<ExtensionContext, "ui">,
  mouseOptions: AttachMouseOptions = {},
): boolean {
  const surface = surfaceOf(inner);
  if (surface === undefined) return false;
  const host = boardHost(tui);
  const mount = mountSurface(surface, {
    rowOffset: mouseOptions.rowOffset ?? 0,
    requestRender: host.requestRender,
    terminal: extractTerminal(tui),
    onTerminalInput: extractOnTerminalInput(ctx),
    onError: (error): void => ctx.ui.notify(`board: ${error.message}`, "warning"),
  });

  const forwardInput = board.handleInput;
  board.handleInput = (data: string): void => {
    if (mount.handle(data)) return;
    forwardInput?.(data);
  };

  const priorDispose = board.dispose;
  board.dispose = (): void => {
    try {
      mount.dispose();
    } finally {
      priorDispose?.();
    }
  };
  return true;
}

/**
 * Wire mouse into a board when its inner component exposes a `mouseTarget`,
 * routing through the host's `onTerminalInput` and the board's `handleInput`.
 * `dispose` is wrapped so tracking always tears down.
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
    clickOnly: mouseOptions.clickOnly ?? true,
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

/** Chrome rows a centered board spends around its list (title, blank, legend, separator). */
const CENTERED_CHROME_ROWS = 5;
/** Smallest list window {@link rowBudget} returns — a board is never < this tall. */
const ROW_BUDGET_FLOOR = 3;
/** The fixed budget when row count is unknown, and the ceiling it never exceeds. */
const ROW_BUDGET_MAX = 12;

/**
 * The list-row budget for a board: terminal `rows` minus the centered chrome,
 * clamped to `[`{@link ROW_BUDGET_FLOOR}`, `{@link ROW_BUDGET_MAX}`]`. Falls
 * back to {@link ROW_BUDGET_MAX} when the terminal height is unknown.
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
 * A Convention-A submenu, resolving the chosen value (Esc → undefined).
 *
 * Built on the shared surface, so one binding table serves both devices: a
 * pointer's wheel, hover and click reach the same cursor the arrow keys do,
 * and the legend is generated from that table rather than written beside it.
 * `listTheme` is accepted for callers that still pass one; the surface paints
 * through the board's own theme.
 */
export async function pickValue(
  ctx: Pick<ExtensionContext, "ui">,
  items: SelectItem[],
  listTheme?: SelectListTheme,
  height: BoardHeight = "anchored",
): Promise<string | undefined> {
  void listTheme;
  return mountBoard<string | undefined>(ctx, (done, host) => buildPicker(items, host.fg, done), {
    height,
  });
}

/** The label, with a `SelectItem`'s description trailing it dim when it has one. */
function pickerHeader(item: SelectItem): StyledText {
  const label = item.label ?? item.value;
  return item.description === undefined || item.description === ""
    ? label
    : [label, span("dim", ` · ${item.description}`)];
}

/**
 * The picker's inner component: a dense list surface over the items. Dense
 * rather than carded because a menu of choices reads as a list — density is a
 * per-surface decision, and framing every choice would bury them.
 */
function buildPicker(
  items: readonly SelectItem[],
  fg: Fg,
  done: (result: string | undefined) => void,
): Component {
  const surface = new ListSurface({
    id: "picker",
    pointer: "full",
    fg,
    density: "dense",
    budget: BOARD_MAX_VISIBLE,
    emptyState: span("dim", "picker: nothing to choose - q/esc close"),
    onActivate: (index): void => done(items[index]?.value),
    onCancel: (): void => done(undefined),
  });
  surface.setItems(items.map((item): SurfaceItem => ({ header: pickerHeader(item) })));
  return surfaceComponent(surface);
}

/**
 * Map a 0-based frame-local row to the item index `SelectList` paints there,
 * mirroring its visible-window math. Undefined for rows outside the list.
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
