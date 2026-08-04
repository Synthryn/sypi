/**
 * sypi-core/tui/component — the width-safe component boundary.
 * `tuiComponent` is the one mount point for custom TUI surfaces: it clamps
 * every emitted line and memoizes the render per (width, state-hash) pair.
 */
import type { Component } from "@synthryn/sypi-tui";
import { clampLines } from "../width.ts";
import type { LineBuilder } from "../../packages/coding-agent/src/core/tui/layout.ts";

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

/** A mounted component with the optional dispose hook SyPi's host honours. */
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
