import type { ReactElement } from "react";
import { Button as Pressable } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import type { Candidate } from "./providers.ts";
import { HalfRow } from "../../ui/zen-box.tsx";

/** Zen's completion list: plain rows straight above the composer, the chosen one in the accent, the name then its dim detail. */
export function ZenCompletionList({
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
  const ascii = config.appearance.ascii;
  return (
    <div className="flex flex-col bg-overlay">
      {!ascii && <HalfRow glyph="▄" tone="text-overlay" />}
      <div className="flex flex-col px-1">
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
                `${defaultClassName} flex flex-row items-center w-full text-ink ${
                  chosen ? "bg-selected" : ""
                }`
              }
            >
              <span
                className={`whitespace-pre ${chosen ? `text-accent ${theme.typography.strong}` : ""}`}
              >
                {chosen ? " \u25b8 " : "   "}
              </span>
              <span className="shrink-0 whitespace-pre">
                {[item.label, ...item.aliases].join(" ")}
              </span>
              <span className="flex-1 min-w-0 text-right whitespace-pre text-subtle overflow-hidden text-ellipsis">
                {`${item.detail} `}
              </span>
            </Pressable>
          );
        })}
      </div>
      {!ascii && <HalfRow glyph="▀" tone="text-overlay" />}
    </div>
  );
}

/** A `@` or `$` completion that matched nothing: one dim row. */
export function ZenCompletionEmpty({ text }: { readonly text: string }): ReactElement {
  return (
    <span data-testid="completion-empty" className="px-1 text-subtle">
      {text}
    </span>
  );
}
