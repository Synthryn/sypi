import type { ReactElement, ReactNode } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { columnWidths, segmentsOf, type Segment, type Tone } from "./text.ts";
import { useTones } from "./tones.ts";

const CHIPS: Readonly<Record<Tone, string>> = {
  success: "bg-success-soft text-success",
  danger: "bg-danger-soft text-danger",
  warning: "bg-warning-soft text-warning",
  info: "bg-info-soft text-info",
};

/** A small proportional label on a soft background, coloured by what it says. */
export function Chip({
  tone,
  children,
}: {
  readonly tone: Tone | "neutral";
  readonly children: ReactNode;
}): ReactElement {
  const { theme } = useEnvironment();
  const look = tone === "neutral" ? "bg-raised text-subtle" : CHIPS[tone];
  return (
    <div className={`flex flex-row gap-1 px-1 shrink-0 ${look} ${theme.radius.control}`}>
      {typeof children === "string" ? <span>{children}</span> : children}
    </div>
  );
}

/** A glyph and its word in two parts: a symbol the text font lacks must not change the word's font. */
export function Glyphed({ text }: { readonly text: string }): ReactElement {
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
  return (
    <div className="flex flex-row flex-wrap items-center gap-1">
      {parts.map((part: Segment, at) =>
        part.tone === undefined ? (
          <span key={at} className="text-ink break-words">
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

/** Rows in columns that line up: each column is as wide as its longest cell. */
export function Grid({
  header = [],
  rows,
}: {
  readonly header?: readonly string[];
  readonly rows: readonly (readonly string[])[];
}): ReactElement {
  const widths = columnWidths(rows, header);
  const last = widths.length - 1;
  const row = (cells: readonly string[], head: boolean): ReactElement => (
    <div className="flex flex-row gap-2">
      {widths.map((width, at) => (
        <div
          key={at}
          className={at === last ? "flex-1 min-w-0" : "shrink-0"}
          style={at === last ? undefined : { width: `${width}rem` }}
        >
          {head ? (
            <span className="text-subtle">{cells[at] ?? ""}</span>
          ) : (
            <Line text={cells[at] ?? ""} />
          )}
        </div>
      ))}
    </div>
  );
  return (
    <div className="flex flex-col">
      {header.length > 0 && row(header, true)}
      {rows.map((cells, at) => (
        <div key={at}>{row(cells, false)}</div>
      ))}
    </div>
  );
}
