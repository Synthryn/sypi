// The neighbourhood is drawn with the diagrams plugin's canvas (anti-aliased shapes, built-in font,
// PNG encoder): nothing is downloaded and no image library is needed.
import { Canvas, box, polygon, type Point } from "../../diagrams/src/canvas.ts";
import { ADVANCE, GLYPH_HEIGHT } from "../../diagrams/src/font.ts";
import type { Configuration } from "./config.ts";
import type { Focus } from "./graph.ts";

const THEMES = {
  dark: {
    canvas: "#191919",
    ink: "#ededed",
    subtle: "#9a9a9a",
    raised: "#2a2a2e",
    onFocus: "#191919",
  },
  light: {
    canvas: "#f5f2ec",
    ink: "#1d1b18",
    subtle: "#6d675e",
    raised: "#e4dfd5",
    onFocus: "#ffffff",
  },
} as const;
const PAD = 14;
const GAP = 44;
const HEAD = 26;

/** `text` cut at the front to fit `room` characters, so the file name stays. */
function tail(text: string, room: number): string {
  if (text.length <= room) return text;
  return room < 4
    ? text.slice(text.length - Math.max(0, room))
    : `..${text.slice(text.length - room + 2)}`;
}

const split = (path: string): [string, string] => {
  const at = path.lastIndexOf("/");
  return at < 0 ? [path, ""] : [path.slice(at + 1), path.slice(0, at)];
};

export interface Picture {
  readonly png: Buffer;
  readonly width: number;
  readonly height: number;
}

/** Files by column, importers left of the focused file and imports right of it, with arrows importer to imported. */
export function focusPicture(
  view: Focus,
  group: ReadonlyMap<string, number>,
  config: Configuration,
): Picture {
  const theme = THEMES[config.theme];
  const levels = [...view.level.values()];
  const first = Math.min(...levels);
  const last = Math.max(...levels);
  const columns = new Map<number, string[]>();
  for (const [file, level] of view.level) columns.set(level, [...(columns.get(level) ?? []), file]);
  const rows = Math.min(
    config.nodesPerColumn + 1,
    Math.max(...[...columns.values()].map((files) => files.length)),
  );
  const boxW = config.columnWidth;
  const rowH = config.rowHeight;
  const boxH = rowH * 0.84;
  const width = PAD * 2 + (last - first + 1) * boxW + (last - first) * GAP;
  const height = HEAD + PAD * 2 + rows * rowH;
  const canvas = new Canvas({ width, height }, 1, theme.canvas);
  const big = (boxH * 0.36) / GLYPH_HEIGHT;
  const small = big * 0.78;
  const left = (level: number) => PAD + (level - first) * (boxW + GAP);
  const spot = new Map<string, readonly [number, number]>();
  const boxes: (() => void)[] = [];
  const colourOf = (level: number) =>
    level === 0 ? config.focusColor : level < 0 ? config.dependentColor : config.dependencyColor;

  for (const [level, all] of columns) {
    const shown = all.toSorted().slice(0, config.nodesPerColumn);
    const count = shown.length + (all.length > shown.length ? 1 : 0);
    const top = HEAD + PAD + ((rows - count) * rowH) / 2;
    const header =
      level === 0 ? "focus" : level < 0 ? `imported by - ${-level}` : `imports - ${level}`;
    canvas.text(tail(header, Math.floor(boxW / (ADVANCE * small))), left(level), PAD, small, {
      color: theme.subtle,
    });
    shown.forEach((file, at) => {
      const x = left(level);
      const y = top + at * rowH + (rowH - boxH) / 2;
      spot.set(file, [x, y + boxH / 2]);
      boxes.push(() => {
        const cyclic = group.has(file);
        const edge = cyclic ? config.cycleColor : colourOf(level);
        canvas.shape(
          box(x + boxW / 2, y + boxH / 2, boxW / 2, boxH / 2, boxH * 0.22),
          [x, y, x + boxW, y + boxH],
          { color: level === 0 ? config.focusColor : theme.raised },
          { paint: { color: edge }, width: cyclic ? 2.5 : 1.5 },
        );
        const [name, dir] = split(file);
        const room = Math.floor((boxW - 16) / (ADVANCE * big));
        const ink = level === 0 ? theme.onFocus : theme.ink;
        canvas.text(tail(name, room), x + 8, y + boxH * 0.12, big, { color: ink });
        if (dir !== "")
          canvas.text(
            tail(dir, Math.floor((boxW - 16) / (ADVANCE * small))),
            x + 8,
            y + boxH * 0.58,
            small,
            {
              color: level === 0 ? theme.onFocus : theme.subtle,
            },
          );
      });
    });
    if (all.length > shown.length)
      canvas.text(
        `+${all.length - shown.length} more`,
        left(level) + 8,
        top + shown.length * rowH + rowH * 0.3,
        big,
        { color: theme.subtle },
      );
  }
  // Edges are drawn first so a long one passes under the boxes it crosses.
  for (const [from, to] of view.edges) {
    const a = spot.get(from);
    const b = spot.get(to);
    if (!a || !b) continue;
    const forward = a[0] < b[0];
    const same = a[0] === b[0];
    const start: Point = [same || forward ? a[0] + boxW : a[0], a[1]];
    const end: Point = [same ? b[0] + boxW : forward ? b[0] : b[0] + boxW, b[1]];
    const cycle = group.has(from) && group.get(from) === group.get(to);
    const paint = { color: cycle ? config.cycleColor : theme.subtle, opacity: cycle ? 1 : 0.8 };
    const path: Point[] = same
      ? [start, [start[0] + 16, start[1]], [end[0] + 16, end[1]], end]
      : [start, end];
    canvas.line(path, cycle ? 2 : 1.2, paint);
    const before = path[path.length - 2] as Point;
    const angle = Math.atan2(end[1] - before[1], end[0] - before[0]);
    const head = (turn: number): Point => [
      end[0] - 8 * Math.cos(angle + turn),
      end[1] - 8 * Math.sin(angle + turn),
    ];
    const tip: readonly Point[] = [end, head(0.4), head(-0.4)];
    canvas.shape(
      polygon(tip),
      [
        Math.min(...tip.map((p) => p[0])),
        Math.min(...tip.map((p) => p[1])),
        Math.max(...tip.map((p) => p[0])),
        Math.max(...tip.map((p) => p[1])),
      ],
      paint,
    );
  }
  for (const draw of boxes) draw();
  return { png: canvas.png(), width: canvas.width, height: canvas.height };
}
