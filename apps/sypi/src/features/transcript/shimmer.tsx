import type { ReactElement } from "react";
import { graphemes } from "../../text/graphemes.ts";

/**
 * Draws `text` letter by letter with one bright letter at `frame`, sweeping along it with a pause
 * at the end. `className` is the text's own look (every letter carries it).
 */
export function Shimmer({
  text,
  frame,
  className,
}: {
  readonly text: string;
  readonly frame: number;
  readonly className: string;
}): ReactElement {
  const letters = graphemes(text);
  const at = frame % (letters.length + 3);
  return (
    <div className="flex flex-row">
      {letters.map((letter, index) => (
        <span key={index} className={index === at ? `${className} text-primary` : className}>
          {letter}
        </span>
      ))}
    </div>
  );
}
