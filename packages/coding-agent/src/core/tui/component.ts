import type { Component, RenderContext } from "@synthryn/sypi-tui";
import { clampLines } from "./width.ts";

export type LineBuilder = (width: number, context?: RenderContext) => string[];

export interface TuiComponentOptions {
  readonly render: LineBuilder;
  readonly stateKey?: () => string;
  readonly handleInput?: (data: string) => void;
  readonly dispose?: () => void;
}

export type ManagedComponent = Component & { dispose?: () => void };

/** Mount a width-safe component with render caching and explicit invalidation. */
export function tuiComponent(options: TuiComponentOptions): ManagedComponent {
  let cached: { width: number; stateKey: string; lines: string[] } | undefined;
  const component: ManagedComponent = {
    render(width: number): string[] {
      const columns = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
      const stateKey = options.stateKey?.() ?? "";
      if (cached === undefined || cached.width !== columns || cached.stateKey !== stateKey) {
        cached = {
          width: columns,
          stateKey,
          lines: clampLines(options.render(columns), columns),
        };
      }
      return cached.lines;
    },
    invalidate(): void {
      cached = undefined;
    },
  };
  if (options.handleInput !== undefined) component.handleInput = options.handleInput;
  if (options.dispose !== undefined) component.dispose = options.dispose;
  return component;
}
