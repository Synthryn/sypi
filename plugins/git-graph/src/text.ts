import type { Configuration } from "./config.ts";
import { laneCount, type Row } from "./lanes.ts";
import { age, type Ref } from "./log.ts";

const UP = 1;
const DOWN = 2;
const LEFT = 4;
const RIGHT = 8;
/** The box-drawing glyph for the directions a cell connects to. */
const GLYPHS: Readonly<Record<number, string>> = {
  [UP]: "│",
  [DOWN]: "│",
  [UP | DOWN]: "│",
  [LEFT]: "─",
  [RIGHT]: "─",
  [LEFT | RIGHT]: "─",
  [DOWN | RIGHT]: "╭",
  [DOWN | LEFT]: "╮",
  [UP | RIGHT]: "╰",
  [UP | LEFT]: "╯",
  [UP | DOWN | RIGHT]: "├",
  [UP | DOWN | LEFT]: "┤",
  [LEFT | RIGHT | DOWN]: "┬",
  [LEFT | RIGHT | UP]: "┴",
  [UP | DOWN | LEFT | RIGHT]: "┼",
};

/** Lanes drawn: every lane in use, up to the setting. */
export function lanesShown(rows: readonly Row[], config: Configuration): number {
  return Math.max(1, Math.min(laneCount(rows), config.maxLanes));
}

/** One row's lanes as box-drawing text, two cells a lane; the node uses the commit or merge glyph. */
export function laneText(row: Row, shown: number, config: Configuration): string {
  const last = shown - 1;
  const at = (lane: number) => Math.min(lane, last);
  const node = at(row.lane);
  const dirs = Array.from({ length: shown }, () => 0);
  for (const { lane } of row.through) dirs[at(lane)] = (dirs[at(lane)] ?? 0) | UP | DOWN;
  const connect = (lane: number, vertical: number) => {
    const end = at(lane);
    dirs[end] = (dirs[end] ?? 0) | vertical;
    if (end === node) return;
    const step = end > node ? 1 : -1;
    dirs[end] = (dirs[end] ?? 0) | (step > 0 ? LEFT : RIGHT);
    dirs[node] = (dirs[node] ?? 0) | (step > 0 ? RIGHT : LEFT);
    for (let between = node + step; between !== end; between += step)
      dirs[between] = (dirs[between] ?? 0) | LEFT | RIGHT;
  };
  for (const { lane } of row.forks) connect(lane, DOWN);
  const nodeGlyph = row.commit.parents.length > 1 ? config.mergeGlyph : config.commitGlyph;
  let out = "";
  for (let lane = 0; lane < shown; lane += 1) {
    const mask = dirs[lane] ?? 0;
    out += lane === node ? nodeGlyph : (GLYPHS[mask] ?? " ");
    if (lane < last) out += (mask & RIGHT) !== 0 ? "─" : " ";
  }
  return out;
}

/** `HEAD -> main, v1.0, origin/main` as git writes decorations. */
export function refText(refs: readonly Ref[]): string {
  return refs
    .map((ref) =>
      ref.kind === "tag"
        ? `tag: ${ref.name}`
        : ref.kind === "branch" && ref.current
          ? `HEAD -> ${ref.name}`
          : ref.name,
    )
    .join(", ");
}

export const clip = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, Math.max(0, limit - 1))}…` : text;

/** The author and age shown after a subject, as the settings choose. */
export function byline(row: Row, config: Configuration, nowSeconds: number): string {
  const parts: string[] = [];
  if (config.showAuthor) parts.push(row.commit.author);
  if (config.showTime) parts.push(age(row.commit.at, nowSeconds, config.timeStyle));
  return parts.join(" · ");
}

/** Every commit as one aligned line: lanes, short hash, refs, subject, author and age. */
export function graphLines(rows: readonly Row[], config: Configuration, nowSeconds: number) {
  const shown = lanesShown(rows, config);
  return rows.map((row) => {
    const refs =
      config.showRefs && row.commit.refs.length > 0 ? ` (${refText(row.commit.refs)})` : "";
    const by = byline(row, config, nowSeconds);
    return [
      laneText(row, shown, config).padEnd(shown * 2 - 1),
      row.commit.hash.slice(0, config.hashLength),
      `${clip(row.commit.subject, 72)}${refs}`,
      by,
    ]
      .filter((part) => part !== "")
      .join("  ");
  });
}
