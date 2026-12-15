import type { ReactElement } from "react";
import { ToggleButton } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { useCappedRow } from "../../ui/rounded.tsx";
import { gap } from "../../ui/space.ts";

export interface FilterChipItem {
  readonly id: string;
  readonly label: string;
  readonly testId?: string;
}

const CHIP_CLASS =
  "flex flex-row items-center shrink-0 px-chip-x rounded-pill bg-surface text-subtle data-[hovered]:bg-selected data-[hovered]:text-ink data-[focus-visible]:bg-selected data-[focus-visible]:text-ink data-[selected]:bg-selected data-[selected]:text-ink";

/** Cells a chip takes in a row: its label, a column of padding each side and the gap after it. */
const chipCells = (item: FilterChipItem): number => item.label.length + 3;

/** `items` split into lines that each fit `width` cells (at least one chip to a line). */
export function chipRows(
  items: readonly FilterChipItem[],
  width: number,
  lead = "",
): readonly (readonly FilterChipItem[])[] {
  const rows: FilterChipItem[][] = [];
  let used = lead === "" ? 0 : lead.length + 1;
  for (const item of items) {
    const last = rows.at(-1);
    if (last === undefined) {
      rows.push([item]);
      used += chipCells(item);
    } else if (used + chipCells(item) - 1 > width) {
      rows.push([item]);
      used = chipCells(item);
    } else {
      last.push(item);
      used += chipCells(item);
    }
  }
  return rows;
}

/**
 * Wrapping row of clickable filter chips (palette `@scope` filters, model provider filters).
 * Uses `ToggleButton` + `useCappedRow` so every chip renders pill-rounded on both pixel and cell
 * routes, wraps cleanly at narrow/phone widths with zero clipping, and highlights its active state
 * with the theme's `selected` surface. Given `width`, it breaks the lines itself: a card whose
 * width the layout does not hand down would otherwise run the chips off its edge.
 */
export function FilterChips({
  ariaLabel,
  items,
  activeId,
  onSelect,
  testId,
  width,
  lead = "",
}: {
  readonly ariaLabel: string;
  readonly items: readonly FilterChipItem[];
  readonly activeId: string | undefined;
  readonly onSelect: (id: string) => void;
  readonly testId?: string;
  /** Cells the chips may span; they wrap into lines of at most this many. */
  readonly width?: number;
  /** Caption before the first chip, e.g. "Narrow with". */
  readonly lead?: string;
}): ReactElement | null {
  const { theme } = useEnvironment();
  const chip = useCappedRow(CHIP_CLASS, "px-chip-x");
  if (items.length === 0) return null;
  const lines = width === undefined ? [items] : chipRows(items, width, lead);
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className="flex flex-col shrink-0"
    >
      {lines.map((line, index) => (
        <div
          key={line.map((item) => item.id).join()}
          className={`flex flex-row flex-wrap items-center shrink-0 ${gap(1)}`}
        >
          {index === 0 && lead !== "" ? (
            <span className={`shrink-0 ${theme.typography.footnote}`}>{lead}</span>
          ) : null}
          {line.map((item) => {
            const selected = activeId === item.id;
            return (
              <ToggleButton
                key={item.id}
                id={item.id}
                isSelected={selected}
                aria-label={item.label}
                data-testid={item.testId ?? `filter-chip-${item.id}`}
                onPress={() => onSelect(item.id)}
                className={chip.className}
              >
                {(state) =>
                  chip.children(
                    state,
                    <span className={theme.typography.chrome}>{item.label}</span>,
                    "flex flex-row items-center shrink-0",
                  )
                }
              </ToggleButton>
            );
          })}
        </div>
      ))}
    </div>
  );
}
