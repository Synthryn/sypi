import { measure } from "../../../../../../packages/plugin-sdk/src/draw/canvas.ts";
import type { Look, Scene } from "./scene.ts";
import { paintSequence } from "./sequence-paint.ts";
import type { Row, Sequence } from "./sequence-parse.ts";

const MAX_ROWS = 400;

/** Lays the conversation out: lifelines left to right, one row per step, top to bottom. */
export function sequenceScene(sequence: Sequence, look: Look): Scene {
  const s = look.textSize;
  if (sequence.rows.length > MAX_ROWS)
    throw new Error(`the built-in renderer draws at most ${MAX_ROWS} steps`);
  const names = sequence.participants;
  const count = names.length;
  const index = new Map(names.map((one, at) => [one.id, at] as const));
  const small = s * 0.85;
  const padX = 7 * s;
  const padY = 5 * s;
  const boxes = names.map((one) => {
    const size = measure(one.label, s);
    return { width: Math.max(size.width + padX * 2, 30 * s), height: size.height + padY * 2 };
  });
  const headerHeight = Math.max(0, ...boxes.map((one) => one.height));
  const loopWidth = 16 * s;

  // Gaps between neighbouring lifelines grow until every message label and note fits.
  const gaps = Array.from(
    { length: Math.max(0, count - 1) },
    (_, i) => ((boxes[i]?.width ?? 0) + (boxes[i + 1]?.width ?? 0)) / 2 + 8 * s,
  );
  const need = (from: number, to: number, width: number) => {
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    if (hi === lo) {
      if (gaps[lo] !== undefined) gaps[lo] = Math.max(gaps[lo] as number, width + loopWidth);
      else if (gaps[lo - 1] !== undefined)
        gaps[lo - 1] = Math.max(gaps[lo - 1] as number, width + loopWidth);
      return;
    }
    let have = 0;
    for (let i = lo; i < hi; i += 1) have += gaps[i] as number;
    if (have < width) gaps[hi - 1] = (gaps[hi - 1] as number) + (width - have);
  };
  const spans: { from: number; to: number; width: number }[] = [];
  for (const row of sequence.rows) {
    if (row.kind === "message") {
      const label = row.text === "" ? 0 : measure(row.text, small).width + 14 * s;
      spans.push({
        from: index.get(row.from) as number,
        to: index.get(row.to) as number,
        width: label + (row.from === row.to ? 0 : 6 * s),
      });
    } else if (row.kind === "note" && row.over.length > 1) {
      spans.push({
        from: index.get(row.over[0] as string) as number,
        to: index.get(row.over[row.over.length - 1] as string) as number,
        width: measure(row.text, small).width + 14 * s,
      });
    }
  }
  spans.sort((a, b) => Math.abs(a.from - a.to) - Math.abs(b.from - b.to));
  for (const span of spans) need(span.from, span.to, span.width);

  const margin = 8 * s;
  const xs: number[] = [];
  let x = margin + (boxes[0]?.width ?? 0) / 2;
  for (const [i] of names.entries()) {
    xs.push(x);
    x += gaps[i] ?? 0;
  }
  // Notes at the edges and self messages on the last lifeline need room beyond it.
  let extraRight = 0;
  let extraLeft = 0;
  for (const row of sequence.rows) {
    const last = count - 1;
    if (row.kind === "message" && row.from === row.to && index.get(row.from) === last)
      extraRight = Math.max(extraRight, loopWidth + measure(row.text, small).width + 8 * s);
    if (row.kind === "note" && row.side === "right" && index.get(row.over[0] as string) === last)
      extraRight = Math.max(extraRight, measure(row.text, small).width + 28 * s);
    if (row.kind === "note" && row.side === "left" && index.get(row.over[0] as string) === 0)
      extraLeft = Math.max(
        extraLeft,
        measure(row.text, small).width + 28 * s - (xs[0] ?? 0) + margin,
      );
  }
  const shiftX = Math.max(0, extraLeft);
  const columns = xs.map((value) => value + shiftX);

  // Rows.
  interface Placed {
    row: Row;
    y: number;
    height: number;
    number: number;
  }
  const placed: Placed[] = [];
  let y = margin + headerHeight + 8 * s;
  let counter = 0;
  for (const row of sequence.rows) {
    let height = 0;
    let number = 0;
    if (row.kind === "message") {
      if (sequence.numbered) number = ++counter;
      const label = row.text === "" ? 0 : measure(row.text, small).height + 4 * s;
      height = row.from === row.to ? Math.max(label, 0) + 14 * s : label + 9 * s;
    } else if (row.kind === "note") height = measure(row.text, small).height + 2 * 4 * s + 6 * s;
    else if (row.kind === "open") height = 12 * s;
    else if (row.kind === "branch") height = 12 * s;
    else if (row.kind === "close") height = 5 * s;
    placed.push({ row, y, height, number });
    y += height;
  }
  const bodyEnd = y + 4 * s;
  const footerTop = bodyEnd + 6 * s;
  const width =
    (columns[count - 1] ?? 0) +
    (boxes[count - 1]?.width ?? 0) / 2 +
    Math.max(extraRight, 0) +
    margin;
  const height = footerTop + headerHeight + margin;

  return {
    width: Math.max(width, margin * 2 + 20 * s),
    height,
    paint: (canvas) =>
      paintSequence(
        canvas,
        look,
        {
          names,
          boxes,
          columns,
          placed,
          index,
          headerHeight,
          margin,
          footerTop,
          bodyEnd,
          loopWidth,
          small,
        },
        s,
      ),
  };
}
