/**
 * jardopi-doctor/render — turn a {@link DoctorReport} into the plain-text block
 * `/doctor` shows via `ctx.ui.notify`. Pure and deterministic.
 *
 * Status icons are Nerd Font glyphs (the user runs an NF-patched terminal),
 * written as `\u` escapes so the glyph-policy gate — which bans emoji, dingbats,
 * and geometric shapes, but not the Nerd Font private-use area — stays green and
 * the source carries no literal pictographs. check U+F00C, warning U+F071,
 * times U+F00D (the same picks jardopi-statusline uses).
 */
import type { DoctorReport, Health } from "./probes.ts";

/** Nerd Font status glyph per health. */
export const GLYPH: Record<Health, string> = {
  ok: "\u{f00c}",
  warn: "\u{f071}",
  fail: "\u{f00d}",
};

/** Render a report as an indented, glyph-prefixed text block. */
export function renderReport(report: DoctorReport): string {
  const lines: string[] = [
    `${GLYPH[report.overall]} jardopi doctor — ${report.overall.toUpperCase()}`,
  ];
  for (const probe of report.probes) {
    lines.push(`${GLYPH[probe.health]} ${probe.title}: ${probe.summary}`);
    for (const detail of probe.detail) lines.push(`    ${detail}`);
  }
  return lines.join("\n");
}
