import type { ReactElement } from "react";
import { Button as Pressable } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import type { Candidate } from "./providers.ts";

/** Minimal's completion list: plain rows straight above the composer, the chosen one in the accent, the name then its dim detail. */
export function MinimalCompletionList({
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
  const { theme } = useEnvironment();
  return (
    <div className="flex flex-col">
      {matches.slice(first, first + rows).map((item, offset) => {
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
              `${defaultClassName} flex flex-row items-center gap-2 px-1 w-full ${
                chosen ? `text-accent ${theme.typography.strong}` : "text-ink"
              }`
            }
          >
            <span>{chosen ? "\u276f" : " "}</span>
            <span className="shrink-0">{item.label}</span>
            <span className="flex-1 min-w-0 text-subtle overflow-hidden whitespace-nowrap text-ellipsis">
              {item.detail}
            </span>
          </Pressable>
        );
      })}
    </div>
  );
}

/** A `@` or `$` completion that matched nothing: one dim row. */
export function MinimalCompletionEmpty({ text }: { readonly text: string }): ReactElement {
  return (
    <span data-testid="completion-empty" className="px-1 text-subtle">
      {text}
    </span>
  );
}
