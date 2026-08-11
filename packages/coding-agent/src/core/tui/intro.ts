import type { Foreground } from "./span.ts";
import { clampLines } from "./width.ts";
import { motionFrame, motionPeriod, ONBOARDING_MOTION, type MotionLevel } from "./motion.ts";

const WORDMARK = Array.from(ONBOARDING_MOTION.still);
const FRAME_COUNT = Math.floor(
  (typeof ONBOARDING_MOTION.durationMs === "number" ? ONBOARDING_MOTION.durationMs : 0) /
    ONBOARDING_MOTION.periodMs,
);
const WORDMARK_HIGHLIGHT_WIDTH = 3;
const WORDMARK_HIGHLIGHT_TRAVEL = WORDMARK.length + 4;
const ATMOSPHERE_MIN_COLUMNS = 32;
const RAIN_ROWS = 2;
const SMOKE_PATTERNS = ["   ·░▒░·   ", "  ·░▒▒░·  "] as const;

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
    return `${this.frame}:${this.liveFrame}`;
  }

  /** Live phase shared by nearby onboarding art while the atmosphere runs. */
  animationFrame(): number {
    return this.liveFrame;
  }

  render(width: number, atmosphereRows = 4): string[] {
    const frame = this.frame;
    const liveFrame = this.liveFrame;
    const visible = Math.max(1, Math.ceil(((frame + 1) / FRAME_COUNT) * WORDMARK.length));
    const wordmark = this.renderWordmark(visible, liveFrame);
    const ruleWidth = Math.max(1, Math.round(((frame + 1) / FRAME_COUNT) * WORDMARK.length));
    const rule = "-".repeat(ruleWidth);
    const atmosphere = this.renderAtmosphere(width, liveFrame, atmosphereRows);
    return clampLines(
      [
        this.options.foreground("accent", wordmark),
        this.options.foreground("dim", rule),
        ...atmosphere,
      ],
      width,
    );
  }

  private renderWordmark(visible: number, liveFrame: number): string {
    const cycle = Math.max(2, (WORDMARK_HIGHLIGHT_TRAVEL - 1) * 2);
    const phase = ((liveFrame % cycle) + cycle) % cycle;
    const distance = phase <= WORDMARK_HIGHLIGHT_TRAVEL - 1 ? phase : cycle - phase;
    const start = this.settled ? -1 : distance - WORDMARK_HIGHLIGHT_WIDTH;
    let rendered = "";
    for (let index = 0; index < WORDMARK.length; index += 1) {
      const character = index < visible ? (WORDMARK[index] ?? " ") : " ";
      if (character === " ") {
        rendered += character;
      } else {
        const highlighted = index >= start && index < start + 3;
        rendered += this.options.foreground(
          highlighted ? "text" : "accent",
          highlighted && !this.settled ? character.toUpperCase() : character,
        );
      }
    }
    return rendered;
  }

  private renderAtmosphere(width: number, frame: number, atmosphereRows: number): string[] {
    if (width < ATMOSPHERE_MIN_COLUMNS || this.periodMs === 0 || atmosphereRows <= 0) return [];
    const rain = Array.from({ length: RAIN_ROWS }, (_rowValue, row) =>
      Array.from({ length: width }, (_, columnIndex) => {
        const phase = (columnIndex * 11 + frame * (5 + row) + row * 17) % 43;
        if (phase === 0) return this.options.foreground("muted", "│");
        if (phase === 1 || phase === 2) return this.options.foreground("dim", "·");
        return " ";
      }).join(""),
    );
    const smoke = SMOKE_PATTERNS.map((pattern, row) =>
      Array.from({ length: width }, (_, column) => {
        const offset =
          (column + frame * (row + 2) + Math.floor(column / 8) + row * 3) % pattern.length;
        const symbol = pattern[offset] ?? " ";
        if (symbol === " ") return symbol;
        return this.options.foreground(symbol === "▒" ? "muted" : "dim", symbol);
      }).join(""),
    );
    const lanes = [...rain, ...smoke];
    if (atmosphereRows >= lanes.length) return lanes;
    if (atmosphereRows === 1) return [lanes[lanes.length - 1] ?? ""];
    return [lanes[0] ?? "", lanes[lanes.length - 1] ?? ""].slice(0, atmosphereRows);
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
