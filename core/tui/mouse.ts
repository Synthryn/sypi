/**
 * sypi-core/tui/mouse — SGR-1006 mouse decoding + a board-scoped router.
 * SyPi's host doesn't decode mouse reports itself, so a full-height board must
 * enable tracking, parse the raw bytes, and disable it on dispose.
 */

export interface SgrMouseEvent {
  /** Raw button code (bit 32 = motion, bit 64 = wheel, low bits = button). */
  readonly button: number;
  /** 0-based column of the event (frame-local when the board owns row 0). */
  readonly col: number;
  /** 0-based row of the event (frame-local when the board owns row 0). */
  readonly row: number;
  /** True for a release report (`m` suffix). */
  readonly release: boolean;
  /** Wheel direction: -1 up, 1 down, null when not a wheel event. */
  readonly wheel: -1 | 1 | null;
  /** True when the pointer moved (hover or drag) rather than clicked. */
  readonly motion: boolean;
  /** True for a left-button press (not motion, not release, not wheel). */
  readonly leftClick: boolean;
}

const SGR_MOUSE_PREFIX = "\x1b[<";
// Body only (`b;x;y` + `M`/`m` suffix); the ESC-prefix is matched by startsWith
// so the regex holds no control character (no-control-regex).
const SGR_MOUSE_BODY_RE = /^(\d+);(\d+);(\d+)([Mm])$/;

/**
 * Decode a single SGR-1006 mouse report, or return null when `data` is not one.
 * Wire coordinates are 1-based; the returned `col`/`row` are 0-based so callers
 * index straight into their rendered lines.
 */
export function parseSgrMouse(data: string): SgrMouseEvent | null {
  if (!data.startsWith(SGR_MOUSE_PREFIX)) return null;
  const match = SGR_MOUSE_BODY_RE.exec(data.slice(SGR_MOUSE_PREFIX.length));
  if (!match) return null;
  const [, rawButton, rawCol, rawRow, suffix] = match;
  if (rawButton === undefined || rawCol === undefined || rawRow === undefined) return null;
  const button = Number(rawButton);
  const wireCol = Number(rawCol);
  const wireRow = Number(rawRow);
  if (
    !Number.isSafeInteger(button) ||
    !Number.isSafeInteger(wireCol) ||
    !Number.isSafeInteger(wireRow) ||
    wireCol <= 0 ||
    wireRow <= 0
  ) {
    return null;
  }
  const col = wireCol - 1;
  const row = wireRow - 1;
  const release = suffix === "m";
  const wheel = (button & 64) !== 0 ? ((button & 1) !== 0 ? 1 : -1) : null;
  const motion = (button & 32) !== 0 && wheel === null;
  const leftClick = !release && wheel === null && !motion && (button & 3) === 0;
  return { button, col, row, release, wheel, motion, leftClick };
}

/**
 * A hit-testable, scrollable region the router drives. Kept structural so
 * any full-height board can expose one; `hitTest` maps a row to an item index.
 */
export interface MouseRegionTarget {
  /** Frame-local row → item index, or undefined when the row hits no item. */
  hitTest(row: number): number | undefined;
  /** Wheel notch: -1 up, 1 down. */
  scrollBy(delta: -1 | 1): void;
  /** Pointer moved over `index` (hover highlight). */
  hover(index: number): void;
  /** Left-click landed on `index` (select/confirm). */
  activate(index: number): void;
}

/** Route one mouse event to a region; returns true when it was consumed (a
 *  wheel scroll, or a hover/click that landed on a row), false when it fell
 *  outside every row so the caller can let the event fall through. */
export function routeMouse(target: MouseRegionTarget, event: SgrMouseEvent): boolean {
  if (event.wheel !== null) {
    target.scrollBy(event.wheel);
    return true;
  }
  const index = target.hitTest(event.row);
  if (index === undefined) return false;
  if (event.motion) {
    target.hover(index);
    return true;
  }
  if (event.leftClick) {
    target.activate(index);
    return true;
  }
  return false;
}

