import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { asciiSafe } from "../tool-cards/card.tsx";

export interface Option {
  readonly id: string;
  readonly label: string;
  readonly sub: string;
}

const ROWS = 9;
const NAME_MAX = 44;
const NOTE_MIN_COLUMNS = 40;

const fit = (text: string, width: number): string =>
  text.length > width ? `${text.slice(0, Math.max(0, width - 1))}\u2026` : text;

/** The choices under the prompt: nine rows scrolling with the cursor, the chosen one on a raised band. */
export function CliList({
  items,
  at,
  columns,
}: {
  readonly items: readonly Option[];
  readonly at: number;
  readonly columns: number;
}): ReactElement {
  const { config } = useEnvironment();
  const bar = asciiSafe(config.appearance.ascii, "\u258c", "|");
  const top = Math.min(Math.max(0, at - 4), Math.max(0, items.length - ROWS));
  const longest = items.reduce((n, o) => Math.max(n, o.label.length), 0);
  const name = Math.min(longest, NAME_MAX, Math.floor(columns / 2));
  return (
    <div className="flex flex-col w-full">
      {items.slice(top, top + ROWS).map((option, i) => {
        const here = top + i === at;
        return (
          <div
            key={option.id}
            data-testid={`onboarding-option-${option.id}`}
            className={`flex flex-row w-full ${here ? "bg-selected" : ""}`}
          >
            <span className="shrink-0 whitespace-pre font-bold text-primary">
              {here ? ` ${bar}` : "  "}
            </span>
            <span className={`shrink-0 whitespace-pre ${here ? "font-bold" : ""}`}>
              {` ${fit(option.label, name).padEnd(name)}`}
            </span>
            {columns >= NOTE_MIN_COLUMNS && (
              <span className="flex-1 min-w-0 truncate whitespace-pre text-subtle">
                {` ${option.sub}`}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
