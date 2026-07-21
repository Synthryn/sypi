/**
 * jardopi-core/tui/component — the width-safe component boundary (T-335).
 *
 * `tuiComponent` is the one mount point for custom TUI surfaces: it wraps a
 * `LineBuilder` in a pi-tui `Component` that (1) clamps every emitted line at
 * the boundary — the over-wide session-crash class is impossible by
 * construction, at any width down to one column — and (2) memoizes the render
 * per (width, state-hash) pair, the oh-my-pi pattern that retires the copied
 * `linesComponent` caches. State changes surface through `stateHash` (a cheap
 * fingerprint string); a changed hash or width rebuilds on the next render,
 * `invalidate()` forces one.
 */
import type { Component } from "@earendil-works/pi-tui";
import { clampLines } from "../width.ts";
import type { LineBuilder } from "./layout.ts";

export interface TuiComponentSpec {
  /** Build the lines for `width` — mounted output is width-clamped after. */
  readonly build: LineBuilder;
  /** Cheap state fingerprint; a changed string invalidates the memo. Omit to memoize on width alone. */
  readonly stateHash?: () => string;
  /** Forwarded keyboard handler (focus stays the host's business). */
  readonly handleInput?: (data: string) => void;
  /** Cleanup hook the host calls on unmount (polling boards, timers). */
  readonly dispose?: () => void;
}

/** A mounted component with the optional dispose hook Pi's host honours. */
export type TuiComponent = Component & { dispose?: () => void };

/** Wrap a builder in the standard width-clamped, (width, state)-memoized component. */
export function tuiComponent(spec: TuiComponentSpec): TuiComponent {
  let cache: { width: number; hash: string; lines: string[] } | undefined;
  const component: TuiComponent = {
    render(width: number): string[] {
      const hash = spec.stateHash?.() ?? "";
      if (cache === undefined || cache.width !== width || cache.hash !== hash) {
        cache = { width, hash, lines: clampLines(spec.build(width), width) };
      }
      return cache.lines;
    },
    invalidate(): void {
      cache = undefined;
    },
  };
  if (spec.handleInput !== undefined) component.handleInput = spec.handleInput;
  if (spec.dispose !== undefined) component.dispose = spec.dispose;
  return component;
}
