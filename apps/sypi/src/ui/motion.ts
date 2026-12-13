import { useEffect, useRef, useState } from "react";
import type { SypiConfig } from "../config/schema.ts";
import { onFrame } from "../state/frame.ts";
import { useEnvironment } from "../theme/context.tsx";
import type { Theme } from "../theme/tokens.ts";

/** Ease-out enters, ease-in leaves, ease-in-out moves, spring is a small bounce. */
export type Curve = "out" | "in" | "in-out" | "spring";
export type Duration = "micro" | "standard" | "large";

const clamp = (t: number): number => Math.min(1, Math.max(0, t));

/** The share (0-1, a spring overshoots a little) of a move that is `t` (0-1) of the way through. */
export function curve(kind: Curve, t: number): number {
  const x = clamp(t);
  switch (kind) {
    case "in":
      return x * x * x;
    case "in-out":
      return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
    case "spring": {
      const c = 0.9;
      return 1 + (c + 1) * (x - 1) ** 3 + c * (x - 1) ** 2;
    }
    default:
      return 1 - (1 - x) ** 3;
  }
}

/** `ms` of motion times the motion length (`ui.motionScale`); 0 when motion is reduced. */
export function scaledMs(config: SypiConfig, ms: number): number {
  if (config.progress.reduceMotion) return 0;
  return Math.round((ms * config.ui.motionScale) / 100);
}

/** Milliseconds a transition of this size takes: the theme's duration, scaled as `scaledMs`. */
export const durationMs = (theme: Theme, config: SypiConfig, size: Duration): number =>
  scaledMs(config, theme.motion[size]);

/** `from` to `to` at progress `p` (0-1), as a whole number of cells. */
export const lerpCells = (from: number, to: number, p: number): number =>
  Math.round(from + (to - from) * p);

/**
 * `value` moving to `target` over `ms`, one step per client frame (see `state/frame.ts`): nothing is
 * scheduled while it rests, and 0 ms jumps at once. Starting from `from` plays the transition when
 * the view first draws.
 */
export function useTransition(target: number, ms: number, kind: Curve = "out", from?: number) {
  const [value, setValue] = useState(from ?? target);
  const at = useRef(value);
  useEffect(() => {
    if (ms <= 0 || at.current === target) {
      at.current = target;
      setValue(target);
      return undefined;
    }
    const origin = at.current;
    const start = performance.now();
    let cancel = (): void => undefined;
    const step = (): void => {
      const t = (performance.now() - start) / ms;
      at.current = t >= 1 ? target : origin + (target - origin) * curve(kind, t);
      setValue(at.current);
      if (t < 1) cancel = onFrame(step);
    };
    cancel = onFrame(step);
    return () => cancel();
  }, [target, ms, kind]);
  return value;
}

/** A transition sized by the theme and the settings: `target` moves with the `size` duration. */
export function useMotion(target: number, size: Duration, kind: Curve = "out", from?: number) {
  const { theme, config } = useEnvironment();
  return useTransition(target, durationMs(theme, config, size), kind, from);
}
