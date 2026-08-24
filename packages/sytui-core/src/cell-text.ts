import { buildRawClusters } from "./unicode-grapheme.ts";
import { decodeInput } from "./unicode-input.ts";
import { getUnicodeProfile } from "./unicode-profile.ts";
import { materializeCluster } from "./unicode-segmentation.ts";
import type { RawCluster, UnicodeProfile, UnicodeProfileId } from "./unicode-types.ts";

/** Options shared by cell measurement and text layout helpers. */
export interface CellTextOptions {
  /** Unicode profile used for ambiguous and East Asian cell widths. */
  readonly profile?: UnicodeProfileId | UnicodeProfile;
}

/**
 * Returns the maximum terminal-cell width of a string's logical lines.
 *
 * Measurement is performed on the same grapheme clusters and profile-aware
 * widths used by the renderer, so combining marks, ZWJ sequences, Indic
 * conjuncts, and CJK characters remain atomic.
 */
export function cellWidth(value: string, options?: CellTextOptions): number {
  const profile = resolveProfile(options?.profile);
  let column = 0;
  let maximum = 0;
  for (const raw of rawClusters(value, profile)) {
    const cluster = materializeCluster(raw, profile, column);
    if (raw.kind === "hard-break") {
      maximum = Math.max(maximum, column);
      column = 0;
      continue;
    }
    column += cluster.width;
  }
  return Math.max(maximum, column);
}

/**
 * Truncates by grapheme boundaries while retaining the historical UTF-16
 * source-unit limit used by catalogue labels and messages.
 */
export function truncateGraphemes(value: string, maximum: number): string {
  if (!Number.isSafeInteger(maximum) || maximum <= 0 || value.length === 0) return "";
  if (value.length <= maximum) return value;
  const profile = getUnicodeProfile();
  let result = "";
  for (const raw of rawClusters(value, profile)) {
    if (raw.sourceEnd > maximum) break;
    result += sourceText(raw);
  }
  return result;
}

/**
 * Truncates a single-line value to a terminal-cell budget. The default marker
 * is intentionally three ASCII cells to preserve the catalogue's existing
 * `...` affordance. A grapheme that cannot fit is omitted rather than split.
 */
export function truncateToCells(
  value: string,
  columns: number,
  marker = "...",
  options?: CellTextOptions,
): string {
  const limit = safeColumns(columns);
  if (limit === 0 || value.length === 0) return "";
  const profile = resolveProfile(options?.profile);
  if (cellWidth(value, { profile }) <= limit) return value;

  const markerWidth = cellWidth(marker, { profile });
  if (markerWidth === 0 || markerWidth > limit) return prefixToCells(value, limit, profile);
  const prefixBudget = limit - markerWidth;
  return `${prefixToCells(value, prefixBudget, profile)}${marker}`;
}

/**
 * Wraps text without splitting grapheme clusters or emitting a line wider than
 * `columns`. Long words are continued on following lines; a cluster wider than
 * the viewport becomes the renderer's one-cell replacement glyph.
 */
export function wrapToCells(value: string, columns: number, options?: CellTextOptions): string {
  const limit = safeColumns(columns);
  if (limit === 0 || value.length === 0) return "";
  const profile = resolveProfile(options?.profile);
  if (cellWidth(value, { profile }) <= limit) return value;
  const paragraphs = value.split(/\r\n|\r|\n/u);
  const lines: string[] = [];
  for (const paragraph of paragraphs) {
    const words = paragraph.split(" ");
    let line = "";
    let lineWidth = 0;
    for (const word of words) {
      if (word.length === 0) continue;
      const chunks = wrapWord(word, limit, profile);
      const first = chunks[0] ?? "";
      if (chunks.length > 1) {
        if (line.length > 0) {
          lines.push(line);
          line = "";
          lineWidth = 0;
        }
        for (let index = 0; index < chunks.length - 1; index += 1) {
          const chunk = chunks[index];
          if (chunk !== undefined) lines.push(chunk);
        }
        line = chunks.at(-1) ?? "";
        lineWidth = cellWidth(line, { profile });
        continue;
      }
      const firstWidth = cellWidth(first, { profile });
      if (line.length > 0 && lineWidth + 1 + firstWidth > limit) {
        lines.push(line);
        line = "";
        lineWidth = 0;
      }
      line = line.length === 0 ? first : `${line} ${first}`;
      lineWidth += line.length === first.length ? firstWidth : 1 + firstWidth;
    }
    if (line.length > 0) lines.push(line);
    else if (paragraph.length === 0) lines.push("");
  }
  return lines.join("\n");
}

function resolveProfile(profile: UnicodeProfileId | UnicodeProfile | undefined): UnicodeProfile {
  return profile === undefined
    ? getUnicodeProfile()
    : typeof profile === "string"
      ? getUnicodeProfile(profile)
      : profile;
}

function rawClusters(value: string, profile: UnicodeProfile): readonly RawCluster[] {
  return buildRawClusters(decodeInput(value).units, profile);
}

function sourceText(raw: RawCluster): string {
  return raw.units.map((unit) => unit.text).join("");
}

function safeColumns(columns: number): number {
  if (!Number.isFinite(columns) || columns <= 0) return 0;
  return Math.floor(columns);
}

function prefixToCells(value: string, columns: number, profile: UnicodeProfile): string {
  if (columns <= 0) return "";
  let result = "";
  let column = 0;
  for (const raw of rawClusters(value, profile)) {
    const cluster = materializeCluster(raw, profile, column);
    if (raw.kind === "hard-break") {
      result += sourceText(raw);
      column = 0;
      continue;
    }
    if (column + cluster.width > columns) break;
    result += sourceText(raw);
    column += cluster.width;
  }
  return result;
}

function wrapWord(value: string, columns: number, profile: UnicodeProfile): readonly string[] {
  const chunks: string[] = [];
  let chunk = "";
  let width = 0;
  let column = 0;
  for (const raw of rawClusters(value, profile)) {
    const cluster = materializeCluster(raw, profile, column);
    if (cluster.width > columns) {
      if (chunk.length > 0) chunks.push(chunk);
      chunks.push("�");
      chunk = "";
      width = 0;
      column = 0;
      continue;
    }
    if (width > 0 && width + cluster.width > columns) {
      chunks.push(chunk);
      chunk = "";
      width = 0;
      column = 0;
    }
    const text = sourceText(raw);
    chunk += text;
    width += cluster.width;
    column += cluster.width;
  }
  if (chunk.length > 0) chunks.push(chunk);
  return chunks.length === 0 ? [""] : chunks;
}
