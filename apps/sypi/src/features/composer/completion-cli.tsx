import type { ReactElement } from "react";
import { Button as Pressable } from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { asciiSafe } from "../tool-cards/card.tsx";
import type { Candidate } from "./providers.ts";
import { CompletionOption } from "./completion-option.tsx";
import { SMALL_CONTROL, contentSized } from "../../ui/control-size.ts";

const bare = (label: string): string => (label.startsWith("/") ? label.slice(1) : label);

/** The minimal slash menu: rows under the prompt, the chosen one on a selected band with an accent edge, name then dim detail. */
export function CliCompletionList({
  matches,
  selected,
  rows,
  onPick,
}: {
  readonly matches: readonly Candidate[];
  readonly first?: number;
  readonly selected: number;
  readonly rows: number;
  readonly onPick: (index: number) => void;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const bar = asciiSafe(config.appearance.ascii, "\u258c", "|");
  const glyphOf = (key: string): string =>
    (theme.icons as Readonly<Record<string, string>>)[key] ?? config.icons[key] ?? "";
  // The window keeps the chosen row centred; a bar on the right edge marks where it is in the list.
  const top = Math.min(
    Math.max(0, selected - Math.floor(rows / 2)),
    Math.max(0, matches.length - rows),
  );
  const shown = matches.slice(top, top + rows);
  const more = matches.length > rows;
  const thumb = Math.round((selected / Math.max(1, matches.length - 1)) * (shown.length - 1));
  const wide = Math.min(16, Math.max(0, ...shown.map((item) => bare(item.label).length)) + 1);
  return (
    <div className="flex flex-col">
      {shown.map((item, offset) => {
        const chosen = top + offset === selected;
        return (
          <CompletionOption
            key={item.key}
            item={item}
            index={top + offset}
            total={matches.length}
            selected={chosen}
          >
            <Pressable
              aria-label={item.label}
              data-testid={`completion-item-${item.key}`}
              variant="quiet"
              size={SMALL_CONTROL}
              excludeFromTabOrder
              onPress={() => onPick(top + offset)}
              className={({ defaultClassName }) =>
                `${contentSized(defaultClassName)} flex flex-row items-center w-full px-0 ${
                  chosen ? "bg-selected text-ink" : "text-ink"
                }`
              }
            >
              <span className="shrink-0 whitespace-pre text-primary">
                {chosen ? ` ${bar}` : "  "}
              </span>
              <span
                className={`w-[2ch] shrink-0 whitespace-pre ${chosen ? "text-primary" : "text-subtle"}`}
              >
                {`${glyphOf(item.icon)} `}
              </span>
              <span
                className={`shrink-0 whitespace-pre ${chosen ? theme.typography.strong : ""}`}
                style={{ width: `${wide}ch` }}
              >
                {bare(item.label)}
              </span>
              <span className="flex-1 min-w-0 text-subtle overflow-hidden whitespace-pre text-ellipsis">
                {` ${item.detail}`}
              </span>
              {more ? (
                <span className={`shrink-0 ${offset === thumb ? "bg-primary" : "bg-subtle"}`}>
                  {" "}
                </span>
              ) : null}
            </Pressable>
          </CompletionOption>
        );
      })}
    </div>
  );
}
