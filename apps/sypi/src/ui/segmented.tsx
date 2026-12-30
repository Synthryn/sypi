import type { ReactElement } from "react";
import { ToggleButton, ToggleButtonGroup, useRenderContext } from "@synthryn/sytui";
import type { IconId } from "../theme/tokens.ts";
import { graphemes } from "../text/graphemes.ts";
import { Icon } from "./icon.tsx";
import { useMetrics } from "./metrics.ts";
import { gap, gapY, px } from "./space.ts";
import { testIdKey } from "./test-id.ts";

interface Segment {
  readonly id: string;
  readonly label: string;
  readonly icon?: IconId;
}

/** Cells a segment takes: its words, an icon, two columns of padding either side, the tap-target floor. */
const segmentCells = (segment: Segment, minColumns: number): number =>
  Math.max(minColumns, graphemes(segment.label).length + (segment.icon === undefined ? 0 : 3) + 4);

/** The segments split into lines that each fit `width` cells (at least one segment to a line). */
function lines(segments: readonly Segment[], width: number, minColumns: number): Segment[][] {
  const out: Segment[][] = [];
  let used = 0;
  for (const segment of segments) {
    const cells = segmentCells(segment, minColumns);
    const last = out.at(-1);
    if (last === undefined || used + cells > width) {
      out.push([segment]);
      used = cells;
    } else {
      last.push(segment);
      used += cells;
    }
  }
  return out;
}

/**
 * A few exclusive choices side by side, one row tall and marked like a `TabStrip`'s tab: the chosen
 * one has the selected fill. One is always chosen. Choices
 * that do not fit the window's width go on further lines, never off its edge.
 */
export function Segmented({
  segments,
  value,
  onChange,
  label,
  sunk = false,
  compact = false,
  testId,
  width,
}: {
  readonly segments: readonly Segment[];
  readonly value: string;
  readonly onChange: (id: string) => void;
  readonly label: string;
  /** On a card (surface tone): the control sinks to the canvas colour like a field, so it reads as one control. */
  readonly sunk?: boolean;
  /** A toolbar tab strip: its fill hugs the label (a cell inset on pixels, a cap on cells). */
  readonly compact?: boolean;
  /** `<area>-<thing>`: the segments are `<testId>-<segment id>`; defaults to `segment-<label>`. */
  readonly testId?: string;
  /** Cells the choices have, where that is less than the window: a column of a dialog. */
  readonly width?: number;
}): ReactElement {
  const metrics = useMetrics();
  const { columns } = useRenderContext().viewport;
  const rows = lines(
    segments,
    width ?? columns - 2 * metrics.page,
    compact ? 0 : metrics.minColumns,
  );
  const inset = px(compact ? 1 : 2);
  const segmentClass = `flex flex-row items-center justify-center ${gap(1)} ${inset} ${compact ? "" : `min-w-[${metrics.minColumns}ch]`} min-h-[${metrics.touch ? metrics.buttonRows : 1}rem] rounded-control text-ink data-[selected]:bg-selected data-[selected]:font-semibold data-[hovered]:bg-raised data-[focus-visible]:ring-2 data-[focus-visible]:ring-ring`;
  const track = sunk ? "bg-canvas" : "bg-surface";
  return (
    <div className={`flex flex-col ${gapY(0)}`}>
      {rows.map((line) => {
        return (
          <ToggleButtonGroup
            key={line.map((segment) => segment.id).join()}
            aria-label={label}
            selectionMode="single"
            disallowEmptySelection={rows.length === 1}
            selectedKeys={line.some((segment) => segment.id === value) ? [value] : []}
            onSelectionChange={(keys) => {
              const next = [...keys][0];
              if (next !== undefined) onChange(next);
            }}
            className={() =>
              `flex flex-row shrink-0 self-start ${track} rounded-control ${compact ? `${gap(1)} ring-1 ring-inset ring-border` : ""}`
            }
          >
            {line.map((segment) => (
              <ToggleButton
                key={segment.id}
                id={segment.id}
                aria-label={segment.label}
                data-testid={`${testId ?? `segment-${testIdKey(label)}`}-${testIdKey(segment.id)}`}
                className={() => segmentClass}
              >
                <>
                  {segment.icon === undefined ? null : <Icon name={segment.icon} />}
                  <span>{segment.label}</span>
                </>
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        );
      })}
    </div>
  );
}
