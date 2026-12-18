import type { ReactElement, ReactNode } from "react";

/** A row of half blocks in a fill's colour, clipped to the width: half a row of a box's edge. */
export function HalfRow({
  glyph,
  tone = "text-raised",
}: {
  readonly glyph: string;
  readonly tone?: string;
}): ReactElement {
  return (
    <div className={`relative h-1 shrink-0 overflow-hidden ${tone}`}>
      <div className="absolute inset-0 whitespace-pre">{glyph.repeat(400)}</div>
    </div>
  );
}

/** The fill a box is drawn in: the text colour of its half blocks and the background of its body. */
const FILLS = {
  raised: { text: "text-raised", bg: "bg-raised" },
  overlay: { text: "text-overlay", bg: "bg-overlay" },
} as const;
type Fill = keyof typeof FILLS;

/** A one-cell column of half blocks the height of its row: the box's left (▐) or right (▌) bar. */
function Side({ glyph, fill }: { readonly glyph: string; readonly fill: Fill }): ReactElement {
  return (
    <div
      className={`relative shrink-0 overflow-hidden ${FILLS[fill].text}`}
      style={{ width: "1ch" }}
    >
      <div className="absolute inset-0 whitespace-pre">{`${glyph}\n`.repeat(200)}</div>
    </div>
  );
}

/** A box's top or bottom edge: half a row of fill, its two ends quadrants so the sides sit half a cell in. */
function Edge({ top, fill }: { readonly top: boolean; readonly fill: Fill }): ReactElement {
  const [left, mid, right] = top ? ["▗", "▄", "▖"] : ["▝", "▀", "▘"];
  const tone = FILLS[fill].text;
  return (
    <div className="flex flex-row shrink-0">
      <div className="flex flex-col shrink-0" style={{ width: "1ch" }}>
        <HalfRow glyph={left} tone={tone} />
      </div>
      <div className="flex flex-col flex-1 min-w-0">
        <HalfRow glyph={mid} tone={tone} />
      </div>
      <div className="flex flex-col shrink-0" style={{ width: "1ch" }}>
        <HalfRow glyph={right} tone={tone} />
      </div>
    </div>
  );
}

/**
 * The mockup's soft box: half a row of fill above and below the body and half a cell at each side,
 * drawn with half blocks in the fill's colour, as the container is wide. The text sits a cell inside
 * the bars. ASCII has no half blocks: the body alone.
 */
export function ZenBox({
  ascii,
  fill = "raised",
  className = "",
  children,
}: {
  readonly ascii: boolean;
  /** The fill of the box: the composer's raised one, or the popups' overlay. */
  readonly fill?: Fill;
  /** Lays out the body's content. */
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement {
  const body = `${FILLS[fill].bg} px-col-1 ${className}`;
  if (ascii) return <div className={body}>{children}</div>;
  return (
    <div className="flex flex-col">
      <Edge top fill={fill} />
      <div className="flex flex-row">
        <Side glyph="▐" fill={fill} />
        <div className={`flex-1 min-w-0 ${body}`}>{children}</div>
        <Side glyph="▌" fill={fill} />
      </div>
      <Edge top={false} fill={fill} />
    </div>
  );
}
