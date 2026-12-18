import type { ReactElement } from "react";
import { Button as Pressable } from "sytui";
import { useEnvironment } from "../../theme/context.tsx";
import type { ActionCatalog } from "../../actions/catalog.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { useHighlightLift } from "../../ui/half-row.tsx";
import { useGraphics } from "../../shell/graphics.tsx";
import { useUiMode } from "../../slots/slot.tsx";
import { CliCompletionList } from "./completion-cli.tsx";
import { ZEN_COMPLETION_ROWS, ZenCompletionEmpty, ZenCompletionList } from "./completion-zen.tsx";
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
  const mode = useUiMode();
  if (mode === "minimal") return config.composer.minimalCompletionRows;
  return mode === "zen" ? ZEN_COMPLETION_ROWS : config.composer.completionRows;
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
  // Pixels: the outline is a ring inside the box (no border rows), the entries sit a cell in, two rows apart as in the mock.
  const pixels = useGraphics();
  const lift = useHighlightLift();
  // Command icons are theme icons; file and skill glyphs only have the settings table.
  const glyphOf = (key: string): string =>
    (theme.icons as Readonly<Record<string, string>>)[key] ?? config.icons[key] ?? "";
  return (
    <div
      className={`flex flex-col bg-raised rounded-card ${
        pixels ? "ring-1 ring-inset ring-border px-2 pt-row-1" : "border border-border"
      }`}
    >
      {matches.slice(first, first + rows).map((item, offset) => (
        <Pressable
          key={item.key}
          aria-label={item.label}
          data-testid={`completion-item-${item.key}`}
          variant="quiet"
          size="sm"
          excludeFromTabOrder
          onPress={() => onPick(first + offset)}
          className={({ defaultClassName }) =>
            `${defaultClassName} flex flex-row items-start gap-2 ${pixels ? `px-4 min-h-[2rem] rounded-row ${lift}` : "px-2"} w-full text-ink ${
              first + offset === selected ? "bg-selected" : ""
            }`
          }
        >
          {item.replacement.startsWith(config.composer.slashPrefix) ? null : (
            <span className="w-[2ch] shrink-0 text-center text-accent">{glyphOf(item.icon)}</span>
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

/** The completion rows: the popover card in Full, plain rows above the composer in Zen. */
export function CompletionList(props: ListProps): ReactElement {
  const mode = useUiMode();
  if (mode === "minimal") return <CliCompletionList {...props} />;
  return mode === "zen" ? <ZenCompletionList {...props} /> : <FullCompletionList {...props} />;
}

/** The popover of a `@` or `$` completion that matched nothing: one quiet row. */
export function CompletionEmpty({ text }: { readonly text: string }): ReactElement {
  return useUiMode() !== "full" ? (
    <ZenCompletionEmpty text={text} />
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
