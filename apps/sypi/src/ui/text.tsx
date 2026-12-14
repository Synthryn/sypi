import type { ReactElement, ReactNode } from "react";
import { Heading as SytuiHeading } from "sytui";
import { useEnvironment } from "../theme/context.tsx";
import type { Typography } from "../theme/tokens.ts";
import { TONE_TEXT, type Tone } from "./tone.ts";

export type TextSize = "xs" | "sm" | "base" | "md" | "lg" | "xl";
export type TextWeight = "regular" | "medium" | "strong";

export interface TextProps {
  readonly tone?: Tone;
  readonly size?: TextSize;
  readonly weight?: TextWeight;
  readonly mono?: boolean;
  /** Keep text on one line with an ellipsis when constrained. */
  readonly truncate?: boolean;
  /** Render inside a block container instead of inline. */
  readonly block?: boolean;
  /** Fill free space inside a flex row/stack and allow shrinking. */
  readonly grow?: boolean;
  /** Fixed width in terminal cells (`ch`), staying on one line. */
  readonly cols?: number;
  readonly align?: "start" | "end";
  readonly className?: string;
  readonly testId?: string;
  readonly children?: ReactNode;
}

function sizeClass(typography: Typography, size: TextSize | undefined, hasTone: boolean): string {
  switch (size) {
    case "xs":
      return hasTone
        ? typography.caption.replace(/\btext-subtle\b/gu, "").trim()
        : typography.caption;
    case "sm":
      return typography.chrome;
    case "md":
      return typography.body;
    case "lg":
      return typography.headline;
    case "xl":
      return typography.title;
    case "base":
    default:
      return typography.body;
  }
}

function weightClass(typography: Typography, weight: TextWeight): string {
  switch (weight) {
    case "strong":
      return typography.strong;
    case "medium":
      return "font-medium";
    case "regular":
    default:
      return "";
  }
}

/** Intent-driven text mapped onto the active theme's typography and tone tokens. */
export function Text({
  tone,
  size,
  weight = "regular",
  mono = false,
  truncate = false,
  block = false,
  grow = false,
  cols,
  align,
  className = "",
  testId,
  children,
}: TextProps): ReactElement {
  const { theme } = useEnvironment();
  const classes = [
    grow ? "min-w-0 flex-1" : "",
    cols !== undefined ? "shrink-0 truncate" : "",
    align === "end" ? "text-right" : "",
    sizeClass(theme.typography, size, tone !== undefined),
    weightClass(theme.typography, weight),
    tone === undefined ? (size === "xs" ? "" : "text-ink") : TONE_TEXT[tone],
    mono ? theme.typography.mono : "",
    truncate ? "truncate" : "",
    className,
  ]
    .filter((token) => token !== "")
    .join(" ");
  const props = {
    className: classes,
    ...(cols === undefined ? {} : { style: { width: `${cols}ch` } }),
    ...(testId === undefined ? {} : { "data-testid": testId }),
  };
  return block ? <div {...props}>{children}</div> : <span {...props}>{children}</span>;
}

/** Monospace text for paths, identifiers, commands, and tabular values. */
export function Mono(props: Omit<TextProps, "mono">): ReactElement {
  return <Text size="sm" {...props} mono />;
}

/** Secondary / muted text. */
export function Muted({ tone = "muted", ...props }: TextProps): ReactElement {
  return <Text {...props} tone={tone} />;
}

/** Small caption heading introducing a block of controls or details. */
export function Caption({
  className = "",
  testId,
  children,
}: {
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`${theme.typography.caption} font-medium text-subtle ${className}`}
    >
      {children}
    </div>
  );
}

export interface HeadingProps {
  readonly level?: 1 | 2 | 3 | 4 | 5 | 6;
  readonly size?: TextSize;
  readonly tone?: Tone;
  readonly truncate?: boolean;
  readonly className?: string;
  readonly testId?: string;
  readonly children: ReactNode;
}

/** Page and section headings built on SyTUI's accessible `Heading`. */
export function Heading({
  level = 2,
  size,
  tone,
  truncate = false,
  className = "",
  testId,
  children,
}: HeadingProps): ReactElement {
  const { theme } = useEnvironment();
  const resolvedSize: TextSize = size ?? (level === 1 ? "xl" : level === 2 ? "lg" : "base");
  const classes = [
    "min-w-0",
    sizeClass(theme.typography, resolvedSize, true),
    theme.typography.strong,
    tone === undefined ? "text-ink" : TONE_TEXT[tone],
    truncate ? "truncate" : "",
    className,
  ]
    .filter((token) => token !== "")
    .join(" ");
  return (
    <SytuiHeading
      level={level}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={() => classes}
    >
      {children}
    </SytuiHeading>
  );
}
