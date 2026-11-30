// The graph is drawn with the client's diagram canvas (anti-aliased shapes, built-in font, PNG
// encoder): nothing is downloaded and no image library is needed.
import { Canvas, box, ellipse } from "../../../apps/sypi/src/features/diagrams/engine/canvas.ts";
import { ADVANCE, GLYPH_HEIGHT } from "../../../apps/sypi/src/features/diagrams/engine/font.ts";
import type { Configuration } from "./config.ts";
import type { Row } from "./lanes.ts";
import { age, type Ref } from "./log.ts";
import { lanesShown } from "./text.ts";

const THEMES = {
  dark: {
    canvas: "#191919",
    ink: "#ededed",
    subtle: "#9a9a9a",
    raised: "#2a2a2e",
    chipText: "#ffffff",
    head: "#2e9e5b",
    branch: "#3b73d9",
    remote: "#6b7280",
    tag: "#b8860b",
  },
  light: {
    canvas: "#f5f2ec",
    ink: "#1d1b18",
    subtle: "#6d675e",
    raised: "#e4dfd5",
    chipText: "#ffffff",
    head: "#237a47",
    branch: "#2f5fb8",
    remote: "#6b7280",
    tag: "#9a6f08",
  },
} as const;
const PAD = 10;
const GAP = 12;
const MIN_SUBJECT = 12;

/** Text that fits `room` characters, cut with two dots. */
function fit(text: string, room: number): string {
  if (text.length <= room) return text;
  return room < 4 ? text.slice(0, Math.max(0, room)) : `${text.slice(0, room - 2)}..`;
}

export interface Picture {
  readonly png: Buffer;
  readonly width: number;
  readonly height: number;
}

/** The commit graph as a PNG: lanes on the left, then hash, refs as chips, subject, author and age. */
export function graphPicture(
  rows: readonly Row[],
  config: Configuration,
  nowSeconds: number,
  selected: string | undefined,
): Picture {
  const theme = THEMES[config.theme];
  const rowH = config.rowHeight;
  const width = config.imageWidth;
  const height = rows.length * rowH + 8;
  const canvas = new Canvas({ width, height }, 1, theme.canvas);
  const shown = lanesShown(rows, config);
  const laneX = (lane: number) => PAD + (Math.min(lane, shown - 1) + 0.5) * config.laneWidth;
  const colour = (index: number) =>
    config.laneColors[index % config.laneColors.length] ?? "#888888";
  const size = rowH * 0.058;
  const cw = ADVANCE * size;
  const chipSize = size * 0.85;
  const radius = Math.max(3, config.laneWidth * 0.28);
  const textStart = PAD + shown * config.laneWidth + GAP;
  const timeWidth = config.showTime ? (config.timeStyle === "date" ? 10 : 9) * cw : 0;
  const authorChars = config.showAuthor
    ? Math.min(18, Math.max(0, ...rows.map((row) => row.commit.author.length)))
    : 0;
  const authorWidth = authorChars * cw;
  const authorX = width - PAD - timeWidth - (timeWidth > 0 ? GAP : 0) - authorWidth;
  const subjectEnd = authorX - (authorWidth > 0 ? GAP : 0);
  const chipFill = (ref: Ref) => (ref.current ? theme.head : theme[ref.kind]);

  rows.forEach((row, index) => {
    const top = 4 + index * rowH;
    const centre = top + rowH / 2;
    const x = laneX(row.lane);
    const bottom = top + rowH;
    if (row.commit.hash === selected)
      canvas.shape(box(width / 2, centre, width / 2, rowH / 2), [0, top, width, bottom], {
        color: theme.raised,
      });
    for (const { lane, color } of row.through)
      canvas.line(
        [
          [laneX(lane), top],
          [laneX(lane), bottom],
        ],
        2,
        { color: colour(color) },
      );
    if (row.above)
      canvas.line(
        [
          [x, top],
          [x, centre],
        ],
        2,
        { color: colour(row.color) },
      );
    if (row.below)
      canvas.line(
        [
          [x, centre],
          [x, bottom],
        ],
        2,
        { color: colour(row.color) },
      );
    for (const { lane, color } of row.forks)
      canvas.line(
        [
          [x, centre],
          [laneX(lane), bottom],
        ],
        2,
        { color: colour(color) },
      );
    const merge = row.commit.parents.length > 1;
    const area = [x - radius, centre - radius, x + radius, centre + radius] as const;
    canvas.shape(
      ellipse(x, centre, radius, radius),
      area,
      { color: merge ? theme.canvas : colour(row.color) },
      merge ? { paint: { color: colour(row.color) }, width: 2 } : undefined,
    );
    if (row.commit.hash === selected)
      canvas.shape(
        ellipse(x, centre, radius + 3, radius + 3),
        [x - 8, centre - 8, x + 8, centre + 8],
        undefined,
        {
          paint: { color: theme.ink },
          width: 1.5,
        },
      );

    const textTop = centre - (GLYPH_HEIGHT * size) / 2;
    let at = textStart;
    canvas.text(row.commit.hash.slice(0, config.hashLength), at, textTop, size, {
      color: theme.subtle,
    });
    at += (config.hashLength + 2) * cw;
    if (config.showRefs) {
      const chipH = rowH * 0.7;
      const refs = row.commit.refs;
      for (const [position, ref] of refs.entries()) {
        const label = fit(ref.name, 24);
        const chipW = label.length * ADVANCE * chipSize + 10;
        if (at + chipW > subjectEnd - MIN_SUBJECT * cw) {
          canvas.text(`+${refs.length - position}`, at, textTop, size, { color: theme.subtle });
          at += 4 * cw;
          break;
        }
        canvas.shape(
          box(at + chipW / 2, centre, chipW / 2, chipH / 2, chipH / 2),
          [at, centre - chipH / 2, at + chipW, centre + chipH / 2],
          { color: chipFill(ref) },
        );
        canvas.text(label, at + 5, centre - (GLYPH_HEIGHT * chipSize) / 2, chipSize, {
          color: theme.chipText,
        });
        at += chipW + 5;
      }
    }
    canvas.text(fit(row.commit.subject, Math.floor((subjectEnd - at) / cw)), at, textTop, size, {
      color: theme.ink,
    });
    if (authorChars > 0)
      canvas.text(fit(row.commit.author, authorChars), authorX, textTop, size, {
        color: theme.subtle,
      });
    if (timeWidth > 0)
      canvas.text(
        age(row.commit.at, nowSeconds, config.timeStyle),
        width - PAD,
        textTop,
        size,
        { color: theme.subtle },
        "right",
      );
  });
  return { png: canvas.png(), width: canvas.width, height: canvas.height };
}
