// The treemap is drawn with the diagrams plugin's canvas (anti-aliased shapes, built-in font, PNG encoder):
// nothing is downloaded and no image library is needed.
import { Canvas, box } from "../../diagrams/src/canvas.ts";
import { ADVANCE, GLYPH_HEIGHT } from "../../diagrams/src/font.ts";
import { parseHex } from "../../diagrams/src/palette.ts";
import { bytesText, groupOf, type Change } from "./analysis.ts";
import type { Configuration } from "./config.ts";
import type { Bundle } from "./sources.ts";

const THEMES = {
  dark: { canvas: "#191919", ink: "#f2f2f2", dark: "#14141a", subtle: "#a8a8a8", group: "#262629" },
  light: {
    canvas: "#f5f2ec",
    ink: "#ffffff",
    dark: "#1d1b18",
    subtle: "#5e5850",
    group: "#e4dfd5",
  },
} as const;
const HEAD = 24;
const PAD = 2;

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** The worst aspect ratio of a row of areas laid along a side of length `side`. */
const worst = (row: readonly number[], sum: number, side: number) =>
  Math.max(
    (side * side * Math.max(...row)) / (sum * sum),
    (sum * sum) / (side * side * Math.min(...row)),
  );

/** Squarified treemap: rectangles filling `rect` with areas in proportion to `values` (sorted, biggest first). */
export function layout(values: readonly number[], rect: Rect): Rect[] {
  const total = values.reduce((a, b) => a + b, 0);
  if (total <= 0 || rect.w <= 0 || rect.h <= 0) return [];
  const areas = values.map((value) => (value / total) * rect.w * rect.h);
  const out: Rect[] = [];
  let { x, y, w, h } = rect;
  let at = 0;
  while (at < areas.length) {
    const side = Math.min(w, h);
    const row = [areas[at] as number];
    let sum = row[0] as number;
    let score = worst(row, sum, side);
    let end = at + 1;
    while (end < areas.length) {
      const next = areas[end] as number;
      const trial = worst([...row, next], sum + next, side);
      if (trial > score) break;
      row.push(next);
      sum += next;
      score = trial;
      end += 1;
    }
    const thick = sum / side;
    if (w >= h) {
      let top = y;
      for (const area of row) {
        out.push({ x, y: top, w: thick, h: area / thick });
        top += area / thick;
      }
      x += thick;
      w -= thick;
    } else {
      let left = x;
      for (const area of row) {
        out.push({ x: left, y, w: area / thick, h: thick });
        left += area / thick;
      }
      y += thick;
      h -= thick;
    }
    at = end;
  }
  return out;
}

export interface Tile {
  readonly label: string;
  readonly group: string;
  readonly bytes: number;
  /** The module's path; a tile for the small modules of a group has none. */
  readonly path: string | undefined;
}

interface Group {
  readonly name: string;
  readonly bytes: number;
  readonly tiles: Tile[];
}

/** Modules grouped by package or folder, biggest first; past `maxTiles` a group's rest is one tile. */
export function groups(bundle: Bundle, config: Configuration): Group[] {
  const ranked = bundle.modules
    .toSorted((a, b) => b.bytes - a.bytes || (a.path < b.path ? -1 : 1))
    .filter((module) => module.bytes > 0);
  const kept = new Set(ranked.slice(0, config.maxTiles).map((module) => module.path));
  const by = new Map<string, { bytes: number; tiles: Tile[]; rest: number; count: number }>();
  for (const module of ranked) {
    const name = groupOf(module.path, config.groupDepth);
    const group = by.get(name) ?? { bytes: 0, tiles: [], rest: 0, count: 0 };
    group.bytes += module.bytes;
    if (kept.has(module.path))
      group.tiles.push({
        label: module.path.slice(module.path.lastIndexOf("/") + 1),
        group: name,
        bytes: module.bytes,
        path: module.path,
      });
    else {
      group.rest += module.bytes;
      group.count += 1;
    }
    by.set(name, group);
  }
  return [...by]
    .map(([name, group]) => ({
      name,
      bytes: group.bytes,
      tiles:
        group.rest > 0
          ? [
              ...group.tiles,
              { label: `+${group.count} small`, group: name, bytes: group.rest, path: undefined },
            ]
          : group.tiles,
    }))
    .toSorted((a, b) => b.bytes - a.bytes || (a.name < b.name ? -1 : 1));
}

