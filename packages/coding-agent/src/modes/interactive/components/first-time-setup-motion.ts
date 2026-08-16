import {
  ACTIVITY_MOTION,
  Intro,
  motionFrame,
  motionPeriod,
  ONBOARDING_SCENE_MOTION,
  type IntroOptions,
  type MotionLevel,
} from "../../../core/tui/index.ts";

export type MotionSchedule = (periodMs: number, callback: () => void) => () => void;

const SCENE_FRAME_COUNT = 4;
const GEM_FRAME_COUNT = 3;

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

  private readonly level: MotionLevel;
  private readonly schedule: MotionSchedule;
  private readonly onRequestRender: (() => void) | undefined;
  private readonly now: () => number;
  private stopIntroMotion: (() => void) | undefined;
  private stopSceneMotion: (() => void) | undefined;
  private stopActivityMotion: (() => void) | undefined;
  private sceneStartedAt: number | undefined;
  private activityStartedAt: number | undefined;
  private disposed = false;

  constructor(options: FirstTimeSetupMotionOptions) {
    this.level = options.level;
    this.schedule = options.schedule ?? scheduleInterval;
    this.onRequestRender = options.onRequestRender;
    this.now = options.now;
    this.intro = new Intro({
      level: options.level,
      foreground: options.foreground,
      now: options.now,
    });
  }

  start(): void {
    this.intro.start();
    this.stopIntroMotion?.();
    this.stopIntroMotion = this.scheduleFinite(
      this.intro.periodMs,
      () => this.intro.done,
      () => {
        this.stopIntroMotion = undefined;
      },
    );
  }

  enterScene(isIntro: boolean): void {
    if (isIntro) {
      this.sceneStartedAt = undefined;
      this.stopSceneMotion?.();
      this.stopSceneMotion = undefined;
      return;
    }
    this.stopSceneMotion?.();
    const periodMs = motionPeriod(ONBOARDING_SCENE_MOTION, this.level);
    this.sceneStartedAt = periodMs === 0 ? undefined : this.now();
    this.stopSceneMotion = this.scheduleFinite(
      periodMs,
      () => this.sceneFrame() === undefined,
      () => {
        this.stopSceneMotion = undefined;
        this.sceneStartedAt = undefined;
      },
    );
  }

  settleIntro(): void {
    this.intro.settle();
    this.stopIntroMotion?.();
    this.stopIntroMotion = undefined;
  }

  animationFrame(): number | undefined {
    return this.gemFrame();
  }

  gemFrame(): number | undefined {
    if (this.intro.periodMs === 0) return undefined;
    const frame = this.intro.animationFrame();
    return frame < GEM_FRAME_COUNT ? frame : undefined;
  }

  sceneFrame(): number | undefined {
    const startedAt = this.sceneStartedAt;
    const periodMs = motionPeriod(ONBOARDING_SCENE_MOTION, this.level);
    const durationMs = ONBOARDING_SCENE_MOTION.durationMs;
    if (startedAt === undefined || periodMs === 0) return undefined;
    if (typeof durationMs !== "number") return undefined;
    const elapsed = this.now() - startedAt;
    if (elapsed < 0 || elapsed >= durationMs) return undefined;
    return motionFrame(ONBOARDING_SCENE_MOTION, elapsed, SCENE_FRAME_COUNT);
  }

  setActivity(active: boolean): void {
    if (!active) {
      this.stopActivityMotion?.();
      this.stopActivityMotion = undefined;
      this.activityStartedAt = undefined;
      return;
    }
    if (this.activityStartedAt !== undefined) return;
    const periodMs = motionPeriod(ACTIVITY_MOTION, this.level);
    if (periodMs === 0) return;
    this.activityStartedAt = this.now();
    this.stopActivityMotion = this.schedule(periodMs, () => {
      if (!this.disposed) this.onRequestRender?.();
    });
  }

  activityFrame(): number | undefined {
    const startedAt = this.activityStartedAt;
    const periodMs = motionPeriod(ACTIVITY_MOTION, this.level);
    if (startedAt === undefined || periodMs === 0) return undefined;
    return Math.floor(Math.max(0, this.now() - startedAt) / periodMs);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopIntroMotion?.();
    this.stopSceneMotion?.();
    this.stopActivityMotion?.();
    this.stopIntroMotion = undefined;
    this.stopSceneMotion = undefined;
    this.stopActivityMotion = undefined;
  }

  private scheduleFinite(
    periodMs: number,
    isComplete: () => boolean,
    onComplete: () => void,
  ): (() => void) | undefined {
    if (periodMs <= 0) return undefined;
    let stop: (() => void) | undefined;
    stop = this.schedule(periodMs, () => {
      if (this.disposed) return;
      if (isComplete()) {
        stop?.();
        onComplete();
      }
      this.onRequestRender?.();
    });
    return () => {
      stop?.();
      stop = undefined;
    };
  }
}
