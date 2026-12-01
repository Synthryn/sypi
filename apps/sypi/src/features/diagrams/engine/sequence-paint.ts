import {
  box,
  measure,
  type Canvas,
  type Point,
} from "../../../../../../packages/plugin-sdk/src/draw/canvas.ts";
import type { Look } from "./scene.ts";
import type { Message, Participant, Row } from "./sequence-parse.ts";

export interface Plan {
  names: readonly Participant[];
  boxes: readonly { width: number; height: number }[];
  columns: readonly number[];
  placed: readonly { row: Row; y: number; height: number; number: number }[];
  index: ReadonlyMap<string, number>;
  headerHeight: number;
  margin: number;
  footerTop: number;
  bodyEnd: number;
  loopWidth: number;
  small: number;
}

export function paintSequence(canvas: Canvas, look: Look, plan: Plan, s: number): void {
  const { palette } = look;
  const { columns, small } = plan;
  const sub = { color: palette.subtle };
  const strokeBox = { paint: { color: palette.accent }, width: 0.9 * s };

  // Lifelines under everything.
  for (const x of columns)
    canvas.line(
      [
        [x, plan.margin + plan.headerHeight],
        [x, plan.footerTop],
      ],
      0.6 * s,
      { color: palette.border },
      [2.6 * s, 2 * s],
    );

  // Frames behind the messages they hold, found by pairing opens with closes.
  const stack: {
    at: number;
    block: string;
    text: string;
    frame: boolean;
    lo: number;
    hi: number;
  }[] = [];
  const frames: {
    y0: number;
    y1: number;
    block: string;
    text: string;
    lo: number;
    hi: number;
    splits: { y: number; text: string }[];
  }[] = [];
  const open: typeof frames = [];
  for (const { row, y, height } of plan.placed) {
    const touch = (id: string) => {
      const at = plan.index.get(id);
      if (at === undefined) return;
      for (const one of stack) {
        one.lo = Math.min(one.lo, at);
        one.hi = Math.max(one.hi, at);
      }
    };
    if (row.kind === "open") {
      stack.push({
        at: y,
        block: row.block,
        text: row.text,
        frame: row.frame,
        lo: Number.POSITIVE_INFINITY,
        hi: -1,
      });
      open.push({ y0: y, y1: y, block: row.block, text: row.text, lo: 0, hi: 0, splits: [] });
    } else if (row.kind === "branch")
      open[open.length - 1]?.splits.push({ y: y + height / 2, text: row.text });
    else if (row.kind === "close") {
      const top = stack.pop();
      const frame = open.pop();
      if (top && frame && top.frame && top.hi >= 0)
        frames.push({ ...frame, y1: y + height / 2, lo: top.lo, hi: top.hi });
    } else if (row.kind === "message") {
      touch(row.from);
      touch(row.to);
    } else if (row.kind === "note") for (const id of row.over) touch(id);
  }
  for (const frame of frames) {
    const x0 = (columns[frame.lo] ?? 0) - (plan.boxes[frame.lo]?.width ?? 0) / 2 - 2 * s;
    const x1 = (columns[frame.hi] ?? 0) + (plan.boxes[frame.hi]?.width ?? 0) / 2 + 2 * s;
    const top = frame.y0 + 2 * s;
    canvas.shape(
      box((x0 + x1) / 2, (top + frame.y1) / 2, (x1 - x0) / 2, (frame.y1 - top) / 2, 2 * s),
      [x0, top, x1, frame.y1],
      undefined,
      { paint: { color: palette.subtle, opacity: 0.8 }, width: 0.6 * s },
    );
    const tab = measure(frame.block, small);
    canvas.shape(
      box(
        x0 + (tab.width + 8 * s) / 2,
        top + (tab.height + 5 * s) / 2,
        (tab.width + 8 * s) / 2,
        (tab.height + 5 * s) / 2,
        1.5 * s,
      ),
      [x0, top, x0 + tab.width + 8 * s, top + tab.height + 5 * s],
      { color: palette.raised },
      { paint: { color: palette.subtle, opacity: 0.8 }, width: 0.6 * s },
    );
    canvas.text(frame.block, x0 + 4 * s, top + 2.5 * s, small, { color: palette.accent });
    if (frame.text !== "")
      canvas.text(`[${frame.text}]`, x0 + tab.width + 12 * s, top + 2.5 * s, small, sub);
    for (const split of frame.splits) {
      canvas.line(
        [
          [x0, split.y],
          [x1, split.y],
        ],
        0.6 * s,
        { color: palette.subtle, opacity: 0.8 },
        [2.6 * s, 2 * s],
      );
      if (split.text !== "")
        canvas.text(`[${split.text}]`, x0 + 4 * s, split.y + 2 * s, small, sub);
    }
  }

  // Activation bars.
  const active = new Map<string, number[]>();
  const bars: { x: number; y0: number; y1: number; depth: number }[] = [];
  const start = (who: string, y: number) => active.set(who, [...(active.get(who) ?? []), y]);
  const stop = (who: string, y: number) => {
    const list = active.get(who) ?? [];
    const from = list.pop();
    if (from !== undefined)
      bars.push({ x: columns[plan.index.get(who) ?? 0] ?? 0, y0: from, y1: y, depth: list.length });
  };
  for (const { row, y, height } of plan.placed) {
    const line = y + height - 4 * s;
    if (row.kind === "message") {
      if (row.activate) start(row.to, line);
      if (row.deactivate) stop(row.from, line);
    } else if (row.kind === "activate") start(row.who, y);
    else if (row.kind === "deactivate") stop(row.who, y);
  }
  for (const [who, list] of active)
    for (const from of list)
      bars.push({
        x: columns[plan.index.get(who) ?? 0] ?? 0,
        y0: from,
        y1: plan.bodyEnd,
        depth: 0,
      });
  for (const bar of bars) {
    const hw = 2.4 * s;
    const cx = bar.x + bar.depth * 2.4 * s;
    canvas.shape(
      box(cx, (bar.y0 + bar.y1) / 2, hw, (bar.y1 - bar.y0) / 2, 1 * s),
      [cx - hw, bar.y0, cx + hw, bar.y1],
      { color: palette.raised },
      { paint: { color: palette.accent }, width: 0.6 * s },
    );
  }

  // Messages and notes.
  for (const { row, y, height, number } of plan.placed) {
    if (row.kind === "message") paintMessage(canvas, look, plan, row, y, height, number, s);
    else if (row.kind === "note") {
      const first = plan.index.get(row.over[0] as string) ?? 0;
      const last = plan.index.get(row.over[row.over.length - 1] as string) ?? first;
      const size = measure(row.text, small);
      const w = size.width + 10 * s;
      const h = size.height + 8 * s;
      const cx =
        row.side === "over"
          ? ((columns[first] ?? 0) + (columns[last] ?? 0)) / 2
          : row.side === "left"
            ? (columns[first] ?? 0) - 12 * s - w / 2
            : (columns[last] ?? 0) + 12 * s + w / 2;
      const width =
        row.side === "over" && first !== last
          ? Math.max(w, (columns[last] ?? 0) - (columns[first] ?? 0) + 14 * s)
          : w;
      const cy = y + 3 * s + h / 2;
      canvas.shape(
        box(cx, cy, width / 2, h / 2, 2 * s),
        [cx - width / 2, cy - h / 2, cx + width / 2, cy + h / 2],
        { color: palette.raised },
        { paint: { color: palette.border }, width: 0.7 * s },
      );
      canvas.text(row.text, cx, cy - size.height / 2, small, { color: palette.ink }, "center");
    }
  }

  // Participants, at the top and again at the bottom.
  for (const [i, one] of plan.names.entries()) {
    const size = plan.boxes[i] as { width: number; height: number };
    for (const top of [plan.margin, plan.footerTop]) {
      const cx = columns[i] ?? 0;
      const cy = top + plan.headerHeight / 2;
      canvas.shape(
        box(cx, cy, size.width / 2, size.height / 2, one.actor ? size.height / 2 : 3 * s),
        [cx - size.width / 2, cy - size.height / 2, cx + size.width / 2, cy + size.height / 2],
        { color: palette.surface },
        strokeBox,
      );
      canvas.text(
        one.label,
        cx,
        cy - measure(one.label, s).height / 2,
        s,
        { color: palette.ink },
        "center",
      );
    }
  }
}

