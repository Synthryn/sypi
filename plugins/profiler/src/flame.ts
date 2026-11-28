// The picture is drawn with the diagrams plugin's canvas (anti-aliased shapes, built-in font, PNG
// encoder): nothing is downloaded and no image library is needed.
import { Canvas, box } from "../../diagrams/src/canvas.ts";
import { ADVANCE, GLYPH_HEIGHT } from "../../diagrams/src/font.ts";
import type { Configuration } from "./config.ts";
import { percent, type Frame, type Profile } from "./model.ts";

const THEMES = {
  dark: { canvas: "#191919", ink: "#ededed", subtle: "#9a9a9a", box: "#1a1a1a", lightness: 58 },
  light: { canvas: "#f5f2ec", ink: "#1d1b18", subtle: "#6d675e", box: "#1d1b18", lightness: 72 },
} as const;
const HEADER = 30;
const MAX_ROWS = 120;

/** Warm colours by function name, so the same function keeps its colour between pictures. */
function colour(name: string, lightness: number): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const hue = hash % 55;
  const s = 0.72;
  const l = lightness / 100;
  const a = s * Math.min(l, 1 - l);
  const channel = (n: number) => {
    const k = (n + hue / 30) % 12;
    const value = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(value * 255)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

interface Box {
  readonly node: Frame;
  readonly x: number;
  readonly w: number;
  readonly depth: number;
}

/** Frames wide enough to see, laid out by their share of the whole profile; wider children first. */
function layout(profile: Profile, width: number, minBox: number): Box[] {
  const boxes: Box[] = [];
  const place = (node: Frame, x: number, depth: number) => {
    const w = (width * node.total) / profile.total;
    if (w < minBox || depth >= MAX_ROWS) return;
    boxes.push({ node, x, w, depth });
    let at = x;
    for (const child of node.children.toSorted((a, b) => b.total - a.total)) {
      place(child, at, depth + 1);
      at += (width * child.total) / profile.total;
    }
  };
  place(profile.root, 0, 0);
  return boxes;
}

const UNIT_NAME = {
  us: "CPU time (us)",
  bytes: "memory held (bytes)",
  samples: "samples",
} as const;

/** The flame graph as a PNG: the call tree with the entry points at the bottom, width is the share of the total. */
export function flameGraph(
  profile: Profile,
  title: string,
  config: Configuration,
): { png: Buffer; width: number; height: number } {
  const theme = THEMES[config.flameTheme];
  const boxes = layout(profile, config.flameWidth, config.flameMinBox);
  const rows = Math.max(...boxes.map((entry) => entry.depth)) + 1;
  const rowH = config.flameRowHeight;
  const height = HEADER + rows * rowH + 6;
  const canvas = new Canvas({ width: config.flameWidth, height }, 1, theme.canvas);
  const size = rowH * 0.075;
  const head = `${title}  -  ${UNIT_NAME[profile.unit]}: ${profile.total}`;
  const titleRoom = Math.floor((config.flameWidth - 16) / (ADVANCE * 1.5));
  canvas.text(head.length > titleRoom ? `${head.slice(0, titleRoom - 2)}..` : head, 8, 9, 1.5, {
    color: theme.ink,
  });
  for (const { node, x, w, depth } of boxes) {
    const top = height - 4 - (depth + 1) * rowH;
    const label = depth === 0 ? "all" : node.name;
    canvas.shape(
      box(x + w / 2, top + (rowH - 1) / 2, Math.max(0.5, w / 2 - 0.5), (rowH - 1) / 2, 2),
      [x, top, x + w, top + rowH],
      { color: depth === 0 ? theme.subtle : colour(node.name, theme.lightness) },
    );
    const room = Math.floor((w - 6) / (ADVANCE * size));
    if (room < 2) continue;
    const shown =
      label.length <= room
        ? label
        : room < 4
          ? label.slice(0, room)
          : `${label.slice(0, room - 2)}..`;
    canvas.text(shown, x + 3, top + (rowH - GLYPH_HEIGHT * size) / 2, size, { color: theme.box });
    if (w > 160 && label.length + 8 <= room)
      canvas.text(
        percent(node.total, profile.total),
        x + w - 4,
        top + (rowH - GLYPH_HEIGHT * size) / 2,
        size,
        { color: theme.box, opacity: 0.7 },
        "right",
      );
  }
  return { png: canvas.png(), width: canvas.width, height: canvas.height };
}
