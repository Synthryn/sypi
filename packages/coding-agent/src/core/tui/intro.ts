import type { Foreground } from "./span.ts";
import { clampLines } from "./width.ts";
import { motionFrame, motionPeriod, ONBOARDING_MOTION, type MotionLevel } from "./motion.ts";

const WORDMARK = Array.from(ONBOARDING_MOTION.still);
const FRAME_COUNT = Math.floor(
  (typeof ONBOARDING_MOTION.durationMs === "number" ? ONBOARDING_MOTION.durationMs : 0) /
    ONBOARDING_MOTION.periodMs,
);
const WORDMARK_HIGHLIGHT_WIDTH = 1;
const WORDMARK_HIGHLIGHT_TRAVEL = WORDMARK.length + 4;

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
    return this.settled || this.done ? 0 : motionPeriod(ONBOARDING_MOTION, this.options.level);
  }

  stateKey(): string {
    return `${this.frame}:${this.liveFrame}`;
  }

  animationFrame(): number {
    return this.liveFrame;
  }

  render(width: number): string[] {
    const frame = this.frame;
    const settled = this.settled || this.done;
    const liveFrame = settled ? 0 : this.liveFrame;
    const visible = Math.max(1, Math.ceil(((frame + 1) / FRAME_COUNT) * WORDMARK.length));
    const wordmark = this.renderWordmark(visible, liveFrame, settled);
    const ruleWidth = Math.max(1, Math.round(((frame + 1) / FRAME_COUNT) * WORDMARK.length));
    const rule = "-".repeat(ruleWidth);
    return clampLines(
      [this.options.foreground("accent", wordmark), this.options.foreground("dim", rule)],
      width,
    );
  }

  private renderWordmark(visible: number, liveFrame: number, settled: boolean): string {
    const cycle = Math.max(2, (WORDMARK_HIGHLIGHT_TRAVEL - 1) * 2);
    const phase = ((liveFrame % cycle) + cycle) % cycle;
    const distance = phase <= WORDMARK_HIGHLIGHT_TRAVEL - 1 ? phase : cycle - phase;
    const start = settled ? -1 : distance - WORDMARK_HIGHLIGHT_WIDTH;
    let rendered = "";
    for (let index = 0; index < WORDMARK.length; index += 1) {
      const character = index < visible ? (WORDMARK[index] ?? " ") : " ";
      if (character === " ") {
        rendered += character;
      } else {
        const highlighted = index >= start && index < start + WORDMARK_HIGHLIGHT_WIDTH;
        rendered += this.options.foreground(highlighted ? "text" : "accent", character);
      }
    }
    return rendered;
  }

  private get frame(): number {
    if (this.settled || this.startedAt === undefined) return FRAME_COUNT - 1;
    return motionFrame(ONBOARDING_MOTION, this.now() - this.startedAt, FRAME_COUNT);
  }

  private get liveFrame(): number {
    if (this.settled || this.startedAt === undefined) return 0;
    return Math.floor(Math.max(0, this.now() - this.startedAt) / ONBOARDING_MOTION.periodMs);
  }
}
