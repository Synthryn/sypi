import { Intro, type IntroOptions, type MotionLevel } from "../../../core/tui/index.ts";

export type MotionSchedule = (periodMs: number, callback: () => void) => () => void;

function scheduleInterval(periodMs: number, callback: () => void): () => void {
  let stopped = false;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const tick = (): void => {
    if (stopped) return;
    // Arm the next tick before repainting so a host-side render failure cannot
    // silently turn a live surface into a one-shot animation.
    timeout = setTimeout(tick, periodMs);
    callback();
  };
  timeout = setTimeout(tick, periodMs);
  return () => {
    stopped = true;
    if (timeout !== undefined) clearTimeout(timeout);
  };
}

export interface FirstTimeSetupMotionOptions {
  readonly level: MotionLevel;
  readonly now: () => number;
  readonly schedule?: MotionSchedule;
  readonly foreground: IntroOptions["foreground"];
  readonly onRequestRender?: () => void;
}

export class FirstTimeSetupMotion {
  readonly intro: Intro;

  private readonly schedule: MotionSchedule;
  private readonly onRequestRender: (() => void) | undefined;
  private stopMotion: (() => void) | undefined;
  private disposed = false;

  constructor(options: FirstTimeSetupMotionOptions) {
    this.schedule = options.schedule ?? scheduleInterval;
    this.onRequestRender = options.onRequestRender;
    this.intro = new Intro({
      level: options.level,
      foreground: options.foreground,
      now: options.now,
    });
  }

  start(): void {
    this.intro.start();
    this.scheduleMotion(this.intro.periodMs, () => this.intro.done);
  }

  enterScene(isIntro: boolean): void {
    if (isIntro) {
      this.scheduleMotion(this.intro.periodMs, () => this.intro.done);
      return;
    }
    this.stop();
  }

  settleIntro(): void {
    this.intro.settle();
    this.stop();
  }

  animationFrame(): number | undefined {
    return this.intro.periodMs === 0 ? undefined : this.intro.animationFrame();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
  }

  private scheduleMotion(periodMs: number, isComplete: () => boolean): void {
    this.stop();
    if (periodMs <= 0) return;
    this.stopMotion = this.schedule(periodMs, () => {
      if (this.disposed) return;
      if (isComplete()) this.stop();
      this.onRequestRender?.();
    });
  }

  private stop(): void {
    const stop = this.stopMotion;
    this.stopMotion = undefined;
    stop?.();
  }
}
