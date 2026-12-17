/** The mark in front of a prompt for `composer.marker`; empty when it is `none`. ASCII mode has no chevron or elbow glyph. */
export function promptMarker(marker: "chevron" | "elbow" | "none", ascii: boolean): string {
  if (marker === "none") return "";
  if (ascii) return ">";
  return marker === "elbow" ? "\u2514" : "\u276f";
}
