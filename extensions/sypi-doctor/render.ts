/**
 * sypi-doctor/render — turns a {@link DoctorReport} into the plain-text block
 * `/doctor` shows via `ctx.ui.notify`.
 * Status icons are Nerd Font glyphs written as `\u` escapes so the glyph-policy
 * gate (which bans literal pictographs) stays green.
 */
import type { DoctorReport, Health } from "./probes.ts";

export const GLYPH: Record<Health, string> = {
  ok: "\u{f00c}",
  warn: "\u{f071}",
  fail: "\u{f00d}",
};

/**
 * Render a report as a glyph-prefixed block. Healthy probes are folded into
 * four scan groups, preserving runtime facts without flooding a clean report;
 * warn/fail probes keep their full title + detail lines.
 */
export function renderReport(report: DoctorReport): string {
  const lines: string[] = [
    `${GLYPH[report.overall]} sypi doctor — ${report.overall.toUpperCase()}`,
  ];
  for (const probe of report.probes) {
    if (probe.health === "ok") continue;
    lines.push(`${GLYPH[probe.health]} ${probe.title}: ${probe.summary}`);
    for (const detail of probe.detail) lines.push(`    ${detail}`);
  }
  const groups: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["runtime", ["runtime", "profiles", "config", "sandbox"]],
    ["capabilities", ["extensions", "roster", "rtk", "mcp"]],
    ["providers", ["auth", "cheap-query", "cheap-failures"]],
    ["workspace", ["gate", "scratch", "codegraph"]],
  ];
  for (const [label, ids] of groups) {
    const summaries = report.probes
      .filter((probe) => probe.health === "ok" && ids.includes(probe.id))
      .map((probe) => probe.summary);
    if (summaries.length > 0) lines.push(`${GLYPH.ok} ${label}: ${summaries.join(" · ")}`);
  }
  return lines.join("\n");
}
