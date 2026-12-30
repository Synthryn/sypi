import type { ReactElement } from "react";

/**
 * Characters the engine keeps on the terminal's cell grid: box drawing, blocks, geometric
 * shapes, symbols and dingbats (a check mark, a triangle), braille and private-use icons.
 * A span that holds one is drawn in the monospace face as a whole. The run keeps the spaces
 * around it: a proportional span drops its edge spaces, a cell-font one keeps them.
 */
const GRAPHIC = /(\s*[\u2500-\u27bf\u2800-\u28ff\ue000-\uf8ff]+\s*)/u;

export function splitGraphics(text: string): { text: string; graphic: boolean }[] {
  return text
    .split(GRAPHIC)
    .map((part, index) => ({ text: part, graphic: index % 2 === 1 }))
    .filter((part) => part.text !== "");
}

/**
 * Text in the proportional face with its glyphs (status marks, fold triangles, rules) as
 * spans of their own, so the words around them keep the face every other line has.
 */
export function Prose({
  text,
  className = "",
}: {
  readonly text: string;
  readonly className?: string;
}): ReactElement {
  const parts = splitGraphics(text);
  if (!parts.some((part) => part.graphic)) return <span className={className}>{text}</span>;
  return (
    <div className="flex flex-row min-w-0">
      {/* The space between a sign and its words is one of these parts' own. */}
      {parts.map((part, index) => (
        <span
          key={index}
          className={part.graphic ? className : `${className} truncate whitespace-pre`}
        >
          {part.text}
        </span>
      ))}
    </div>
  );
}
