/**
 * jardopi-core/board — shared chrome for the Convention-A anchored boards
 * (PLAN Part 1.5, clause 6 / L10).
 *
 * A jardopi board mounts a bare `SelectList` (or a custom board component) via
 * `ctx.ui.custom(factory, { overlay: false })`, which Pi renders in place of the
 * editor — directly above the statusline. Unlike Pi's own native selectors, that
 * leaves no gap, so the board's last row butts the statusline and is hard to
 * read. `boardWithSeparator` wraps the mounted component to append one trailing
 * blank row, restoring the visual break native `/model` has. Input, invalidate,
 * and dispose are all forwarded, so the wrapped list behaves identically.
 */
import type { Component } from "@earendil-works/pi-tui";

/** A component that may expose a `dispose` cleanup hook (e.g. a polling board). */
type Disposable = Component & { dispose?: () => void };

/**
 * Wrap a board component so it renders one trailing separator row above the
 * statusline. Forwards `handleInput` / `invalidate` / `dispose` to the inner
 * component unchanged — the wrapper only adds the blank row to `render`.
 */
export function boardWithSeparator(inner: Component): Component {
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
  if (innerDispose !== undefined) {
    wrapper.dispose = (): void => {
      innerDispose.call(inner);
    };
  }
  return wrapper;
}
