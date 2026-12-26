import type { ReactElement } from "react";
import type { FindTone } from "../../config/domains/find.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { cutLine, textPieces, UNBROKEN } from "../../ui/long-text.ts";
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

/** Each match drawn costs several elements and a frame holds 65,536, so only this many are shown. */
const SHOWN_MATCHES = 500;

/** The matches to draw: all of them, or the ones around the current match (else the first ones). */
function shownMatches({ ranges, current = 0 }: Found): { first: number; ranges: readonly Range[] } {
  const first = Math.max(0, Math.min(current - SHOWN_MATCHES / 2, ranges.length - SHOWN_MATCHES));
  return { first, ranges: ranges.slice(first, first + SHOWN_MATCHES) };
}

/** The line `[from, to)` of the text cut at the edges of the matches that touch it. */
function pieces(
  text: string,
  from: number,
  to: number,
  { first, ranges }: ReturnType<typeof shownMatches>,
): Piece[] {
  const out: Piece[] = [];
  let at = from;
  ranges.forEach(([start, end], index) => {
    const mark = first + index;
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
  const matches = shownMatches(found);
  const rows: ReactElement[] = [];
  // Neighbouring lines without a match share an element, or a long text would need one per line.
  let plain: string[] = [];
  let plainCode = false;
  const flush = (): void => {
    if (plain.length === 0) return;
    for (const piece of textPieces(plain.join("\n")))
      rows.push(
        plainCode ? (
          <div key={rows.length} className="flex flex-row">
            <span className={theme.typography.mono}>{piece}</span>
          </div>
        ) : (
          <span key={rows.length}>{piece}</span>
        ),
      );
    plain = [];
  };
  let offset = 0;
  let fenced = false;
  const drawPart = (line: string, from: number, code: boolean, fence: boolean): ReactElement => {
    const row = rows.length;
    const parts = pieces(text, from, from + line.length, matches);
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
  };
  for (const line of text.split("\n")) {
    const fence = /^\s*(```|~~~)/u.test(line);
    const code = fenced || fence;
    if (fence) fenced = !fenced;
    for (const part of cutLine(line, code ? UNBROKEN : undefined)) {
      const from = offset;
      offset += part.length;
      const marked = matches.ranges.some(([start, end]) => start < offset && end > from);
      if (marked || fence) {
        flush();
        rows.push(drawPart(part, from, code, fence));
      } else {
        if (plainCode !== code) flush();
        plainCode = code;
        plain.push(part);
      }
    }
    offset++;
  }
  flush();
  return <div className="flex flex-col">{rows}</div>;
}
