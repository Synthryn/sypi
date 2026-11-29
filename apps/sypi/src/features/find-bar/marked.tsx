import type { ReactElement } from "react";
import type { FindTone } from "../../config/domains/find.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { Found } from "./marks.ts";
import type { Range } from "./search.ts";

const MATCH: Readonly<Record<FindTone, string>> = {
  warning: "bg-warning-soft text-warning",
  info: "bg-info-soft text-info",
  success: "bg-success-soft text-success",
  danger: "bg-danger-soft text-danger",
  accent: "bg-selected text-ink",
};
const CURRENT: Readonly<Record<FindTone, string>> = {
  warning: "bg-warning text-canvas",
  info: "bg-info text-canvas",
  success: "bg-success text-canvas",
  danger: "bg-danger text-canvas",
  accent: "bg-accent text-on-accent",
};

/** A stretch of one line; `mark` is the index of the match it belongs to. */
interface Piece {
  readonly text: string;
  readonly mark: number | undefined;
}

/** The line `[from, to)` of the text cut at the edges of the matches that touch it. */
function pieces(text: string, from: number, to: number, ranges: readonly Range[]): Piece[] {
  const out: Piece[] = [];
  let at = from;
  ranges.forEach(([start, end], mark) => {
    if (end <= at || start >= to) return;
    const a = Math.max(start, at);
    const b = Math.min(end, to);
    if (a > at) out.push({ text: text.slice(at, a), mark: undefined });
    out.push({ text: text.slice(a, b), mark });
    at = b;
  });
  if (at < to) out.push({ text: text.slice(at, to), mark: undefined });
  return out;
}

/** Pieces regrouped into words, so a line can wrap between words but never inside a match. */
function words(line: readonly Piece[]): Piece[][] {
  const out: Piece[][] = [];
  let word: Piece[] = [];
  for (const piece of line) {
    for (const part of piece.text.split(/(\s+)/u)) {
      if (part === "") continue;
      if (/^\s+$/u.test(part)) {
        if (word.length > 0) out.push(word);
        word = [];
      } else word.push({ text: part, mark: piece.mark });
    }
  }
  if (word.length > 0) out.push(word);
  return out;
}

/**
 * A text block drawn while the find bar is searching: the text line by line (fenced code in the
 * code face) with every match shown on its colour and the current one on its own.
 */
export function MarkedText({
  text,
  found,
}: {
  readonly text: string;
  readonly found: Found;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const { matchTone, currentTone } = config.find;
  const look = (mark: number | undefined): string =>
    mark === undefined ? "" : mark === found.current ? CURRENT[currentTone] : MATCH[matchTone];
  let offset = 0;
  let fenced = false;
  const rows = text.split("\n").map((line, row) => {
    const from = offset;
    offset += line.length + 1;
    const fence = /^\s*(```|~~~)/u.test(line);
    const code = fenced || fence;
    if (fence) fenced = !fenced;
    const parts = pieces(text, from, from + line.length, found.ranges);
    const face = `${code ? theme.typography.mono : ""} ${fence ? "text-subtle" : ""}`;
    if (code || parts.length === 0) {
      return (
        <div key={row} className="flex flex-row">
          {parts.length === 0 && <span className={face}> </span>}
          {parts.map((part, at) => (
            <span key={at} className={`${face} ${look(part.mark)}`}>
              {part.text}
            </span>
          ))}
        </div>
      );
    }
    // A line without a match is one run, so it wraps and spaces as plain text does.
    if (parts.every((part) => part.mark === undefined)) return <span key={row}>{line}</span>;
    return (
      <div key={row} className="flex flex-row flex-wrap">
        {words(parts).map((word, index, all) => {
          // The space after a word is a character of the line, as in the markdown view; it joins an
          // unmarked last piece so a match's colour stops at the match.
          const space = index < all.length - 1;
          const last = word.at(-1);
          const joined = space && last?.mark === undefined;
          return (
            <div key={index} className="flex flex-row shrink-0">
              {word.map((part, at) => (
                <span key={at} className={`whitespace-pre ${look(part.mark)}`}>
                  {joined && part === last ? `${part.text} ` : part.text}
                </span>
              ))}
              {space && !joined && <span className="whitespace-pre"> </span>}
            </div>
          );
        })}
      </div>
    );
  });
  return <div className="flex flex-col">{rows}</div>;
}
