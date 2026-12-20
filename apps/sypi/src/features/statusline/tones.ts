import type { SegmentTone } from "./layout.ts";

/** Segments drawn in the bar's quiet colour when they carry no tone; the rest are full-strength text, as in the web mockup. */
export const QUIET_SEGMENTS: ReadonlySet<string> = new Set([
  "host",
  "theme",
  "version",
  "versions",
  "load",
  "clock",
  "battery",
  "privacy",
  "profile",
]);

/** The theme colours of a tone: text on the bar, and a soft fill for a chip. */
export const TEXT: Readonly<Record<SegmentTone, string>> = {
  neutral: "",
  accent: "text-accent",
  info: "text-info",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
};
export const FILL: Readonly<Record<SegmentTone, string>> = {
  // Raised on the surface bar, as the mock draws its chips.
  neutral: "bg-raised text-ink",
  accent: "bg-raised text-accent",
  info: "bg-info-soft text-info",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
};
