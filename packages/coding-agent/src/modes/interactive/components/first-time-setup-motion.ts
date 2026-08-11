import {
  Intro,
  motionPeriod,
  ONBOARDING_MOTION,
  type IntroOptions,
  type MotionLevel,
} from "../../../core/tui/index.ts";

export type MotionSchedule = (periodMs: number, callback: () => void) => () => void;

const TITLE_HIGHLIGHT_WIDTH = 2;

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

export function renderSweep(
  text: string,
  frame: number | undefined,
  base: (value: string) => string,
  highlight: (value: string) => string,
): string {
  if (frame === undefined) return base(text);
  const characters = Array.from(text);
  if (characters.length === 0) return base(text);
  const travel = characters.length + TITLE_HIGHLIGHT_WIDTH + 4;
  const cycle = Math.max(2, (travel - 1) * 2);
  const phase = ((frame % cycle) + cycle) % cycle;
  const distance = phase <= travel - 1 ? phase : cycle - phase;
  const start = distance - TITLE_HIGHLIGHT_WIDTH;
  let rendered = "";
  let index = 0;
  while (index < characters.length) {
    const highlighted = index >= start && index < start + TITLE_HIGHLIGHT_WIDTH;
    let end = index + 1;
    while (
      end < characters.length &&
      (end >= start && end < start + TITLE_HIGHLIGHT_WIDTH) === highlighted
    ) {
      end += 1;
    }
    const chunk = characters.slice(index, end).join("");
    rendered += highlighted ? highlight(chunk) : base(chunk);
    index = end;
  }
  return rendered;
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
  private readonly now: () => number;
  private readonly schedule: MotionSchedule;
  private readonly onRequestRender: (() => void) | undefined;
  private stopMotion: (() => void) | undefined;
  private sceneStartedAt: number | undefined;
  private disposed = false;

  constructor(options: FirstTimeSetupMotionOptions) {
    this.level = options.level;
    this.now = options.now;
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
    this.scheduleMotion(this.intro.periodMs, () => false);
  }

  enterScene(isIntro: boolean): void {
    this.sceneStartedAt = isIntro ? undefined : this.now();
    if (isIntro) {
      this.scheduleMotion(this.intro.periodMs, () => false);
    } else {
      // Choice-scene titles are ambient accents, so keep the two-character
      // sweep alive until the scene changes or the component is disposed.
      this.scheduleMotion(motionPeriod(ONBOARDING_MOTION, this.level), () => false);
    }
  }

  settleIntro(): void {
    this.intro.settle();
    this.stop();
  }

  frame(): number | undefined {
    const startedAt = this.sceneStartedAt;
    if (startedAt === undefined || motionPeriod(ONBOARDING_MOTION, this.level) === 0) {
      return undefined;
    }
    const elapsed = this.now() - startedAt;
    if (elapsed < 0) return undefined;
    return Math.floor(elapsed / motionPeriod(ONBOARDING_MOTION, this.level));
  }

  animationFrame(): number | undefined {
    if (this.sceneStartedAt === undefined) {
      return this.intro.periodMs === 0 ? undefined : this.intro.animationFrame();
    }
    return this.frame();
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
