import { useEffect, useLayoutEffect, useState, type ReactElement, type ReactNode } from "react";
import {
  Autocomplete,
  Header,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  useRenderContext,
  type CommandPaletteItem,
} from "sytui";
import { useUiMode } from "../../slots/slot.tsx";
import { useNarrow } from "../../shell/responsive.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { IconId } from "../../theme/tokens.ts";
import { clip } from "../../text/graphemes.ts";
import { fill } from "../../text/template.ts";
import { EmptyState } from "../../ui/card.tsx";
import { Icon } from "../../ui/icon.tsx";
import { SearchField } from "../../ui/list.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { typeAhead } from "../../ui/type-ahead.ts";
import { ModalSheet, useFullscreen } from "../modal-sheet.tsx";
import { chipRows, FilterChips, type FilterChipItem } from "./filter-chips.tsx";
import { rank, splitScopeQuery, toggleScopeQuery } from "./scopes.ts";

/** Columns of the search box a placeholder cannot use: the sheet padding, borders and the search icon. */
const SEARCH_CHROME = 9;

/** Fixed body height (in rows) for desktop searchable modals so loading, empty, error and loaded states share one frame (R5a). */
export const paletteBodyRows = (viewportRows: number): number =>
  Math.max(10, Math.min(28, viewportRows - 10));

/** An entry of the palette; `icon` is the glyph in the column before its label. */
export interface PaletteItem extends CommandPaletteItem {
  readonly icon?: IconId;
  /** Stable key for its test id when `id` is volatile (e.g. carries a credential id). */
  readonly testKey?: string;
}

/** A group of entries: a list, or a function of the query that answers for itself. */
export interface PaletteSource {
  readonly id: string;
  readonly title?: string;
  /** Test id prefix of its rows, `<area>-row`; default `palette-item`. */
  readonly rowPrefix?: string;
  readonly items: readonly PaletteItem[] | ((query: string) => readonly PaletteItem[]);
}

interface Result {
  readonly key: string;
  /** `<prefix>-<item id>`; a row that repeats an earlier one (a favourite also listed in all models) adds its source. */
  readonly testId: string;
  readonly item: PaletteItem;
  readonly source: PaletteSource;
}

/** The id of the row that shows the next page; result keys always hold a colon. */
const LOAD_MORE = "load-more";

/** The entries of `sources` for `query`, in groups by title, at most `max` in all, and how many were left out. */
function grouped(
  sources: readonly PaletteSource[],
  query: string,
  max: number,
): {
  readonly groups: readonly { readonly title: string; readonly results: readonly Result[] }[];
  readonly left: number;
} {
  const byTitle = new Map<string, Result[]>();
  const seen = new Set<string>();
  let count = 0;
  let left = 0;
  for (const source of sources) {
    const found =
      typeof source.items === "function" ? source.items(query) : rank(source.items, query);
    for (const [index, item] of found.entries()) {
      if (count >= max) {
        left += found.length - index;
        break;
      }
      const title = item.group ?? source.title ?? "";
      const list = byTitle.get(title) ?? [];
      byTitle.set(title, list);
      const plain = `${source.rowPrefix ?? "palette-item"}-${item.testKey ?? item.id}`;
      let testId = seen.has(plain) ? `${plain}-${source.id}` : plain;
      // Rows that still repeat (sessions with one title) take their place in the list.
      for (let n = 2; seen.has(testId); n += 1) testId = `${plain}-${n}`;
      seen.add(plain);
      seen.add(testId);
      list.push({ key: `${source.id.length}:${source.id}:${item.id}`, testId, item, source });
      count += 1;
    }
  }
  return { groups: [...byTitle].map(([title, results]) => ({ title, results })), left };
}

/**
 * The searchable list sheet (command palette, model picker): the kit's sheet around a search field
 * with a search icon and rows that carry a command icon, the name, details and the shortcut as a
 * footnote. Enter runs the first entry; arrows move; Esc, the close icon or the scrim close it.
 * A list longer than `maxResults` ends in a "Load more" row that adds the next page.
 */
