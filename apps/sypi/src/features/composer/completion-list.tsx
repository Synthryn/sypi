import type { ReactElement } from "react";
import { Button as Pressable, useRenderContext } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import type { ActionCatalog } from "../../actions/catalog.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { slashCandidates, type Candidate, type ProviderKind, type Trigger } from "./providers.ts";

/** The rows of the popover for `trigger`: commands at once, files and skills once loaded. */
export function completionMatches(
  trigger: Trigger | undefined,
  remote: { kind: ProviderKind; items: Candidate[] } | undefined,
  catalog: ActionCatalog,
  config: SypiConfig["composer"],
): readonly Candidate[] {
  if (trigger === undefined) return [];
  if (trigger.kind === "slash") {
    return slashCandidates(
      catalog.actions.filter((action) => !action.hidden),
      trigger.query,
      config,
    );
  }
  return remote?.kind === trigger.kind ? remote.items : [];
}

/** Rows kept for everything but the popover (header, composer, status line) on a touch screen. */
const CHROME_ROWS = 16;

/** Candidates the popover shows at once: the setting, fewer on a touch screen where each is a 3-row target. */
export function useCompletionRows(): number {
  const { config } = useEnvironment();
  const metrics = useMetrics();
  const { rows } = useRenderContext().viewport;
  if (!metrics.touch) return config.composer.completionRows;
  const room = Math.floor((rows - CHROME_ROWS) / metrics.buttonRows);
  return Math.max(2, Math.min(config.composer.completionRows, room));
}

/** The popover of `/`, `@` and `$` completions: `rows` of them from `first`, the `selected` one highlighted. */
export function CompletionList({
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
  /** A tap on a row: the candidate at this index in `matches`. */
  readonly onPick: (index: number) => void;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const metrics = useMetrics();
  // Command icons are theme icons; file and skill glyphs only have the settings table.
  const glyphOf = (key: string): string =>
    (theme.icons as Readonly<Record<string, string>>)[key] ?? config.icons[key] ?? "";
  return (
    <div
      className={`flex flex-col border border-border bg-raised rounded-card ${theme.elevation.popover}`}
    >
      {matches.slice(first, first + rows).map((item, offset) => (
        <Pressable
          key={item.key}
          aria-label={item.label}
          data-testid={`completion-item-${item.key}`}
          variant="quiet"
          size={metrics.button}
          excludeFromTabOrder
          onPress={() => onPick(first + offset)}
          className={({ defaultClassName }) =>
            `${defaultClassName} flex flex-row items-center gap-2 px-2 w-full text-ink ${
              first + offset === selected ? "bg-selected" : ""
            }`
          }
        >
          <span className="w-[2ch] shrink-0 text-center text-accent">{glyphOf(item.icon)}</span>
          <span className="font-bold">{item.label}</span>
          {item.aliases.length > 0 ? (
            <span className="text-subtle">{item.aliases.join(" ")}</span>
          ) : null}
          <span className="flex-1 text-subtle overflow-hidden whitespace-nowrap text-ellipsis">
            {item.detail}
          </span>
        </Pressable>
      ))}
    </div>
  );
}

/** The popover of a `@` or `$` completion that matched nothing: one quiet row. */
export function CompletionEmpty({ text }: { readonly text: string }): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div
      data-testid="completion-empty"
      className={`flex flex-col border border-border bg-raised rounded-card px-2 text-subtle ${theme.elevation.popover}`}
    >
      {text}
    </div>
  );
}
