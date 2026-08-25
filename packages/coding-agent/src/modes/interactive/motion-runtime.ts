import { motionPeriod, type MotionLevel, type MotionSpec } from "../../core/tui/motion.ts";

export const STATUS_MOTION: MotionSpec = {
  id: "interactive.status",
  intensity: "essential",
  surface: "live",
  periodMs: 80,
  durationMs: "sustained",
  reason: "working status shows live work without changing its meaning",
  still: "working",
};

export const LOADER_MOTION: MotionSpec = {
  id: "interactive.loader",
  intensity: "essential",
  surface: "live",
  periodMs: 80,
  durationMs: "sustained",
  reason: "live loaders show active work without changing their final label",
  still: "loading",
};

export const RELOAD_MOTION: MotionSpec = {
  id: "interactive.reload",
  intensity: "essential",
  surface: "live",
  periodMs: 80,
  durationMs: "sustained",
  reason: "reload progress distinguishes active resource replacement from an idle composer",
  still: "reloading",
};

export const RETRY_COUNTDOWN_MOTION: MotionSpec = {
  id: "interactive.retry-countdown",
  intensity: "essential",
  surface: "live",
  periodMs: 1000,
  durationMs: "sustained",
  reason: "retry status reports remaining wait while preserving cancellation",
  still: "retry pending",
};

type Timer = ReturnType<typeof setTimeout>;

export interface MotionScheduler {
  setInterval(callback: () => void, periodMs: number): Timer;
  clearInterval(timer: Timer): void;
  setTimeout(callback: () => void, delayMs: number): Timer;
  clearTimeout(timer: Timer): void;
  now(): number;
}

interface LoaderMotion {
  readonly periodMs: number;
  readonly scheduler: Pick<MotionScheduler, "setInterval" | "clearInterval">;
}

const systemScheduler: MotionScheduler = {
  setInterval: (callback, periodMs) => setInterval(callback, periodMs),
  clearInterval: (timer) => clearInterval(timer),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (timer) => clearTimeout(timer),
  now: () => Date.now(),
};

export interface MotionLease {
  stop(): void;
}

class ScheduledMotion implements MotionLease {
  private timer: Timer | undefined;
  private readonly clear: (timer: Timer) => void;

  constructor(
    clear: (timer: Timer) => void,
    start: (callback: () => void) => Timer,
    callback: () => void,
  ) {
    this.clear = clear;
    this.timer = start(() => {
      if (this.timer !== undefined) callback();
    });
  }

  stop(): void {
    if (this.timer === undefined) return;
    this.clear(this.timer);
    this.timer = undefined;
  }
}

/** Owns package UI repaint cadence while leaving operational timers independent. */
export class MotionRuntime {
  readonly level: MotionLevel;
  private readonly scheduler: MotionScheduler;

  constructor(level: MotionLevel, scheduler: MotionScheduler = systemScheduler) {
    this.level = level;
    this.scheduler = scheduler;
  }

  loader(spec: MotionSpec): LoaderMotion {
    return {
      periodMs: motionPeriod(spec, this.level),
      scheduler: this.scheduler,
    };
  }

  repeat(spec: MotionSpec, repaint: () => void): MotionLease {
    const periodMs = motionPeriod(spec, this.level);
    if (periodMs === 0) return { stop: () => {} };
    return new ScheduledMotion(
      (timer) => this.scheduler.clearInterval(timer),
      (callback) => this.scheduler.setInterval(callback, periodMs),
      repaint,
    );
  }

  after(delayMs: number, callback: () => void): MotionLease {
    return new ScheduledMotion(
      (timer) => this.scheduler.clearTimeout(timer),
      (handler) => this.scheduler.setTimeout(handler, delayMs),
      callback,
    );
  }

  now(): number {
    return this.scheduler.now();
  }
}
