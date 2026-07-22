/**
 * jardopi-core/tui/mouse — SGR-1006 mouse decoding + a board-scoped router
 * (components tier, T-341).
 *
 * The Pi host does **not** decode SGR mouse reports anywhere (its stdin-buffer
 * only splits a batched read into whole sequences; `parseKey` has no mouse
 * branch — the T-343 empirical finding). So a full-height jardopi board that
 * wants mouse must (1) turn tracking on by writing the enable sequences itself,
 * (2) parse the raw `\x1b[<b;x;yM` / `…m` bytes it then receives, and (3) turn
 * tracking off again on dispose. This module owns exactly those three jobs:
 * {@link parseSgrMouse} (the decoder), {@link routeMouse} (the MouseRegion
 * router — wheel→scroll, motion→hover, left-click→hit-test→activate), and
 * {@link installBoardMouse} (the enable/parse/disable lifecycle, exception-safe
 * so tracking is never left on).
 *
 * Scope is **full-height overlay boards only**: mouse tracking steals the
 * terminal's native text selection while on, so it is confined to a board that
 * owns the whole screen and is torn down promptly. Structural types (not Pi
 * imports) keep this module free of any component→host import cycle and let it
 * feature-detect the host surfaces it touches (version drift).
 */

/** A decoded SGR mouse report. */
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
  const col = Number(rawCol) - 1;
  const row = Number(rawRow) - 1;
  const release = suffix === "m";
  const wheel = (button & 64) !== 0 ? ((button & 1) !== 0 ? 1 : -1) : null;
  const motion = (button & 32) !== 0 && wheel === null;
  const leftClick = !release && wheel === null && !motion && (button & 3) === 0;
  return { button, col, row, release, wheel, motion, leftClick };
}

/**
 * A hit-testable, scrollable region the router drives. Kept structural (rather
 * than importing SelectList) so any full-height board can expose one. `hitTest`
 * maps a 0-based frame-local row to a selectable item index (undefined off the
 * list); the callbacks act on that index.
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

/**
 * Route a decoded mouse event against a region: wheel → `scrollBy`, motion over
 * an item → `hover`, left-click on an item → `activate`. Returns true when the
 * event drove an action (a wheel notch, or a hit on an item). Off-list motion
 * and clicks return false — the event was still a mouse report (the caller
 * consumes it regardless) but changed nothing.
 */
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

/** Minimal terminal write surface (the `tui.terminal` slot), feature-detected. */
export interface MouseTerminal {
  write(data: string): void;
}

/** What an `onTerminalInput` handler returns to consume or rewrite the bytes. */
export interface TerminalInputDecision {
  consume?: boolean;
  data?: string;
}

/** The `ctx.ui.onTerminalInput` shape: register a handler, get an unsubscribe. */
export type TerminalInputRegistrar = (
  handler: (data: string) => TerminalInputDecision | undefined,
) => () => void;

/** A live board-mouse install: route bytes via `handle`, tear down via `dispose`. */
export interface BoardMouseHandle {
  /**
   * Route raw input bytes. Returns true when `data` was a mouse report (so the
   * caller consumes it instead of forwarding it as a keystroke), false
   * otherwise. Used by hosts that deliver mouse bytes through a component's
   * `handleInput` rather than `onTerminalInput`.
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
  /** The region mouse events drive. */
  readonly target: MouseRegionTarget;
}

/**
 * Enable mouse tracking for a full-height board, parse the reports it then
 * receives, and route them to `target`. Returns a handle whose `dispose`
 * disables tracking and unsubscribes.
 *
 * Exception-safe by contract: tracking is turned on first, and if wiring the
 * `onTerminalInput` subscription throws, tracking is turned back off before the
 * error propagates — so a failed mount never leaves the terminal stuck in
 * mouse mode (which would swallow the user's native text selection). `dispose`
 * likewise turns tracking off in a `finally`, even if the unsubscribe throws.
 * Both `terminal.write` and `onTerminalInput` are feature-detected for host
 * version drift.
 */
export function installBoardMouse(options: InstallBoardMouseOptions): BoardMouseHandle {
  const { terminal, onTerminalInput, target } = options;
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

  if (write !== undefined) write(MOUSE_TRACKING_ON);

  let unsubscribe: (() => void) | undefined;
  try {
    if (subscribe !== undefined) {
      unsubscribe = subscribe((data) => (handle(data) ? { consume: true } : undefined));
    }
  } catch (error) {
    // Never leave tracking on: roll it back before surfacing the failure.
    if (write !== undefined) write(MOUSE_TRACKING_OFF);
    throw error;
  }

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    try {
      unsubscribe?.();
    } finally {
      if (write !== undefined) write(MOUSE_TRACKING_OFF);
    }
  };

  return { handle, dispose };
}