/** The enable sequences: 1000h = click tracking, 1003h = any-motion, 1006h = SGR. */
export const MOUSE_TRACKING_ON = "\x1b[?1000h\x1b[?1003h\x1b[?1006h";
/** The disable sequences (reverse order of {@link MOUSE_TRACKING_ON}). */
export const MOUSE_TRACKING_OFF = "\x1b[?1006l\x1b[?1003l\x1b[?1000l";

/**
 * Click-only tracking (1000h + 1006h, no 1003h any-motion): on a touch
 * terminal, any-motion swallows the native tap-scroll/long-press-copy gestures.
 */
export const MOUSE_TRACKING_ON_CLICK = "\x1b[?1000h\x1b[?1006h";
/** The disable sequences for {@link MOUSE_TRACKING_ON_CLICK} (reverse order). */
export const MOUSE_TRACKING_OFF_CLICK = "\x1b[?1006l\x1b[?1000l";

/** Minimal terminal write surface (the `tui.terminal` slot), feature-detected. */
export interface MouseTerminal {
  write(data: string): void;
}

export interface TerminalInputDecision {
  consume?: boolean;
  data?: string;
}

/** The `ctx.ui.onTerminalInput` shape: register a handler, get an unsubscribe. */
export type TerminalInputRegistrar = (
  handler: (data: string) => TerminalInputDecision | undefined,
) => () => void;

export interface BoardMouseHandle {
  /**
   * Route raw input bytes; true when `data` was a mouse report. Used by
   * hosts that deliver mouse bytes through `handleInput` rather than `onTerminalInput`.
   */
  handle(data: string): boolean;
  /** Disable tracking and unsubscribe. Idempotent; safe to call more than once. */
  dispose(): void;
}

export interface InstallBoardMouseOptions {
  /** The `tui.terminal` write surface; absent → tracking sequences are skipped. */
  readonly terminal?: MouseTerminal | undefined;
  /** The `ctx.ui.onTerminalInput` registrar; absent → the host-consume path is off. */
  readonly onTerminalInput?: TerminalInputRegistrar | undefined;
  readonly target: MouseRegionTarget;
  /**
   * `true` (default) arms click-only tracking (1000h+1006h): wheel still
   * scrolls because it arrives as a button report, but plain pointer motion
   * is never reported, so a two-finger trackpad keeps native tap-scroll and
   * long-press-copy. Pass `false` only when a surface genuinely needs hover
   * motion (any-motion 1003h) — e.g. hover-to-focus lists.
   */
  readonly clickOnly?: boolean;
}

/**
 * Enable mouse tracking for a full-height board, parse reports, route them
 * to `target`. Boards default to click-only tracking; a surface that needs
 * pointer-motion hover opts into any-motion with `clickOnly: false`.
 * Exception-safe: a failed mount rolls tracking back off before the error
 * propagates, and `dispose` always turns tracking off.
 */
export function installBoardMouse(options: InstallBoardMouseOptions): BoardMouseHandle {
  const { terminal, onTerminalInput, target, clickOnly } = options;
  const on = clickOnly === false ? MOUSE_TRACKING_ON : MOUSE_TRACKING_ON_CLICK;
  const off = clickOnly === false ? MOUSE_TRACKING_OFF : MOUSE_TRACKING_OFF_CLICK;
  const write =
    terminal !== undefined && typeof terminal.write === "function"
      ? (data: string): void => terminal.write(data)
      : undefined;
  const subscribe = typeof onTerminalInput === "function" ? onTerminalInput : undefined;

  const handle = (data: string): boolean => {
    const event = parseSgrMouse(data);
    if (event === null) return false;
    routeMouse(target, event);
    return true;
  };

  if (write !== undefined) write(on);

  let unsubscribe: (() => void) | undefined;
  try {
    if (subscribe !== undefined) {
      unsubscribe = subscribe((data) => (handle(data) ? { consume: true } : undefined));
    }
  } catch (error) {
    // Never leave tracking on: roll it back before surfacing the failure.
    if (write !== undefined) write(off);
    throw error;
  }

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    try {
      unsubscribe?.();
    } finally {
      if (write !== undefined) write(off);
    }
  };

  return { handle, dispose };
}
