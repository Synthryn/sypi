import type { ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { useEnvironment } from "../../theme/context.tsx";
import { ListRow } from "../../ui/list.tsx";
import { FloatingSurface } from "../../ui/menu.tsx";
import { useRowHeights } from "../../ui/metrics.ts";
import type { ActionCatalog } from "../../actions/catalog.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { px } from "../../ui/space.ts";
import { useUiMode } from "../../slots/slot.tsx";
import { CliCompletionList } from "./completion-cli.tsx";
import { CompletionOption } from "./completion-option.tsx";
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

/** Rows the header, the message box, the status line and the menu's frame take. */
const ROWS_AROUND_MENU = 10;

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
  const viewport = useRenderContext().viewport.rows;
  // A window too low for tall rows takes one-row ones: the chosen command never leaves it.
  const tall = viewport >= rows * 2 + ROWS_AROUND_MENU ? rowMenu : "";
  // Command icons are theme icons; file and skill glyphs only have the settings table.
  const glyphOf = (key: string): string =>
    (theme.icons as Readonly<Record<string, string>>)[key] ?? config.icons[key] ?? "";
  return (
    <FloatingSurface>
      {matches.slice(first, first + rows).map((item, offset) => (
        <CompletionOption
          key={item.key}
          item={item}
          index={first + offset}
          total={matches.length}
          selected={first + offset === selected}
        >
          <ListRow
            title={item.label}
            testId={`completion-item-${item.key}`}
            plain="inset"
            tabStop={false}
            reveal={false}
            className={`${tall} items-center`}
            selected={first + offset === selected}
            onPress={() => onPick(first + offset)}
          >
            {item.replacement.startsWith(config.composer.slashPrefix) ? null : (
              <span className="w-[2ch] shrink-0 text-center text-primary">
                {glyphOf(item.icon)}
              </span>
            )}
            <span className="shrink-0 max-w-full truncate font-bold">{item.label}</span>
            {item.aliases.length > 0 ? (
              <span className="min-w-0 shrink truncate text-subtle">{item.aliases.join(" ")}</span>
            ) : null}
            <span className="flex-1 text-right text-subtle overflow-hidden whitespace-nowrap text-ellipsis">
              {item.detail}
            </span>
          </ListRow>
        </CompletionOption>
      ))}
    </FloatingSurface>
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
    <FloatingSurface data-testid="completion-empty" className="text-subtle">
      <span className={px(1)}>{text}</span>
    </FloatingSurface>
  );
}
