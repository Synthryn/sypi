import type { ComponentProps, ReactElement } from "react";
import { CodeBlock, Markdown } from "@synthryn/sytui";
import { cutCode, splitLong, textPieces } from "./long-text.ts";

/** Markdown makes several elements per line and a frame holds 65,536, so a longer text is drawn plain. */
const MARKDOWN_LINES = 5_000;

/** Whether a text has too many lines to be drawn as markdown. */
export const isVeryLong = (text: string): boolean => {
  let at = -1;
  for (let seen = 0; seen < MARKDOWN_LINES; seen++) {
    at = text.indexOf("\n", at + 1);
    if (at === -1) return false;
  }
  return true;
};

/** Plain text of any length that the mouse can select, in spans: a font face set on a paragraph does not reach its text. */
export function LongText({
  text,
  className = "break-words",
}: {
  readonly text: string;
  readonly className?: string;
}): ReactElement {
  const pieces = textPieces(text);
  if (pieces.length === 1)
    return (
      <span selectable className={className}>
        {text}
      </span>
    );
  return (
    <div className="flex flex-col">
      {pieces.map((piece, at) => (
        // Pieces have no identity but their position. In a fold that is opening they must keep their
        // height: squeezed, too many of them would be on screen at once.
        <span key={at} selectable className={`shrink-0 ${className}`}>
          {piece}
        </span>
      ))}
    </div>
  );
}

/** `Markdown` for a text of any length. */
export function LongMarkdown(props: ComponentProps<typeof Markdown>): ReactElement {
  if (isVeryLong(props.source)) return <LongText text={props.source} />;
  return <Markdown {...props} source={splitLong(props.source)} />;
}

/** `CodeBlock` for code with lines of any length. */
export function LongCode(props: ComponentProps<typeof CodeBlock>): ReactElement {
  return <CodeBlock {...props} code={cutCode(props.code)} />;
}
