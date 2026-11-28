// Regenerates src/glyphs.ts: the outlines of printable ASCII from a TrueType font, flattened to
// straight segments. Usage: node scripts/make-font.mjs <font.ttf>
// The font must allow embedding (the shipped data comes from JetBrains Mono, SIL OFL 1.1; see README).
import { readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2];
if (!file) throw new Error("usage: make-font.mjs <font.ttf>");
const data = readFileSync(file);
const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
const tables = {};
for (let i = 0; i < view.getUint16(4); i += 1) {
  const at = 12 + i * 16;
  tables[data.toString("latin1", at, at + 4)] = {
    offset: view.getUint32(at + 8),
    length: view.getUint32(at + 12),
  };
}
const head = tables["head"].offset;
const units = view.getUint16(head + 18);
const longLoca = view.getInt16(head + 50) === 1;
const loca = tables["loca"].offset;
const glyf = tables["glyf"].offset;
const location = (id) =>
  longLoca ? view.getUint32(loca + id * 4) : view.getUint16(loca + id * 2) * 2;

// cmap format 4 (Windows Unicode BMP).
const cmap = tables["cmap"].offset;
let sub;
for (let i = 0; i < view.getUint16(cmap + 2); i += 1) {
  const at = cmap + 4 + i * 8;
  if (view.getUint16(at) === 3 && view.getUint16(at + 2) === 1) sub = cmap + view.getUint32(at + 4);
}
if (sub === undefined) throw new Error("no format 4 cmap");
const segments = view.getUint16(sub + 6) / 2;
const ends = sub + 14;
const starts = ends + segments * 2 + 2;
const deltas = starts + segments * 2;
const ranges = deltas + segments * 2;
function glyphOf(code) {
  for (let i = 0; i < segments; i += 1) {
    if (view.getUint16(ends + i * 2) < code) continue;
    const start = view.getUint16(starts + i * 2);
    if (start > code) return 0;
    const offset = view.getUint16(ranges + i * 2);
    if (offset === 0) return (code + view.getInt16(deltas + i * 2)) & 0xffff;
    const id = view.getUint16(ranges + i * 2 + offset + (code - start) * 2);
    return id === 0 ? 0 : (id + view.getInt16(deltas + i * 2)) & 0xffff;
  }
  return 0;
}

/** Points ({x, y, on}) per contour of glyph `id`, in font units. */
function contours(id, depth = 0) {
  const start = location(id);
  if (start === location(id + 1)) return [];
  const at = glyf + start;
  const count = view.getInt16(at);
  if (count < 0) {
    if (depth > 3) throw new Error("composite too deep");
    const out = [];
    let p = at + 10;
    for (;;) {
      const flags = view.getUint16(p);
      const part = view.getUint16(p + 2);
      p += 4;
      let dx;
      let dy;
      if (flags & 1) {
        dx = view.getInt16(p);
        dy = view.getInt16(p + 2);
        p += 4;
      } else {
        dx = view.getInt8(p);
        dy = view.getInt8(p + 1);
        p += 2;
      }
      if (!(flags & 2)) throw new Error("point-matched composite");
      let a = 1;
      let d = 1;
      if (flags & 8) {
        a = d = view.getInt16(p) / 16384;
        p += 2;
      } else if (flags & 0x40) {
        a = view.getInt16(p) / 16384;
        d = view.getInt16(p + 2) / 16384;
        p += 4;
      } else if (flags & 0x80) throw new Error("rotated composite");
      for (const contour of contours(part, depth + 1))
        out.push(contour.map((q) => ({ ...q, x: q.x * a + dx, y: q.y * d + dy })));
      if (!(flags & 0x20)) return out;
    }
  }
  const endPoints = Array.from({ length: count }, (_, i) => view.getUint16(at + 10 + i * 2));
  const total = (endPoints[count - 1] ?? -1) + 1;
  let p = at + 10 + count * 2;
  p += 2 + view.getUint16(p);
  const flags = [];
  while (flags.length < total) {
    const flag = view.getUint8(p++);
    flags.push(flag);
    if (flag & 8) for (let repeat = view.getUint8(p++); repeat > 0; repeat -= 1) flags.push(flag);
  }
  const axis = (short, same) => {
    const values = [];
    let value = 0;
    for (const flag of flags) {
      if (flag & short) {
        const delta = view.getUint8(p++);
        value += flag & same ? delta : -delta;
      } else if (!(flag & same)) {
        value += view.getInt16(p);
        p += 2;
      }
      values.push(value);
    }
    return values;
  };
  const xs = axis(2, 16);
  const ys = axis(4, 32);
  const out = [];
  let from = 0;
  for (const end of endPoints) {
    out.push(
      Array.from({ length: end - from + 1 }, (_, i) => ({
        x: xs[from + i],
        y: ys[from + i],
        on: (flags[from + i] & 1) === 1,
      })),
    );
    from = end + 1;
  }
  return out;
}

const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true });

/** A contour of on/off-curve points as a polygon: quadratic curves cut into short straight pieces. */
function flatten(points) {
  const n = points.length;
  const full = [];
  for (let i = 0; i < n; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % n];
    full.push(a);
    if (!a.on && !b.on) full.push(mid(a, b));
  }
  const first = full.findIndex((q) => q.on);
  const ring = [...full.slice(first), ...full.slice(0, first)];
  const out = [];
  for (let i = 0; i < ring.length;) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (b.on) {
      out.push([a.x, a.y]);
      i += 1;
    } else {
      const c = ring[(i + 2) % ring.length];
      const steps = 6;
      for (let s = 0; s < steps; s += 1) {
        const t = s / steps;
        out.push([
          (1 - t) ** 2 * a.x + 2 * (1 - t) * t * b.x + t * t * c.x,
          (1 - t) ** 2 * a.y + 2 * (1 - t) * t * b.y + t * t * c.y,
        ]);
      }
      i += 2;
    }
  }
  return out;
}

const hmtx = tables["hmtx"].offset;
const scale = 1000 / units;
const glyphs = [];
for (let code = 0x20; code < 0x7f; code += 1) {
  const id = glyphOf(code);
  const shapes = contours(id).map((c) =>
    flatten(c).flatMap(([x, y]) => [Math.round(x * scale), Math.round(y * scale)]),
  );
  glyphs.push(shapes);
}
const advance = Math.round(view.getUint16(hmtx + glyphOf(0x4d) * 4) * scale);
const ascent = Math.round(view.getInt16(tables["hhea"].offset + 4) * scale);
const capHeight = Math.max(...glyphs[0x48 - 0x20].flat().filter((_, i) => i % 2 === 1));
const out = `// Generated by scripts/make-font.mjs from JetBrains Mono (SIL Open Font License 1.1, see README): the outlines
// of printable ASCII as polygons, in thousandths of an em, y up.
export const ADVANCE = ${advance};
export const CAP_HEIGHT = ${capHeight};
export const ASCENT = ${ascent};
/** Glyphs for U+0020..U+007E; each is a list of closed polygons as flat [x0, y0, x1, y1, ...] lists. */
export const OUTLINES: readonly (readonly (readonly number[])[])[] = JSON.parse(${JSON.stringify(JSON.stringify(glyphs))});
`;
writeFileSync(new URL("../src/glyphs.ts", import.meta.url), out);
process.stdout.write(`advance ${advance}, cap ${capHeight}, ${out.length} bytes\n`);
