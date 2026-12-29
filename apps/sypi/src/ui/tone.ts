/** `error` and `danger` are aliases; so are `muted` and `neutral` except for their background tints. */
export type Tone =
  | "accent"
  | "success"
  | "warning"
  | "error"
  | "danger"
  | "info"
  | "muted"
  | "neutral";

export const TONE_TEXT: Readonly<Record<Tone, string>> = {
  accent: "text-primary",
  success: "text-success",
  warning: "text-warning",
  error: "text-danger",
  danger: "text-danger",
  info: "text-info",
  muted: "text-subtle",
  neutral: "text-subtle",
};

export const TONE_FILL: Readonly<Record<Tone, string>> = {
  accent: "bg-primary",
  success: "bg-success",
  warning: "bg-warning",
  error: "bg-danger",
  danger: "bg-danger",
  info: "bg-info",
  muted: "bg-subtle",
  neutral: "bg-subtle",
};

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

export const TONE_RING: Readonly<Record<Tone, string>> = {
  accent: "ring-primary",
  success: "ring-success",
  warning: "ring-warning",
  error: "ring-danger",
  danger: "ring-danger",
  info: "ring-info",
  muted: "ring-hair",
  neutral: "ring-hair",
};

export const TONE_CHIP: Readonly<Record<Tone, string>> = {
  neutral: "bg-raised text-subtle",
  muted: "bg-mist text-subtle",
  accent: "bg-primary text-on-accent",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
  error: "bg-danger-soft text-danger",
  info: "bg-info-soft text-info",
};

export const isMutedTone = (tone: Tone): boolean => tone === "muted" || tone === "neutral";
export const isDangerTone = (tone: Tone): boolean => tone === "danger" || tone === "error";
