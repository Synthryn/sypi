import { useEffect, useState, type ReactElement, type ReactNode } from "react";
import { useEnvironment } from "../theme/context.tsx";
import type { IconId } from "../theme/tokens.ts";
import { Icon } from "./icon.tsx";
import { Capped, LESS_ONE_CELL } from "./rounded.tsx";
import { gap } from "./space.ts";
import { isMutedTone, TONE_SOFT, TONE_TEXT, type Tone } from "./tone.ts";

export { Chip } from "./surfaces.tsx";

export interface BadgeProps {
  readonly tone?: Tone;
  readonly icon?: IconId;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}

/** Compact tinted status pill drawn with rounded ends on both pixel and cell routes. */
export function Badge({
  tone = "muted",
  icon,
  className = "",
  testId,
  children,
}: BadgeProps): ReactElement {
  const { theme } = useEnvironment();
  const ink = isMutedTone(tone) || tone === "accent" ? "text-ink" : TONE_TEXT[tone];
  const caption = theme.typography.caption.replace(/\btext-subtle\b/gu, "").trim();
  return (
    <Capped
      {...(testId === undefined ? {} : { "data-testid": testId })}
      fill={TONE_SOFT[tone]}
      radius="rounded-pill"
      pad="px-chip-x"
      capPad={LESS_ONE_CELL["px-chip-x"] ?? "px-0"}
      frame="shrink-0"
      className={`flex flex-row items-center min-w-0 max-w-full ${gap(1)} ${ink} ${caption} ${className}`}
    >
      {icon === undefined ? null : <Icon name={icon} />}
      <span className="min-w-0 truncate">{children}</span>
    </Capped>
  );
}

const PULSE_MS = 600;

export interface StatusDotProps {
  readonly tone?: Tone;
  /** Only set for active running states; stays static at idle and when reduced motion is active. */
  readonly pulse?: boolean;
  readonly label?: string;
  readonly className?: string;
  readonly testId?: string;
}

/** Semantic status dot with ASCII fallback; static at idle and under reduced motion. */
export function StatusDot({
  tone = "muted",
  pulse = false,
  label,
  className = "",
  testId,
}: StatusDotProps): ReactElement {
  const { config } = useEnvironment();
  const animate = pulse && !config.progress.reduceMotion;
  const [hollow, setHollow] = useState(false);

  useEffect(() => {
    if (!animate) {
      setHollow(false);
      return;
    }
    const timer = setInterval(() => {
      setHollow((prev) => !prev);
    }, PULSE_MS);
    return () => {
      clearInterval(timer);
    };
  }, [animate]);

  const ascii = config.appearance.ascii;
  const glyph = animate && hollow ? (ascii ? "o" : "\u25cb") : ascii ? "*" : "\u25cf";

  return (
    <span
      {...(label === undefined ? { "aria-hidden": true } : { role: "img", "aria-label": label })}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`shrink-0 ${TONE_TEXT[tone]} ${className}`}
    >
      {glyph}
    </span>
  );
}
