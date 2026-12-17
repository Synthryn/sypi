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

/** A one-cell column of half blocks the height of its row: the box's left (▐) or right (▌) bar. */
function Side({ glyph }: { readonly glyph: string }): ReactElement {
  return (
    <div className="relative shrink-0 overflow-hidden text-raised" style={{ width: "1ch" }}>
      <div className="absolute inset-0 whitespace-pre">{`${glyph}\n`.repeat(200)}</div>
    </div>
  );
}

/** A box's top or bottom edge: half a row of fill, its two ends quadrants so the sides sit half a cell in. */
function Edge({ top }: { readonly top: boolean }): ReactElement {
  const [left, mid, right] = top ? ["▗", "▄", "▖"] : ["▝", "▀", "▘"];
  return (
    <div className="flex flex-row shrink-0">
      <div className="flex flex-col shrink-0" style={{ width: "1ch" }}>
        <HalfRow glyph={left} />
      </div>
      <div className="flex flex-col flex-1 min-w-0">
        <HalfRow glyph={mid} />
      </div>
      <div className="flex flex-col shrink-0" style={{ width: "1ch" }}>
        <HalfRow glyph={right} />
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
  className = "",
  children,
}: {
  readonly ascii: boolean;
  /** Lays out the body's content. */
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement {
  const body = `bg-raised px-col-1 ${className}`;
  if (ascii) return <div className={body}>{children}</div>;
  return (
    <div className="flex flex-col">
      <Edge top />
      <div className="flex flex-row">
        <Side glyph="▐" />
        <div className={`flex-1 min-w-0 ${body}`}>{children}</div>
        <Side glyph="▌" />
      </div>
      <Edge top={false} />
    </div>
  );
}
