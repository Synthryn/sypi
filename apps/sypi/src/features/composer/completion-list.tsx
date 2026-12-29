import type { ReactElement } from "react";
import { Button as Pressable } from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { useRowHeights } from "../../ui/metrics.ts";
import type { ActionCatalog } from "../../actions/catalog.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { useUiMode } from "../../slots/slot.tsx";
import { CliCompletionList } from "./completion-cli.tsx";
import { slashCandidates, type Candidate, type ProviderKind, type Trigger } from "./providers.ts";
import { SMALL_CONTROL, contentSized } from "../../ui/control-size.ts";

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

/** A loaded file or skill popover with nothing in it: it says so instead of leaving the prefix unanswered. */
export const popoverEmpty = (
  trigger: Trigger | undefined,
  remote: { kind: ProviderKind } | undefined,
  hidden: boolean,
): boolean =>
  trigger !== undefined &&
  (trigger.kind === "file" || trigger.kind === "skill") &&
  remote?.kind === trigger.kind &&
  !hidden;

/** Candidates the popover shows at once: the setting (each row is one row tall, on a phone too). */
export function useCompletionRows(): number {
  const { config } = useEnvironment();
  if (useUiMode() === "minimal") return config.composer.minimalCompletionRows;
  return config.composer.completionRows;
}

/** The popover of `/`, `@` and `$` completions: `rows` of them from `first`, the `selected` one highlighted. */
function FullCompletionList({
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
  const { rowMenu } = useRowHeights();
  // Command icons are theme icons; file and skill glyphs only have the settings table.
  const glyphOf = (key: string): string =>
    (theme.icons as Readonly<Record<string, string>>)[key] ?? config.icons[key] ?? "";
  return (
    <div className="flex flex-col bg-raised rounded-card cell:border cell:border-border pixel:ring-1 pixel:ring-inset pixel:ring-border pixel:px-2 pixel:py-[0.5rem]">
      {matches.slice(first, first + rows).map((item, offset) => (
        <Pressable
          key={item.key}
          aria-label={item.label}
          data-testid={`completion-item-${item.key}`}
          variant="quiet"
          size={SMALL_CONTROL}
          excludeFromTabOrder
          onPress={() => onPick(first + offset)}
          className={({ defaultClassName }) =>
            `${contentSized(defaultClassName)} flex flex-row items-center gap-2 px-2 pixel:px-4 ${rowMenu} pixel:rounded-row w-full text-ink ${
              first + offset === selected ? "bg-selected" : ""
            }`
          }
        >
          {item.replacement.startsWith(config.composer.slashPrefix) ? null : (
            <span className="w-[2ch] shrink-0 text-center text-primary">{glyphOf(item.icon)}</span>
          )}
          <span className="font-bold">{item.label}</span>
          {item.aliases.length > 0 ? (
            <span className="text-subtle">{item.aliases.join(" ")}</span>
          ) : null}
          <span className="flex-1 text-right text-subtle overflow-hidden whitespace-nowrap text-ellipsis">
            {item.detail}
          </span>
        </Pressable>
      ))}
    </div>
  );
}

type ListProps = Parameters<typeof FullCompletionList>[0];

/** The completion rows: the popover card in Full, plain rows above the prompt in Minimal. */
export function CompletionList(props: ListProps): ReactElement {
  return useUiMode() === "minimal" ? (
    <CliCompletionList {...props} />
  ) : (
    <FullCompletionList {...props} />
  );
}

/** The popover of a `@` or `$` completion that matched nothing: one quiet row. */
export function CompletionEmpty({ text }: { readonly text: string }): ReactElement {
  return useUiMode() !== "full" ? (
    <span data-testid="completion-empty" className="px-1 text-subtle">
      {text}
    </span>
  ) : (
    <FullCompletionEmpty text={text} />
  );
}

function FullCompletionEmpty({ text }: { readonly text: string }): ReactElement {
  return (
    <div
      data-testid="completion-empty"
      className="flex flex-col border border-border bg-raised rounded-card px-2 text-subtle"
    >
      {text}
    </div>
  );
}
