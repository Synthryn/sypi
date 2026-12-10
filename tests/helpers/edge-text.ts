/**
 * Matches a run of screen text that is exactly `label`, allowing only the cell route's decorative
 * edges beside it: half blocks (▐ ▌ ▄ ▀) and powerline caps. SyTUI's text queries join a span up to
 * one cell away into the same phrase and drop only line glyphs (│), so a label just inside a
 * rounded surface reads as "▐ label". Remove once SyTUI's testing drops these edges itself.
 */
export function textOf(label: string): RegExp {
  const edge = "[▐▌▄▀\\u{E0B4}\\u{E0B6}]";
  const exact = label.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`^\\s*(?:${edge}\\s*)*${exact}(?:\\s*${edge})*\\s*$`, "u");
}
