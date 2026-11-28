import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { fill } from "../session-commands/model.ts";
import { bucketKinds } from "./model.ts";
import type { Frame } from "./state.ts";
import { toneOf } from "./present.ts";

/** A strip with a cell per run of events, coloured by what the run holds; pressing a cell selects its first event. */
export function Scrubber({
  frame,
  select,
}: {
  readonly frame: Frame;
  readonly select: (id: string) => void;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const t = config.replay;
  const { list } = frame.visible;
  if (t.scrubberCells === 0 || list.length === 0) return null;
  const kinds = bucketKinds(frame.visible, t.scrubberCells);
  const here = Math.floor((frame.at * kinds.length) / list.length);
  return (
    <div className="flex flex-row items-center gap-2 px-2">
      <div className={`flex flex-row ${theme.typography.mono}`}>
        {kinds.map((kind, cell) => (
          <button
            // Cells have no identity but their place in the strip.
            key={cell}
            className={cell === here ? "text-ink bg-selected" : toneOf(t, kind)}
            onClick={() => {
              const first = list[Math.floor((cell * list.length) / kinds.length)];
              if (first !== undefined) select(first.id);
            }}
          >
            {cell === here ? t.cursor : t.cell}
          </button>
        ))}
      </div>
      <span className="text-subtle shrink-0">
        {fill(t.position, { n: frame.at + 1, total: list.length })}
      </span>
    </div>
  );
}
