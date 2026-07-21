/**
 * jardopi-core/board — shared chrome for the Convention-A anchored boards
 * (L10).
 *
 * A jardopi board mounts a bare `SelectList` (or a custom board component) via
 * `ctx.ui.custom(factory, { overlay: false })`, which Pi renders in place of the
 * editor — directly above the statusline. Unlike Pi's own native selectors, that
 * leaves no gap, so the board's last row butts the statusline and is hard to
 * read. `boardWithSeparator` wraps the mounted component to append one trailing
 * blank row, restoring the visual break native `/model` has. Input, invalidate,
 * and dispose are all forwarded, so the wrapped list behaves identically.
 *
 * The wrapper doubles as the **open-board signal** (the L1-legal seam): every
 * Convention-A board mounts through it, so wrapping marks the board open and
 * the host's dispose of the wrapper marks it closed. `openBoardCount` lets a
 * consumer (jardopi-statusline's footer separator) know a board is on screen
 * without importing any board-owning extension.
 */
import type { Component } from "@earendil-works/pi-tui";

/** A component that may expose a `dispose` cleanup hook (e.g. a polling board). */
type Disposable = Component & { dispose?: () => void };

/** One token per currently-mounted board (removed by the wrapper's dispose). */
const openBoards = new Set<symbol>();

/** How many Convention-A boards are currently open (0 when none). */
export function openBoardCount(): number {
  return openBoards.size;
}

/** Drop all open-board tracking (tests). */
export function resetOpenBoards(): void {
  openBoards.clear();
}

/**
 * Wrap a board component so it renders one trailing separator row above the
 * statusline. Forwards `handleInput` / `invalidate` / `dispose` to the inner
 * component unchanged — the wrapper adds the blank row to `render` and tracks
 * the board in the open-board signal until the host disposes it.
 */
export function boardWithSeparator(inner: Component): Component {
  const token = Symbol("jardopi-board");
  openBoards.add(token);
  const wrapper: Disposable = {
    render: (width: number): string[] => [...inner.render(width), ""],
    invalidate: (): void => {
      inner.invalidate();
    },
  };
  if (inner.handleInput !== undefined) {
    wrapper.handleInput = (data: string): void => {
      inner.handleInput?.(data);
    };
  }
  const innerDispose = (inner as Disposable).dispose;
  wrapper.dispose = (): void => {
    openBoards.delete(token);
    innerDispose?.call(inner);
  };
  return wrapper;
}
