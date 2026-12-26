import { useState, type ReactElement, type ReactNode } from "react";
import { useRenderContext, type DirectLayoutEvent } from "@synthryn/sytui";
import { columnWidths, lineWidth, segmentsOf, type Segment, type Tone } from "./text.ts";
import { useTones } from "./tones.ts";
import { TONE } from "../../ui/surfaces.tsx";

/** A small proportional label on a soft background, coloured by what it says. */
export function Chip({
  tone,
  children,
}: {
  readonly tone: Tone | "neutral";
  readonly children: ReactNode;
}): ReactElement {
  return (
    <div className={`flex flex-row gap-1 shrink-0 rounded-chip px-chip-x ${TONE[tone]}`}>
      {typeof children === "string" ? <span>{children}</span> : children}
    </div>
  );
}

/** A glyph and its word in two parts: a symbol the text font lacks must not change the word's font. */
function Glyphed({ text }: { readonly text: string }): ReactElement {
  const [glyph = "", ...rest] = text.split(" ");
  return (
    <>
      <span>{glyph}</span>
      {rest.length > 0 && <span>{rest.join(" ")}</span>}
    </>
  );
}

/** One line of a package's text: status glyphs and the word after them become chips. */
export function Line({ text }: { readonly text: string }): ReactElement {
  const tones = useTones();
  const parts = segmentsOf(text, tones);
  const first = parts[0];
  if (parts.length === 1 && first?.tone === undefined) {
    return <span className="text-ink break-words">{text}</span>;
  }
  // A glyph that starts a whole sentence stays on the sentence's first row instead of wrapping above it.
  const sentence =
    parts.length === 2 &&
    first?.tone !== undefined &&
    !first.text.includes(" ") &&
    parts[1]?.tone === undefined;
  return (
    <div className={`flex flex-row ${sentence ? "items-start" : "flex-wrap items-center"} gap-1`}>
      {parts.map((part: Segment, at) =>
        part.tone === undefined ? (
          <span key={at} className={`text-ink break-words ${sentence ? "min-w-0 flex-1" : ""}`}>
            {part.text}
          </span>
        ) : (
          <Chip key={at} tone={part.tone}>
            <Glyphed text={part.text} />
          </Chip>
        ),
      )}
    </div>
  );
}

const JUSTIFY = {
  left: "justify-start",
  right: "justify-end",
  center: "justify-center",
} as const;
/** Columns between two table columns. */
const COLUMN_GAP = 2;
/** Columns the window keeps from a table before its first measure: the panel's frame and padding. */
const FRAME_COLUMNS = 8;

/**
 * Rows in columns that line up: each column is as wide as its longest cell. When the columns do
 * not fit the width the table is given (a phone, a sidebar) each row becomes a card of
 * `label  value` lines instead, so nothing is cut off.
 */
export function Grid({
  header = [],
  rows,
  align = [],
}: {
  readonly header?: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly align?: readonly (keyof typeof JUSTIFY)[];
}): ReactElement {
  // Until the layout reports the real width, the window's is the best known: a table that cannot fit it never draws wide.
  const { columns } = useRenderContext().viewport;
  const [available, setAvailable] = useState<number>(columns - FRAME_COLUMNS);
  const tones = useTones();
  const widths = columnWidths(rows, header, undefined, (cell) => lineWidth(cell, tones));
  const last = widths.length - 1;
  const needed = widths.reduce((sum, width) => sum + width, 0) + COLUMN_GAP * last;
  const stacked = needed > available;
  const row = (cells: readonly string[], head: boolean): ReactElement => (
    <div className="flex flex-row gap-2">
      {widths.map((width, at) => {
        // A last column set to the left takes the rest; aligned otherwise, it keeps its own width
        // so a short table does not stretch to the panel's far edge.
        const fills = at === last && (align[at] ?? "left") === "left";
        return (
          <div
            key={at}
            className={`flex flex-row ${JUSTIFY[align[at] ?? "left"]} ${fills ? "flex-1 min-w-0" : "shrink-0"}`}
            style={fills ? undefined : { width: `${width}ch` }}
          >
            {head ? (
              <span className="text-subtle">{cells[at] ?? ""}</span>
            ) : (
              <Line text={cells[at] ?? ""} />
            )}
          </div>
        );
      })}
    </div>
  );
  return (
    <div
      className="flex flex-col w-full min-w-0"
      onLayoutChange={(event: DirectLayoutEvent) => setAvailable(event.contentRect.width)}
    >
      {stacked
        ? rows.map((cells, at) => (
            <div key={at} className={`flex flex-col ${at === 0 ? "" : "pt-1"}`}>
              {widths.map((_, column) => (
                <div key={column} className="flex flex-row gap-2">
                  {(header[column] ?? "") === "" ? null : (
                    <span className="shrink-0 text-subtle">{header[column]}</span>
                  )}
                  <div className="flex-1 min-w-0">
                    <Line text={cells[column] ?? ""} />
                  </div>
                </div>
              ))}
            </div>
          ))
        : null}
      {stacked ? null : header.length > 0 && row(header, true)}
      {stacked ? null : rows.map((cells, at) => <div key={at}>{row(cells, false)}</div>)}
    </div>
  );
}
