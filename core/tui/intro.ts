/**
 * sypi-core/tui/intro — the one deliberately elaborate moment, spent at first
 * run and nowhere else.
 *
 * The wordmark assembles a character at a time, each arriving dim and warming
 * to its settled hue as the next one lands, over a rule that draws outward from
 * the centre. It is registered as the single `signature` row in `motion.ts`, so
 * a second showpiece cannot be added without deleting this one.
 *
 * Two properties make it safe to be showy. The last frame is also the still
 * frame, so a user at `reduced` or `none` sees the finished wordmark
 * immediately and loses nothing. And the whole thing is a pure function of
 * elapsed time — it holds no timer and blocks no input, so a keypress during
 * the reveal is handled by whoever owns input, not queued behind an animation.
 */
import type { Fg } from "../card.ts";
import { FRAME_GLYPHS } from "./frame.ts";
import { fitLine, type LineBuilder } from "./layout.ts";
import {
  INTRO_MOTION,
  type MotionLevel,
  motionAllowed,
  motionFrame,
  motionPeriodMs,
  type MotionSurface,
} from "./motion.ts";
import { renderSpans, span, type StyledText } from "./span.ts";

/** Frames the reveal runs in — duration divided by the registered period. */
export const INTRO_FRAMES = 20;

/** Below this width the tagline drops; the wordmark and its rule never do. */
export const TAGLINE_MIN_COLUMNS = 28;

/** Hue ladder a character climbs as the head moves past it. */
const ARRIVAL: readonly ["dim", "muted", "accent"] = ["dim", "muted", "accent"];

/** Cells the head runs past the last character, so the trail finishes warming. */
const OVERRUN = ARRIVAL.length;

export interface IntroSpec {
  /** The name being introduced — the caller's, so core states no product name. */
  readonly wordmark: string;
  /** One short lowercase line under the rule, shown once the wordmark has landed. */
  readonly tagline?: string;
  readonly fg: Fg;
  readonly level: MotionLevel;
  /** Defaults to `operated`: first run is a surface the user is going through. */
  readonly surface?: MotionSurface;
}

/** The role a character wears once the head is `age` cells past it. */
function arrival(age: number): (typeof ARRIVAL)[number] | undefined {
  if (age < 0) return undefined;
  return ARRIVAL[Math.min(ARRIVAL.length - 1, age)];
}

/** The wordmark at `frame`: characters not yet reached render as blanks. */
function wordmarkAt(text: string, frame: number): StyledText {
  const chars = [...text];
  const head = Math.round((frame / Math.max(1, INTRO_FRAMES - 1)) * (chars.length + OVERRUN));
  return chars.map((char, index) => {
    const role = arrival(head - index);
    return role === undefined ? " " : span(role, char);
  });
}

/** The rule under the wordmark, grown from the centre to `width` columns. */
function ruleAt(width: number, frame: number): string {
  const full = Math.max(0, width);
  const grown = Math.round((frame / Math.max(1, INTRO_FRAMES - 1)) * full);
  if (grown <= 0) return "";
  const lead = Math.max(0, Math.floor((full - grown) / 2));
  return " ".repeat(lead) + FRAME_GLYPHS.rounded.h.repeat(Math.min(full, grown));
}

/**
 * The signature reveal. Construct one per first run, feed it a clock, and mount
 * `builder()` through `tuiComponent`; `skip()` jumps to the settled frame.
 */
export class Intro {
  private readonly options: IntroSpec;
  private readonly now: () => number;
  private readonly animates: boolean;
  private startedAt: number | undefined;
  private skipped = false;

  constructor(options: IntroSpec, now: () => number = Date.now) {
    this.options = options;
    this.now = now;
    this.animates = motionAllowed(
      options.level,
      INTRO_MOTION.intensity,
      options.surface ?? "operated",
    );
  }

  /** Begin the reveal. A level that forbids motion starts already finished. */
  start(): void {
    this.startedAt = this.now();
  }

  /** Jump to the settled frame — a key during the reveal, never a side effect. */
  skip(): void {
    this.skipped = true;
  }

  get done(): boolean {
    return this.frame() >= INTRO_FRAMES - 1;
  }

  /** Repaint interval in milliseconds, or 0 when there is nothing to schedule. */
  get periodMs(): number {
    if (this.skipped) return 0;
    return motionPeriodMs(INTRO_MOTION, this.options.level, this.options.surface ?? "operated");
  }

  /** Cheap fingerprint for a render memo: the frame is the whole state. */
  stateHash(): string {
    return String(this.frame());
  }

  builder(): LineBuilder {
    return (width) => this.render(width);
  }

  private frame(): number {
    if (!this.animates || this.skipped || this.startedAt === undefined) return INTRO_FRAMES - 1;
    return motionFrame(INTRO_MOTION, this.now() - this.startedAt, INTRO_FRAMES);
  }

  private render(width: number): string[] {
    const { fg, wordmark, tagline } = this.options;
    const frame = this.frame();
    const inner = Math.max(1, Math.floor(width));
    const block = Math.min(inner, [...wordmark].length);
    const lines = [renderSpans(wordmarkAt(wordmark, frame), fg), fg("dim", ruleAt(block, frame))];
    if (tagline !== undefined && inner >= TAGLINE_MIN_COLUMNS && this.done) {
      lines.push(fg("dim", tagline));
    }
    return lines.map((line) => fitLine(line, inner));
  }
}
