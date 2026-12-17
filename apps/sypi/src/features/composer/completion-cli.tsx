import type { ReactElement } from "react";
import { Button as Pressable } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { asciiSafe } from "../tool-cards/card.tsx";
import type { Candidate } from "./providers.ts";

const bare = (label: string): string => (label.startsWith("/") ? label.slice(1) : label);

/** The minimal slash menu: rows under the prompt, the chosen one on a selected band with an accent edge, name then dim detail. */
export function CliCompletionList({
  matches,
  first,
  selected,
  rows,
  onPick,
}: {
  readonly matches: readonly Candidate[];
  readonly first: number;
  readonly selected: number;
  readonly rows: number;
  readonly onPick: (index: number) => void;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const bar = asciiSafe(config.appearance.ascii, "\u258c", "|");
  const glyphOf = (key: string): string =>
    (theme.icons as Readonly<Record<string, string>>)[key] ?? config.icons[key] ?? "";
  const shown = matches.slice(first, first + rows);
  const wide = Math.min(24, Math.max(0, ...shown.map((item) => bare(item.label).length)) + 1);
  return (
    <div className="flex flex-col">
      {shown.map((item, offset) => {
        const chosen = first + offset === selected;
        return (
          <Pressable
            key={item.key}
            aria-label={item.label}
            data-testid={`completion-item-${item.key}`}
            variant="quiet"
            size="sm"
            excludeFromTabOrder
            onPress={() => onPick(first + offset)}
            className={({ defaultClassName }) =>
              `${defaultClassName} flex flex-row items-center gap-1 w-full ${
                chosen ? "bg-selected text-ink" : "text-ink"
              }`
            }
          >
            <span className="shrink-0 text-accent">{chosen ? bar : " "}</span>
            <span
              className={`w-[1ch] shrink-0 text-center ${chosen ? "text-accent" : "text-subtle"}`}
            >
              {glyphOf(item.icon)}
            </span>
            <span
              className={`shrink-0 whitespace-pre ${chosen ? theme.typography.strong : ""}`}
              style={{ width: `${wide}ch` }}
            >
              {bare(item.label)}
            </span>
            <span className="flex-1 min-w-0 text-subtle overflow-hidden whitespace-nowrap text-ellipsis">
              {item.detail}
            </span>
          </Pressable>
        );
      })}
    </div>
  );
}
