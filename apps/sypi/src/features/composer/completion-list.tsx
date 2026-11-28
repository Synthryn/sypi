import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import type { Candidate } from "./providers.ts";

/** The popover of `/`, `@` and `$` completions: `rows` of them from `first`, the `selected` one highlighted. */
export function CompletionList({
  matches,
  first,
  selected,
}: {
  readonly matches: readonly Candidate[];
  readonly first: number;
  readonly selected: number;
}): ReactElement {
  const { theme, config } = useEnvironment();
  return (
    <div
      className={`flex flex-col border border-border bg-raised ${theme.radius.card} ${theme.elevation.popover}`}
    >
      {matches.slice(first, first + config.composer.completionRows).map((item, offset) => (
        <div
          key={item.key}
          className={`flex flex-row items-center gap-2 px-2 rounded-md text-ink ${
            first + offset === selected ? "bg-selected" : ""
          }`}
        >
          {config.icons[item.icon] !== undefined && config.icons[item.icon] !== "" && (
            <span className="text-accent">{config.icons[item.icon]}</span>
          )}
          <span className="font-bold">{item.label}</span>
          {item.aliases.length > 0 ? (
            <span className="text-subtle">{item.aliases.join(" ")}</span>
          ) : null}
          <span className="flex-1 text-subtle overflow-hidden whitespace-nowrap text-ellipsis">
            {item.detail}
          </span>
        </div>
      ))}
    </div>
  );
}
