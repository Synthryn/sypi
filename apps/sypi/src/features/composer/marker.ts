/** The mark in front of a prompt for `composer.marker`; empty when it is `none`. ASCII mode has no chevron or elbow glyph. */
export function promptMarker(
  marker: "chevron" | "elbow" | "none",
  ascii: boolean,
  /** Zen draws the light chevron, Minimal the heavy one. */
  light = false,
): string {
  if (marker === "none") return "";
  if (ascii) return ">";
  return marker === "elbow" ? "\u2514" : light ? "\u203a" : "\u276f";
}