function paintMessage(
  canvas: Canvas,
  look: Look,
  plan: Plan,
  row: Message,
  y: number,
  height: number,
  number: number,
  s: number,
): void {
  const { palette } = look;
  const { small } = plan;
  const a = plan.columns[plan.index.get(row.from) ?? 0] ?? 0;
  const b = plan.columns[plan.index.get(row.to) ?? 0] ?? 0;
  const text = number > 0 ? `${number}. ${row.text}` : row.text;
  const color = { color: palette.subtle };
  const dash: readonly [number, number] | undefined = row.dashed ? [3 * s, 2.2 * s] : undefined;
  const size = measure(text === "" ? "X" : text, small);
  const baseline = y + height - 4 * s;
  if (row.from === row.to) {
    const r = plan.loopWidth;
    const top = y + height - 12 * s;
    const path: Point[] = [
      [a, top],
      [a + r, top],
      [a + r, top + 9 * s],
      [a + 3 * s, top + 9 * s],
    ];
    canvas.line(path, 0.9 * s, color, dash);
    canvas.arrow([a, top + 9 * s], -1, 0, 4.8 * s, color);
    if (text !== "")
      canvas.text(text, a + r + 3 * s, top + 4.5 * s - size.height / 2, small, {
        color: palette.ink,
      });
    return;
  }
  const dir = Math.sign(b - a) || 1;
  const reserve = row.head === "filled" ? 4.2 * s : row.head === "open" ? 2 * s : 0;
  canvas.line(
    [
      [a, baseline],
      [b - dir * reserve, baseline],
    ],
    0.9 * s,
    color,
    dash,
  );
  if (row.head === "filled") canvas.arrow([b, baseline], dir, 0, 5.2 * s, color);
  else if (row.head === "open") {
    canvas.line(
      [
        [b - dir * 4.5 * s, baseline - 2.4 * s],
        [b, baseline],
        [b - dir * 4.5 * s, baseline + 2.4 * s],
      ],
      0.9 * s,
      color,
    );
  } else if (row.head === "cross") {
    const r = 2.2 * s;
    canvas.line(
      [
        [b - dir * r * 2, baseline - r],
        [b, baseline + r],
      ],
      0.9 * s,
      color,
    );
    canvas.line(
      [
        [b - dir * r * 2, baseline + r],
        [b, baseline - r],
      ],
      0.9 * s,
      color,
    );
  }
  if (text !== "")
    canvas.text(text, (a + b) / 2, y + 3 * s, small, { color: palette.ink }, "center");
}
