/**
 * Semantic tone vocabulary shared across the SyPi UI kit.
 * Accepts both `"error"`/`"danger"` and `"muted"`/`"neutral"` aliases so callers
 * using either naming convention resolve to the same theme tokens.
 */
export type Tone =
  | "accent"
  | "success"
  | "warning"
  | "error"
  | "danger"
  | "info"
  | "muted"
  | "neutral";

/** Foreground text colour token per tone. */
export const TONE_TEXT: Readonly<Record<Tone, string>> = {
  accent: "text-accent",
  success: "text-success",
  warning: "text-warning",
  error: "text-danger",
  danger: "text-danger",
  info: "text-info",
  muted: "text-subtle",
  neutral: "text-subtle",
};

/** Solid fill token per tone (dots, bars, active marks). */
export const TONE_FILL: Readonly<Record<Tone, string>> = {
  accent: "bg-accent",
  success: "bg-success",
  warning: "bg-warning",
  error: "bg-danger",
  danger: "bg-danger",
  info: "bg-info",
  muted: "bg-subtle",
  neutral: "bg-subtle",
};

/** Soft tinted background token per tone that keeps `TONE_TEXT` legible. */
export const TONE_SOFT: Readonly<Record<Tone, string>> = {
  accent: "bg-selected",
  success: "bg-success-soft",
  warning: "bg-warning-soft",
  error: "bg-danger-soft",
  danger: "bg-danger-soft",
  info: "bg-info-soft",
  muted: "bg-mist",
  neutral: "bg-raised",
};

/** Hairline ring token per tone: the outline sits inside the box, taking no layout space. */
export const TONE_RING: Readonly<Record<Tone, string>> = {
  accent: "ring-accent",
  success: "ring-success",
  warning: "ring-warning",
  error: "ring-danger",
  danger: "ring-danger",
  info: "ring-info",
  muted: "ring-hair",
  neutral: "ring-hair",
};

/** Paired fill and ink classes for chips and compact status labels. */
export const TONE_CHIP: Readonly<Record<Tone, string>> = {
  neutral: "bg-raised text-subtle",
  muted: "bg-mist text-subtle",
  accent: "bg-accent text-on-accent",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
  error: "bg-danger-soft text-danger",
  info: "bg-info-soft text-info",
};

export const isMutedTone = (tone: Tone): boolean => tone === "muted" || tone === "neutral";
export const isDangerTone = (tone: Tone): boolean => tone === "danger" || tone === "error";
