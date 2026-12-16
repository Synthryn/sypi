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
  // Inset (canvas) so a chip never melts into the raised composer above the bar, in dark or light.
  neutral: "bg-canvas text-ink",
  accent: "bg-canvas text-accent",
  info: "bg-info-soft text-info",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
};