/** `text` cut at the end to fit `room` characters. */
const fitText = (text: string, room: number) =>
  text.length <= room ? text : room < 3 ? "" : `${text.slice(0, room - 2)}..`;

/** Black or white, whichever reads better on `colour`. */
function onColour(colour: string, light: string, dark: string): string {
  const [r, g, b] = parseHex(colour).rgb;
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? dark : light;
}

export interface Picture {
  readonly png: Buffer;
  readonly width: number;
  readonly height: number;
  readonly groups: number;
  readonly tiles: number;
}

/** The bundle as nested rectangles: a group per package or folder, a tile per module; changed modules are outlined. */
export function treemap(
  bundle: Bundle,
  config: Configuration,
  changes: ReadonlyMap<string, Change> | undefined,
): Picture {
  const theme = THEMES[config.theme];
  const canvas = new Canvas(
    { width: config.imageWidth, height: config.imageHeight },
    1,
    theme.canvas,
  );
  const size = config.labelPixels / GLYPH_HEIGHT;
  const room = (width: number) => Math.floor((width - 6) / (ADVANCE * size));
  canvas.text(
    `${bundle.source}  -  ${bytesText(bundle.total, config.units)}  -  ${bundle.modules.length} modules`,
    PAD + 2,
    (HEAD - config.labelPixels) / 2,
    size,
    { color: theme.subtle },
  );
  const all = groups(bundle, config);
  const area: Rect = {
    x: PAD,
    y: HEAD,
    w: config.imageWidth - PAD * 2,
    h: config.imageHeight - HEAD - PAD,
  };
  const spots = layout(
    all.map((group) => group.bytes),
    area,
  );
  let drawn = 0;
  all.forEach((group, index) => {
    const spot = spots[index];
    if (!spot) return;
    const colour = config.palette[index % config.palette.length] as string;
    const ink = onColour(colour, theme.ink, theme.dark);
    canvas.shape(
      box(spot.x + spot.w / 2, spot.y + spot.h / 2, spot.w / 2, spot.h / 2, 3),
      [spot.x, spot.y, spot.x + spot.w, spot.y + spot.h],
      { color: theme.group },
    );
    const head = spot.h > config.labelPixels * 4 && spot.w > 30 ? config.labelPixels + 6 : 0;
    if (head > 0)
      canvas.text(
        fitText(`${group.name} ${bytesText(group.bytes, config.units)}`, room(spot.w)),
        spot.x + 4,
        spot.y + 3,
        size,
        { color: theme.subtle },
      );
    const inner: Rect = {
      x: spot.x + 1,
      y: spot.y + head + 1,
      w: spot.w - 2,
      h: spot.h - head - 2,
    };
    const rects = layout(
      group.tiles.map((tile) => tile.bytes),
      inner,
    );
    group.tiles.forEach((tile, at) => {
      const r = rects[at];
      if (!r || r.w < 2 || r.h < 2) return;
      drawn += 1;
      const change = tile.path === undefined ? undefined : changes?.get(tile.path);
      const outline =
        change === undefined
          ? undefined
          : {
              paint: {
                color:
                  change.after > change.before ? config.regressionColor : config.improvementColor,
              },
              width: 2,
            };
      canvas.shape(
        box(r.x + r.w / 2, r.y + r.h / 2, r.w / 2 - 0.5, r.h / 2 - 0.5, 2),
        [r.x, r.y, r.x + r.w, r.y + r.h],
        { color: colour, ...(tile.path === undefined ? { opacity: 0.45 } : {}) },
        outline,
      );
      if (r.h >= config.labelPixels + 6 && r.w >= ADVANCE * size * 4)
        canvas.text(fitText(tile.label, room(r.w)), r.x + 3, r.y + 3, size, { color: ink });
    });
  });
  return {
    png: canvas.png(),
    width: canvas.width,
    height: canvas.height,
    groups: all.length,
    tiles: drawn,
  };
}
