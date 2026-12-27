import { memo, useContext, type ReactElement } from "react";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Refocus } from "../../ui/index.ts";
import { bucketKinds, type EventKind, type Visible } from "./model.ts";
import { asciiGlyph, toneOf } from "./present.ts";
import type { Frame } from "./state.ts";

/** One cell of the strip; only the cell under the cursor changes on a step, so the others are not redrawn. */
const Cell = memo(function Cell({
  cell,
  cells,
  kind,
  active,
  visible,
  select,
}: {
  readonly cell: number;
  readonly cells: number;
  readonly kind: EventKind;
  readonly active: boolean;
  readonly visible: Visible;
  readonly select: (id: string) => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const refocus = useContext(Refocus);
  const t = config.replay;
  const ascii = config.appearance.ascii;
  const cursorGlyph = asciiGlyph(t.cursor, ascii, "#");
  const cellGlyph = asciiGlyph(t.cell, ascii, "-");
  return (
    <button
      data-testid={`replay-cell-${cell}`}
      className={active ? "text-ink bg-selected" : toneOf(t, kind)}
      onClick={() => {
        const first = visible.list[Math.floor((cell * visible.list.length) / cells)];
        if (first !== undefined) select(first.id);
        refocus();
      }}
    >
      <span className={theme.typography.mono}>{active ? cursorGlyph : cellGlyph}</span>
    </button>
  );
});

/** A strip with a cell per run of events, coloured by what the run holds; pressing a cell selects its first event. */
export function Scrubber({
  frame,
  select,
}: {
  readonly frame: Frame;
  readonly select: (id: string) => void;
}): ReactElement | null {
  const { config } = useEnvironment();
  const t = config.replay;
  const { list } = frame.visible;
  if (t.scrubberCells === 0 || list.length === 0) return null;
  const kinds = bucketKinds(frame.visible, t.scrubberCells);
  const here = Math.floor((frame.at * kinds.length) / list.length);
  return (
    <div className="flex flex-row items-center gap-2 px-2">
      <div className="flex flex-row">
        {kinds.map((kind, cell) => (
          // Cells have no identity but their place in the strip.
          <Cell
            key={cell}
            cell={cell}
            cells={kinds.length}
            kind={kind}
            active={cell === here}
            visible={frame.visible}
            select={select}
          />
        ))}
      </div>
      <span className="text-subtle shrink-0">
        {fill(t.position, { n: frame.at + 1, total: list.length })}
      </span>
    </div>
  );
}
