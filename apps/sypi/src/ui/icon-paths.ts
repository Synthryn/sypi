import type { CanvasShape } from "@synthryn/sytui";
import type { IconId } from "../theme/tokens.ts";

/**
 * Line drawings for the icons a graphics terminal draws as pixels, on a 24-unit grid, following Lucide
 * (https://lucide.dev, ISC licence; portions from Feather, MIT; both texts in ICON-LICENSES.md). An icon
 * id missing here is drawn as its pack glyph.
 */
type CanvasCommand = Exclude<CanvasShape["path"], string>[number];

const PATHS: Readonly<Partial<Record<IconId, string>>> = {
  sliders: "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6",
  panels: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM15 3v18",
  command:
    "M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3z",
  settings:
    "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2zM15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0z",
  search: "M21 21l-4.3-4.3M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z",
  attach:
    "m19.5 11.15-8.27 8.27a5.4 5.4 0 0 1-7.64-7.64l7.71-7.71A3.6 3.6 0 1 1 16.4 9.16l-7.73 7.71a1.8 1.8 0 0 1-2.55-2.55l7.64-7.63",
  workspace:
    "M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2z",
  document: "M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2zM14 2v6h6",
  terminal: "m4 17 6-6-6-6M12 19h8",
  edit: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
  copy: "M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2zM4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2",
  save: "M12 3v12M7 10l5 5 5-5M5 21h14",
  markdown:
    "M3 5h18a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM6 15V9l3 3 3-3v6M17 9v6M14.5 12.5 17 15l2.5-2.5",
  quote:
    "M5 5h3a2 2 0 0 1 2 2v5a5 5 0 0 1-5 5M5 5a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h5M16 5h3a2 2 0 0 1 2 2v5a5 5 0 0 1-5 5M16 5a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h5",
  refresh:
    "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5",
  branch:
    "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9",
  pin: "M12 17v5M9 10.8a2 2 0 0 1-1.1 1.8l-1.8.9A2 2 0 0 0 5 15.2V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.8a2 2 0 0 0-1.1-1.7l-1.8-.9a2 2 0 0 1-1.1-1.8V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z",
  note: "M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8zM15 3v4a2 2 0 0 0 2 2h4M7 13h10M7 17h6",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
  clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2",
};

/** An icon is a square of 16 canvas pixels (one cell row, two columns); its drawing's grid is 24 units. */
const ICON_PX = 16;
export const ICON_STROKE = (1.75 * ICON_PX) / 24;

const ARGS: Readonly<Record<string, number>> = {
  m: 2,
  l: 2,
  h: 1,
  v: 1,
  c: 6,
  s: 4,
  q: 4,
  t: 2,
  a: 7,
};

/** The signed angle from u to v. */
const angle = (ux: number, uy: number, vx: number, vy: number): number =>
  Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);

const point = (a: number): [number, number] => [Math.cos(a), Math.sin(a)];

/** An elliptical arc as cubic curves (SVG implementation notes F.6.5, then one cubic per quarter turn). */
function arc(
  [x0, y0]: readonly [number, number],
  [rx0, ry0, rot, large, sweep, x, y]: readonly number[],
): CanvasCommand[] {
  if (rx0 === undefined || ry0 === undefined) return [];
  let rx = Math.abs(rx0);
  let ry = Math.abs(ry0);
  if ((x0 === x && y0 === y) || rx === 0 || ry === 0) return [["L", x ?? x0, y ?? y0]];
  const phi = ((rot ?? 0) * Math.PI) / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const dx = (x0 - (x ?? 0)) / 2;
  const dy = (y0 - (y ?? 0)) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den));
  const cx1 = (k * rx * y1) / ry;
  const cy1 = (-k * ry * x1) / rx;
  const cx = cos * cx1 - sin * cy1 + (x0 + (x ?? 0)) / 2;
  const cy = sin * cx1 + cos * cy1 + (y0 + (y ?? 0)) / 2;
  const start = angle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let sweepBy = angle((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweep && sweepBy > 0) sweepBy -= 2 * Math.PI;
  if (sweep && sweepBy < 0) sweepBy += 2 * Math.PI;
  const steps = Math.ceil(Math.abs(sweepBy) / (Math.PI / 2));
  const delta = sweepBy / steps;
  const t = (4 / 3) * Math.tan(delta / 4);
  const map = (px: number, py: number): [number, number] => [
    cx + rx * px * cos - ry * py * sin,
    cy + rx * px * sin + ry * py * cos,
  ];
  const out: CanvasCommand[] = [];
  for (let i = 0; i < steps; i += 1) {
    const a0 = start + i * delta;
    const a1 = a0 + delta;
    const [p0x, p0y] = point(a0);
    const [p1x, p1y] = point(a1);
    const c1 = map(p0x - t * p0y, p0y + t * p0x);
    const c2 = map(p1x + t * p1y, p1y - t * p1x);
    const [ex, ey] = i === steps - 1 ? [x ?? x0, y ?? y0] : map(p1x, p1y);
    out.push(["C", c1[0], c1[1], c2[0], c2[1], ex ?? x0, ey ?? y0]);
  }
  return out;
}

