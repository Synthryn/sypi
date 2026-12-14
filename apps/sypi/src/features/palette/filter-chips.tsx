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

/**
 * Wrapping row of clickable filter chips (palette `@scope` filters, model provider filters).
 * Uses `ToggleButton` + `useCappedRow` so every chip renders pill-rounded on both pixel and cell
 * routes, wraps cleanly at narrow/phone widths with zero clipping, and highlights its active state
 * with the theme's `selected` surface.
 */
export function FilterChips({
  ariaLabel,
  items,
  activeId,
  onSelect,
  testId,
}: {
  readonly ariaLabel: string;
  readonly items: readonly FilterChipItem[];
  readonly activeId: string | undefined;
  readonly onSelect: (id: string) => void;
  readonly testId?: string;
}): ReactElement | null {
  const { theme } = useEnvironment();
  const chip = useCappedRow(CHIP_CLASS, "px-chip-x");
  if (items.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      {...(testId === undefined ? {} : { "data-testid": testId })}
      className={`flex flex-row flex-wrap items-center shrink-0 ${gap(1)}`}
    >
      {items.map((item) => {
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
  );
}
