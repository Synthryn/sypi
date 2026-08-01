import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Theme } from "@synthryn/sypi-coding-agent";
import { VERSION } from "@synthryn/sypi-coding-agent";
import { clampLines, sypiHome, visibleWidth } from "./statusline-core.ts";

// ── startup header (SyPi wordmark) ───────────────────────────────────────

/** "SY" block-pixel rows, rendered in the theme foreground. */
const SY_ROWS: readonly string[] = [
  " ████  █   █ ",
  "█       █ █  ",
  " ███    █   ",
  "    █   █   ",
  "████    █   ",
];

/** "PI" block-pixel rows, rendered in the theme accent. */
const PI_ROWS: readonly string[] = [
  "████  ███",
  "█   █  █ ",
  "████   █ ",
  "█      █ ",
  "█     ███",
];

const LOGO_WIDTH = 22;

/** Rows held below a full-height start page for the footer HUD + prompt. */
const START_PAGE_RESERVE_ROWS = 3;

/** What's-loaded snapshot for the start page, built from sypi's own manifest/registry. */
export interface LoadedSummary {
  /** Extensions loaded by the host, when the host provides the count. */
  extensions?: number;
  /** Installed skills under sypi's own skills root. */
  skills: number;
  /** Active sypi profile name. */
  profile: string;
  /** Active model name. */
  model: string;
}

/** Options for the start-page header: terminal height (compact-vs-full pick) + what's-loaded summary. */
export interface LogoOptions {
  /** Terminal height in rows; when the full wordmark wouldn't fit, the compact mark is used so the logo stays visible. Never pads the viewport. */
  rows?: number;
  /** What's-loaded summary line, built from sypi's own manifest/registry. */
  summary?: LoadedSummary;
}

/** Join dot-separated segments, shedding right-to-left until the line fits
 *  `width`; the leading segment always survives (clamped if it must). */
function fitDotted(theme: Theme, parts: readonly string[], width: number): string {
  const dot = theme.fg("dim", "  ·  ");
  for (let count = parts.length; count > 1; count--) {
    const line = parts.slice(0, count).join(dot);
    if (visibleWidth(line) <= width) return line;
  }
  return clampLines([parts[0] ?? ""], width)[0] ?? "";
}

/** One-line what's-loaded summary in the wordmark's visual language (dot-separated, accent counts). */
function renderSummaryLine(theme: Theme, s: LoadedSummary, width: number): string {
  const extensionSummary =
    s.extensions === undefined
      ? []
      : [`${theme.fg("accent", String(s.extensions))} ${theme.fg("muted", "extensions")}`];
  return fitDotted(
    theme,
    [
      ...extensionSummary,
      `${theme.fg("accent", String(s.skills))} ${theme.fg("muted", "skills")}`,
      `${theme.fg("muted", "profile ")}${theme.fg("text", s.profile)}`,
      `${theme.fg("muted", "model ")}${theme.fg("text", s.model)}`,
    ],
    width,
  );
}

/** Horizontally center one line within `width` columns; clamped at 0, so a
 *  line wider than `width` falls back to left-aligned. */
function centerLine(line: string, width: number): string {
  if (line === "") return line;
  const pad = Math.max(0, Math.floor((width - visibleWidth(line)) / 2));
  return pad > 0 ? " ".repeat(pad) + line : line;
}

/** Center a multi-row block as a unit: every row gets the same left pad,
 *  derived from the widest row, so the art stays aligned. */
function centerBlock(rows: readonly string[], width: number): string[] {
  const widest = Math.max(0, ...rows.map((row) => visibleWidth(row)));
  const pad = Math.max(0, Math.floor((width - widest) / 2));
  if (pad === 0) return [...rows];
  const padding = " ".repeat(pad);
  return rows.map((row) => (row === "" ? row : padding + row));
}

/**
 * Build the SyPi startup wordmark. Falls back to a compact mark when the
 * terminal is narrower than the wordmark, or too short to fit above the fold
 * (no alt-screen, so an oversized header scrolls the logo off-screen).
 */
export function renderLogo(theme: Theme, width: number, opts?: LogoOptions): string[] {
  const version = `sypi v${VERSION}`;
  const taggedSubtitle = `${theme.fg("muted", "personal coding agent")}${theme.fg("dim", `  ·  ${version}`)}`;
  // The tagline is the first thing to go when narrow: the wordmark above
  // already says who this is, the versions are what a bug report needs.
  const subtitle = centerLine(
    visibleWidth(taggedSubtitle) <= width ? taggedSubtitle : theme.fg("dim", version),
    width,
  );
  const compactWordmark = centerBlock(
    [`${theme.fg("text", "Sy")}${theme.fg("accent", "Pi")}`],
    width,
  );
  const fullWordmark = centerBlock(
    SY_ROWS.map((sy, i) => `${theme.fg("text", sy)}${theme.fg("accent", PI_ROWS[i] ?? "")}`),
    width,
  );
  const compactBase = ["", ...compactWordmark, subtitle];
  const fullBase = ["", ...fullWordmark, "", subtitle];
  const withSummary = (base: readonly string[]): string[] =>
    opts?.summary !== undefined
      ? [...base, "", centerLine(renderSummaryLine(theme, opts.summary, width), width)]
      : [...base];
  const fullLines = withSummary(fullBase);

  // No alt-screen: the header must not be padded to fill the viewport, or a
  // viewport-tall header plus footer/prompt scrolls the logo off the top
  // before it can be seen. Terminal height only picks the compact wordmark
  // when the full block wouldn't fit; unknown height keeps the full block.
  const termRows = opts?.rows;
  const available =
    termRows !== undefined && Number.isFinite(termRows) && termRows > 0
      ? termRows - START_PAGE_RESERVE_ROWS
      : undefined;
  const tooShort = available !== undefined && available <= fullLines.length;
  const lines = width < LOGO_WIDTH || tooShort ? withSummary(compactBase) : fullLines;
  // The host terminates an over-wide session line; this is the last gate.
  return clampLines([...lines, ""], width);
}

/** Count installed sypi skills — subdirs holding a `SKILL.md` under the
 *  user skills root. Guarded: a missing dir or read error yields 0. */
export function countInstalledSkills(): number {
  try {
    const dir = join(sypiHome(), "skills");
    if (!existsSync(dir)) return 0;
    let count = 0;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(join(dir, entry.name, "SKILL.md"))) count += 1;
    }
    return count;
  } catch {
    return 0;
  }
}