/** SVG path data (any command, relative or absolute) as the absolute `M L C Z` the canvas takes. */
export function toCanvasCommands(data: string): readonly CanvasCommand[] {
  const out: CanvasCommand[] = [];
  let at: [number, number] = [0, 0];
  let begin: [number, number] = [0, 0];
  let last: [number, number] | undefined;
  for (const [, letter = "", rest = ""] of data.matchAll(/([a-zA-Z])([^a-zA-Z]*)/gu)) {
    const nums = rest.match(/-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/giu)?.map(Number) ?? [];
    const lower = letter.toLowerCase();
    const rel = letter === lower;
    if (lower === "z") {
      out.push(["Z"]);
      at = begin;
      continue;
    }
    const size = ARGS[lower] ?? 0;
    for (let i = 0; i < nums.length; i += size) {
      const a = nums.slice(i, i + size);
      const [ox, oy] = rel ? at : [0, 0];
      let cmd = lower;
      if (cmd === "m" && i > 0) cmd = "l";
      if (cmd === "h") a.splice(0, 1, (a[0] ?? 0) + ox, at[1]);
      else if (cmd === "v") a.splice(0, 1, at[0], (a[0] ?? 0) + oy);
      else if (cmd === "a") {
        a[5] = (a[5] ?? 0) + ox;
        a[6] = (a[6] ?? 0) + oy;
      } else for (let j = 0; j < a.length; j += 1) a[j] = (a[j] ?? 0) + (j % 2 === 0 ? ox : oy);
      const end: [number, number] = [a[a.length - 2] ?? at[0], a[a.length - 1] ?? at[1]];
      if (cmd === "m") {
        out.push(["M", ...end]);
        begin = end;
      } else if (cmd === "l" || cmd === "h" || cmd === "v") out.push(["L", ...end]);
      else if (cmd === "c" || cmd === "s") {
        const [c1x, c1y] = cmd === "c" ? [a[0] ?? 0, a[1] ?? 0] : (last ?? at);
        const [a0 = 0, a1 = 0, a2 = 0, a3 = 0] = cmd === "c" ? a.slice(2) : a;
        out.push(["C", c1x, c1y, a0, a1, a2, a3]);
        last = [2 * a2 - a0, 2 * a3 - a1];
        at = end;
        continue;
      } else if (cmd === "q") out.push(["Q", a[0] ?? 0, a[1] ?? 0, ...end]);
      else if (cmd === "a") out.push(...arc(at, a));
      last = undefined;
      at = end;
    }
  }
  return out;
}

const CACHE = new Map<IconId, readonly CanvasCommand[]>();

/** The drawing of icon `id` as canvas commands in {@link ICON_PX} pixels; `undefined` when it has none. */
export function iconCommands(id: IconId): readonly CanvasCommand[] | undefined {
  const data = PATHS[id];
  if (data === undefined) return undefined;
  let commands = CACHE.get(id);
  if (commands === undefined) {
    const scale = ICON_PX / 24;
    commands = toCanvasCommands(data).map(
      ([letter, ...v]: readonly [string, ...number[]]) =>
        [letter, ...v.map((n) => n * scale)] as unknown as CanvasCommand,
    );
    CACHE.set(id, commands);
  }
  return commands;
}
