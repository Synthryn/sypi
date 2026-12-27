import { useCallback, useState, type ReactElement } from "react";
import type { DirectLayoutEvent } from "@synthryn/sytui";
import { Prose } from "../../text/prose.tsx";

/** A text to measure, under a key that stays the same while the text changes (a clock). */
export interface Ruled {
  readonly id: string;
  readonly text: string;
}

/** The drawn width in cells of each ruled text, by id, and the callback a `Ruler` reports to. */
export function useDrawnWidths(): {
  readonly widths: ReadonlyMap<string, number>;
  readonly report: (id: string, cells: number) => void;
} {
  const [widths, setWidths] = useState<ReadonlyMap<string, number>>(() => new Map());
  const report = useCallback((id: string, cells: number) => {
    setWidths((known) => (known.get(id) === cells ? known : new Map(known).set(id, cells)));
  }, []);
  return { widths, report };
}

/**
 * Lays the texts out in no room at all, to learn how wide the proportional face draws them.
 * It holds segments the bar dropped too, or one that fits after all could never come back.
 */
export function Ruler({
  texts,
  report,
}: {
  readonly texts: readonly Ruled[];
  readonly report: (id: string, cells: number) => void;
}): ReactElement {
  return (
    <div className="absolute flex flex-col items-start h-0 overflow-hidden">
      {texts.map(({ id, text }) => (
        <div
          key={id}
          className="flex flex-row shrink-0"
          onLayoutChange={(event: DirectLayoutEvent) => report(id, event.rect.width)}
        >
          <Prose text={text} />
        </div>
      ))}
    </div>
  );
}
