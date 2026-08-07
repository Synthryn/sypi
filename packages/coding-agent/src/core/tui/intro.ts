import type { Foreground } from "./span.ts";
import { clampLines } from "./width.ts";
import { motionFrame, motionPeriod, ONBOARDING_MOTION, type MotionLevel } from "./motion.ts";

const WORDMARK = Array.from(ONBOARDING_MOTION.still);
const FRAME_COUNT = Math.floor(
  (typeof ONBOARDING_MOTION.durationMs === "number" ? ONBOARDING_MOTION.durationMs : 0) /
    ONBOARDING_MOTION.periodMs,
);

export interface IntroOptions {
  readonly level: MotionLevel;
  readonly foreground: Foreground;
  readonly now?: () => number;
}

export class Intro {
  private readonly options: IntroOptions;
  private readonly now: () => number;
  private startedAt: number | undefined;
  private settled: boolean;

  constructor(options: IntroOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.settled = motionPeriod(ONBOARDING_MOTION, options.level) === 0;
  }

  start(): void {
    if (this.startedAt === undefined) this.startedAt = this.now();
  }

  settle(): void {
    this.settled = true;
  }

  get done(): boolean {
    return this.frame >= FRAME_COUNT - 1;
  }

  get periodMs(): number {
    return this.settled ? 0 : motionPeriod(ONBOARDING_MOTION, this.options.level);
  }

  stateKey(): string {
    return String(this.frame);
  }

  render(width: number): string[] {
    const frame = this.frame;
    const visible = Math.max(1, Math.ceil(((frame + 1) / FRAME_COUNT) * WORDMARK.length));
    const wordmark = WORDMARK.map((character, index) => (index < visible ? character : " ")).join(
      "",
    );
    const ruleWidth = Math.max(1, Math.round(((frame + 1) / FRAME_COUNT) * WORDMARK.length));
    const rule = "-".repeat(ruleWidth);
    return clampLines(
      [this.options.foreground("accent", wordmark), this.options.foreground("dim", rule)],
      width,
    );
  }

  private get frame(): number {
    if (this.settled || this.startedAt === undefined) return FRAME_COUNT - 1;
    return motionFrame(ONBOARDING_MOTION, this.now() - this.startedAt, FRAME_COUNT);
  }
}