/** Caption in front of the scope chips: the hint text up to its `{scopes}` slot. */
const leadOf = (hints: string): string => hints.split("{scopes}")[0]?.trim() ?? "";

export function PaletteSheet({
  title,
  placeholder,
  sources,
  maxResults = 100,
  emptyLabel,
  hints = "",
  scopeChips,
  headerBar,
  headerBarRows = 0,
  footer,
  footerRows = 0,
  onKey,
  width,
  rows: airyRows,
  detailsWidth = 0,
  closeOnAction = true,
  spotlight,
  initialQuery = "",
  onAction,
  onClose,
}: {
  readonly title: string;
  readonly placeholder: string;
  readonly sources: readonly PaletteSource[];
  /** Entries a page shows; a new query starts again from one page. */
  readonly maxResults?: number;
  readonly emptyLabel: string;
  readonly hints?: string;
  /** Clickable `@scope` filter chips shown under the list, replacing static hint text. */
  readonly scopeChips?: readonly FilterChipItem[];
  /** Optional interactive filter bar shown above the list (e.g. provider filter chips). */
  readonly headerBar?: ReactNode;
  /** Rows reserved for `headerBar` so the list keeps a stable height. */
  readonly headerBarRows?: number;
  /** Shown under the hints, inside the sheet. */
  readonly footer?: ReactNode;
  /** Rows the footer takes; the list gives them up so the footer never scrolls out of the sheet. */
  readonly footerRows?: number;
  /** Sees every key pressed in the sheet; true: it took the key. */
  readonly onKey?: (event: {
    readonly key: string;
    readonly modifiers: readonly string[];
  }) => boolean;
  readonly width: number;
  /** Set: an airy card of this many rows (`palette.rowsNarrow` on a narrow window), never fullscreen. */
  readonly rows?: number;
  /** Cells of a column for each entry's details on a window that is not narrow; 0 puts them under the name. */
  readonly detailsWidth?: number;
  readonly closeOnAction?: boolean;
  /** Set: the quiet palette look: near the top (`top` percent of the window), plain rows, an outlined field and the scope words as one hint line. */
  readonly spotlight?: { readonly top: number };
  /** What the search field holds when the sheet opens (`/model llama`). */
  readonly initialQuery?: string;
  readonly onAction: (item: PaletteItem, source: PaletteSource) => void;
  readonly onClose: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const metrics = useMetrics();
  const narrow = useNarrow();
  const { rows: viewportRows, columns } = useRenderContext().viewport;
  const narrowWindow = useFullscreen();
  const minimal = useUiMode() === "minimal";
  const airy = airyRows !== undefined && !minimal;
  const fullscreen = narrowWindow && !airy;
  // The field shows no ellipsis of its own: a placeholder wider than the box is cut here.
  const room = (fullscreen ? columns : Math.min(width, columns - 2)) - SEARCH_CHROME;
  const aside = detailsWidth > 0 && !narrow;
  const [query, setQuery] = useState(initialQuery);
  const [pages, setPages] = useState({ query, count: 1 });
  const shownPages = pages.query === query ? pages.count : 1;
  const { groups, left } = grouped(sources, query, maxResults * shownPages);
  const loadMore = fill(config.responsive.loadMoreLabel, { count: left });
  const results = groups.flatMap((group) => group.results);
  const scopeWordsList = scopeChips?.map((chip) => chip.label) ?? [];
  const activeScopeWord =
    scopeChips === undefined ? undefined : splitScopeQuery(query, scopeWordsList).active;
  const activeScopeId =
    activeScopeWord === undefined
      ? undefined
      : scopeChips?.find((chip) => chip.label.toLowerCase() === activeScopeWord)?.id;
  const topRows = spotlight === undefined ? 0 : Math.round((viewportRows * spotlight.top) / 100);
  const bodyRows = airy
    ? Math.max(
        10,
        Math.min(
          narrowWindow ? config.palette.rowsNarrow : (airyRows ?? 0),
          // The card hangs below the spotlight offset, so it only has the window left under it.
          viewportRows - Math.max(6, topRows + 2),
        ),
      )
    : paletteBodyRows(viewportRows);
  const innerCols = Math.max(16, (fullscreen ? columns : Math.min(width, columns - 2)) - 4);
  const scopeRows =
    scopeChips !== undefined && scopeChips.length > 0 && spotlight === undefined
      ? chipRows(scopeChips, innerCols, leadOf(hints)).length
      : hints === ""
        ? 0
        : spotlight === undefined
          ? 3
          : 2;
  const chromeRows =
    4 +
    (headerBar === undefined ? 0 : headerBarRows + 1) +
    (scopeRows > 0 ? scopeRows + 1 : 0) +
    (footerRows > 0 ? footerRows + 1 : 0);
  const listRows = fullscreen
    ? Math.max(4, viewportRows - 6 - chromeRows)
    : Math.max(4, bodyRows - chromeRows);
  const run = (result: Result | undefined): void => {
    if (result === undefined || result.item.isDisabled === true) return;
    onAction(result.item, result.source);
    if (closeOnAction) onClose();
  };
  const runFirst = (): void => run(results.find((result) => result.item.isDisabled !== true));
  // Keys typed while the sheet opens come through `typeAhead`; Enter waits for the render of the text before it.
  const [submits, setSubmits] = useState(0);
  useLayoutEffect(
    () =>
      typeAhead.hold({
        edit: setQuery,
        submit: () => setSubmits((count) => count + 1),
        cancel: onClose,
      }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- held once, for the opening burst
    [],
  );
  useEffect(() => {
    if (submits > 0) runFirst();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- runs the render that follows Enter, with its results
  }, [submits]);
  // Rows are as tall as a tap target on a touch window; dense on a desktop.
  const tall = airy ? "min-h-[2rem]" : metrics.touch ? "py-row-1" : "";
  const row = ({ key, testId, item }: Result): ReactElement => (
    <ListBoxItem
      key={key}
      id={key}
      textValue={item.label}
      aria-label={item.label}
      data-testid={testId}
      // The pointer chose a row: Enter runs that one, not the first result type-ahead would run.
      onHoverStart={() => typeAhead.release()}
      {...(item.isDisabled === true ? { isDisabled: true } : {})}
      className={`flex flex-row ${aside || (airy && item.description === undefined) ? "items-center" : "items-start"} gap-2 px-2 ${tall} rounded-row text-ink data-[focus-visible]:bg-selected data-[disabled]:text-subtle`}
    >
      {spotlight === undefined ? (
        <div className="flex flex-row w-[2ch] shrink-0 justify-center text-subtle">
          {item.icon === undefined ? null : <Icon name={item.icon} />}
        </div>
      ) : null}
      <div className="flex flex-col flex-1 min-w-0">
        <span className={aside ? "break-words" : "truncate"}>{item.label}</span>
        {item.description === undefined || aside ? null : (
          // Lists with a details column (models) wrap their details under the name; the others cut them.
          <span
            className={`${detailsWidth > 0 ? "break-words" : "truncate"} ${theme.typography.footnote}`}
          >
            {item.description}
          </span>
        )}
      </div>
      {item.description === undefined || !aside ? null : (
        <span
          className={`shrink-0 truncate ${theme.typography.footnote}`}
          style={{ width: `${detailsWidth}ch` }}
        >
          {item.description}
        </span>
      )}
      {item.owner === undefined || metrics.touch ? null : (
        <span className={`shrink-0 ${theme.typography.footnote}`}>{item.owner}</span>
      )}
      {item.shortcut === undefined ? null : (
        <span className={`shrink-0 ${theme.typography.footnote}`}>{item.shortcut}</span>
      )}
    </ListBoxItem>
  );
  return (
    <ModalSheet
      label={title}
      title={title}
      onClose={onClose}
      width={width}
      fit={airy}
      {...(spotlight === undefined
        ? {}
        : { spotlight: { top: Math.round((viewportRows * spotlight.top) / 100) } })}
      {...(fullscreen ? {} : { height: bodyRows })}
    >
      <div
        className="flex flex-col gap-1"
        onKeyDown={(event) => {
          if (onKey?.(event) === true) {
            event.preventDefault();
            return;
          }
          if (event.key !== "Enter" || event.modifiers.length > 0 || event.defaultPrevented) return;
          event.preventDefault();
          runFirst();
        }}
      >
        <Autocomplete filter={null} inputValue={query} onInputChange={setQuery} autoFocusFirst>
          <SearchField
            label={title}
            testId="palette-search"
            value={query}
            onChange={setQuery}
            placeholder={clip(placeholder, room)}
            autoFocus
            onEscape={onClose}
            quiet={spotlight !== undefined}
          />
          {headerBar}
          <ListBox
            aria-label={title}
            data-testid="palette-list"
            shouldFocusOnHover
            className="flex flex-col overflow-y-auto"
            style={
              fullscreen
                ? { maxHeight: `${listRows}rem` }
                : { height: `${listRows}rem`, maxHeight: `${listRows}rem` }
            }
            onAction={(key) =>
              key === LOAD_MORE
                ? setPages({ query, count: shownPages + 1 })
                : run(results.find((result) => result.key === String(key)))
            }
            renderEmptyState={() => (
              <EmptyState
                icon="search"
                title={emptyLabel}
                className="py-0"
                testId="palette-empty"
              />
            )}
          >
            {groups.map((group) =>
              group.title === "" ? (
                group.results.map(row)
              ) : (
                <ListBoxSection key={group.title} id={group.title}>
                  <Header className={`px-2 ${spotlight === undefined ? "pt-row-1" : ""} ${theme.typography.footnote}`}>
                    {group.title}
                  </Header>
                  {group.results.map(row)}
                </ListBoxSection>
              ),
            )}
            {left > 0 && (
              <ListBoxItem
                key={LOAD_MORE}
                id={LOAD_MORE}
                textValue={loadMore}
                aria-label={loadMore}
                data-testid="palette-load-more"
                onHoverStart={() => typeAhead.release()}
                className={`flex flex-row items-center gap-2 px-2 ${tall} rounded-row text-ink data-[focus-visible]:bg-selected`}
              >
                <div className="flex flex-row w-[2ch] shrink-0 justify-center text-subtle">
                  <Icon name="more" />
                </div>
                <span className="flex-1 min-w-0 truncate">{loadMore}</span>
              </ListBoxItem>
            )}
          </ListBox>
        </Autocomplete>
        {scopeChips !== undefined && scopeChips.length > 0 && spotlight === undefined ? (
          <FilterChips
            ariaLabel="Filter by scope"
            testId="palette-scopes"
            items={scopeChips}
            width={innerCols}
            lead={leadOf(hints)}
            activeId={activeScopeId}
            onSelect={(id) => {
              const target = scopeChips.find((chip) => chip.id === id);
              if (target === undefined) return;
              typeAhead.release();
              setQuery((current) => toggleScopeQuery(current, target.label, scopeWordsList));
            }}
          />
        ) : hints === "" ? null : (
          <div
            className={`-mb-row-1 -mx-col-2 flex flex-row flex-wrap items-center gap-x-col-1 px-col-2 min-h-[2rem] border-t border-hair ${theme.typography.footnote}`}
          >
            {hints.split(/(\{scopes\})/u).flatMap((part, index) =>
              part === "{scopes}"
                ? scopeWordsList.map((word) => <span key={word}>{word}</span>)
                : part.trim() === ""
                  ? []
                  : [<span key={`t${index}`}>{part.trim()}</span>],
            )}
          </div>
        )}
        {footer}
      </div>
    </ModalSheet>
  );
}
