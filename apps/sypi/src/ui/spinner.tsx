import { useEffect, useState, type ReactElement } from "react";
import { BarTrack, ProgressBar as SytuiProgressBar } from "sytui";
import { useGraphics } from "../shell/graphics.tsx";
import { useEnvironment } from "../theme/context.tsx";
import { gap } from "./space.ts";
import { TONE_FILL, TONE_TEXT, type Tone } from "./tone.ts";

const UNICODE_FRAMES = [
  "\u280b",
  "\u2819",
  "\u2839",
  "\u2838",
  "\u283c",
  "\u2834",
  "\u2826",
  "\u2827",
  "\u2807",
  "\u280f",
] as const;

const ASCII_FRAMES = ["|", "/", "-", "\\"] as const;
const FRAME_MS = 80;

export interface SpinnerProps {
  readonly tone?: Tone;
  readonly label?: string;
  /** Freeze animation without unmounting; also freezes automatically under reduced motion. */
  readonly paused?: boolean;
  readonly className?: string;
  readonly testId?: string;
}

/** Braille spinner (ASCII `|/-\\` fallback) that freezes under reduced motion or when paused. */
export function Spinner({
  tone = "muted",
  label = "Loading",
  paused = false,
  className = "",
  testId,
}: SpinnerProps): ReactElement {
  const { config, theme } = useEnvironment();
  const frames = config.appearance.ascii ? ASCII_FRAMES : UNICODE_FRAMES;
  const active = !paused && !config.progress.reduceMotion;
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      setIndex((prev) => (prev + 1) % frames.length);
    }, FRAME_MS);
    return () => {
      clearInterval(timer);
    };
  }, [active, frames.length]);

  const glyph = frames[active ? index % frames.length : 0] ?? frames[0];

  return (
    <span
      role="status"
      aria-label={label}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`shrink-0 ${theme.typography.mono} ${TONE_TEXT[tone]} ${className}`}
    >
      {glyph}
    </span>
  );
}

export interface ProgressBarProps {
  /** Progress value in `[minValue, maxValue]`; omit for an indeterminate bar. */
  readonly value?: number;
  readonly minValue?: number;
  readonly maxValue?: number;
  readonly tone?: Tone;
  readonly size?: "sm" | "md";
  /** Track width in terminal cells (default 20, or 10 for `size="sm"`). */
  readonly width?: number;
  readonly label?: string;
  readonly showValue?: boolean;
  readonly className?: string;
  readonly testId?: string;
}

/** Cell-accurate progress bar built on SyTUI's `ProgressBar` and `BarTrack`. */
export function ProgressBar({
  value,
  minValue = 0,
  maxValue = 100,
  tone = "accent",
  size = "md",
  width,
  label = "Progress",
  showValue = false,
  className = "",
  testId,
}: ProgressBarProps): ReactElement {
  const { config, theme } = useEnvironment();
  const barWidth = width ?? (size === "sm" ? 10 : 20);
  const glyphs = config.appearance.ascii ? "ascii" : "block";
  const pixels = useGraphics();
  const isIndeterminate = value === undefined;

  return (
    <SytuiProgressBar
      aria-label={label}
      {...(value === undefined ? {} : { value })}
      minValue={minValue}
      maxValue={maxValue}
      isIndeterminate={isIndeterminate}
      barWidth={barWidth}
      glyphs={glyphs}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={({ defaultClassName }) =>
        `${defaultClassName ?? ""} flex flex-row items-center ${gap(1)} ${className}`
      }
    >
      {({ valueText }) => (
        <>
          {/* Pixels paint the rail and fill as backgrounds; cells draw the fill's blocks as ink on the rail. */}
          <BarTrack
            className={pixels ? "bg-subtle-low" : "bg-subtle-low text-subtle-low"}
            fillClassName={pixels ? TONE_FILL[tone] : `${TONE_TEXT[tone]} bg-subtle-low`}
          />
          {showValue && !isIndeterminate ? (
            <span className={`shrink-0 ${theme.typography.caption}`}>{valueText}</span>
          ) : null}
        </>
      )}
    </SytuiProgressBar>
  );
}
