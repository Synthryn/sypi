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

/**
 * The mockup's soft box: half a row of fill above and below the body, drawn with half blocks in the
 * fill's colour. The box sits a cell in from its container and the text a cell inside it. ASCII has no half blocks: the
 * body alone.
 *
 * shortcut: the box sits on whole cells; the mockup's sides land half a cell in, which a cell grid
 * cannot place, so its left and right edges differ by half a cell.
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
    <div className="flex flex-col mx-col-1">
      <HalfRow glyph="▄" />
      <div className={body}>{children}</div>
      <HalfRow glyph="▀" />
    </div>
  );
}
