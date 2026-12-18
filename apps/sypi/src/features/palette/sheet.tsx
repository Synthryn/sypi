import { useEffect, useLayoutEffect, useState, type ReactElement, type ReactNode } from "react";
import {
  Autocomplete,
  Header,
  ListBox,
  ListBoxItem,
  ListBoxSection,
  useRenderContext,
} from "sytui";
import { useUiMode } from "../../slots/slot.tsx";
import { useNarrow } from "../../shell/responsive.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { clip } from "../../text/graphemes.ts";
import { fill } from "../../text/template.ts";
import { EmptyState } from "../../ui/card.tsx";
import { useHighlightLift } from "../../ui/half-row.tsx";
import { Icon } from "../../ui/icon.tsx";
import { SearchField } from "../../ui/list.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { typeAhead } from "../../ui/type-ahead.ts";
import { ModalSheet, useFullscreen } from "../modal-sheet.tsx";
import { chipRows, FilterChips, type FilterChipItem } from "./filter-chips.tsx";
import {
  grouped,
  paletteBodyRows,
  type PaletteItem,
  type PaletteSource,
  type Result,
} from "./results.ts";
import { splitScopeQuery, toggleScopeQuery } from "./scopes.ts";
import { hintRows, PaletteHints } from "./hints.tsx";
import { LoadMoreBody } from "./load-more-body.tsx";
import { zenRow } from "./zen-row.tsx";

/** Columns of the search box a placeholder cannot use: the sheet padding, borders and the search icon. */
const SEARCH_CHROME = 9;

/** The id of the row that shows the next page; result keys always hold a colon. */
const LOAD_MORE = "load-more";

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
  totalLimit,
  emptyLabel,
  hints = "",
  hint,
  scopeChips,
  headerBar,
  headerBarRows = 0,
  footer,
  footerRows = 0,
  onKey,
  width,
  rows: airyRows,
  bodyRows: bodyRowsCap,
  detailsWidth = 0,
  icons = true,
  spaced = false,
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
  /** Most results all pages list together; Load more counts only up to it. */
  readonly totalLimit?: number;
  /** Entries per page; Load more adds one page at a time up to `maxResults`. */
  readonly emptyLabel: string;
  readonly hints?: string;
  /** The key hints under the list of Zen's full-screen sheet. */
  readonly hint?: string;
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
  /** Most rows the body of a card on a window with room takes. */
  readonly bodyRows?: number;
  /** Cells of a column for each entry's details on a window that is not narrow; 0 puts them under the name. */
  readonly detailsWidth?: number;
  /** False: rows show no icon column, whatever their entries carry. */
  readonly icons?: boolean;
  /** Full mock's model list: a spare row under each entry with details, and the highlight reaching one cell past the field. */
  readonly spaced?: boolean;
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
  const mode = useUiMode();
  const zen = mode === "zen";
  // The full mock sets the list right under the field; zen and minimal keep their own rows.
  const tight = mode === "full";
  const airy = airyRows !== undefined && !zen;
  const fullscreen = narrowWindow && !airy;
  // The field shows no ellipsis of its own: a placeholder wider than the box is cut here.
  const room = (fullscreen ? columns : Math.min(width, columns - 2)) - SEARCH_CHROME;
  const [query, setQuery] = useState(initialQuery);
  const [pages, setPages] = useState({ query, count: 1 });
  const shownPages = pages.query === query ? pages.count : 1;
  const found = grouped(sources, query, maxResults * shownPages, totalLimit);
  const { groups } = found;
  const left = found.left;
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
          (narrowWindow ? config.palette.rowsNarrow : (airyRows ?? 0)) - (spotlight ? 3 : 0), // the card's title and padding are `rows` too
          // The card hangs below the spotlight offset, so it only has the window left under it, less its title rows.
          viewportRows - Math.max(6, topRows + 5),
        ),
      )
    : Math.min(bodyRowsCap ?? Infinity, paletteBodyRows(viewportRows));
  const innerCols = Math.max(16, (fullscreen ? columns : Math.min(width, columns - 2)) - 4);
  // The details sit beside the name only where the name keeps room; a narrower card stacks them under it.
  const aside = detailsWidth > 0 && !narrow && innerCols >= detailsWidth + 24;
  const scopeRows =
    scopeChips !== undefined && scopeChips.length > 0 && spotlight === undefined
      ? chipRows(scopeChips, innerCols, leadOf(hints)).length
      : hints === ""
        ? 0
        : spotlight === undefined
          ? 3
          : // The quiet row pads two cells in from the card's own border.
            hintRows(hints, scopeWordsList, innerCols - 2);
  const chromeRows =
    (tight ? 3 : 4) +
    (headerBar === undefined ? 0 : headerBarRows + 1) +
    (scopeRows > 0 ? scopeRows + 1 : 0) +
    (footerRows > 0 ? footerRows + 1 : 0);
  // Zen: the title, its rule, the field, the hint line, the footer rule and the footer take six rows.
  const listRows = zen
    ? Math.max(4, viewportRows - 6 - (headerBar === undefined ? 0 : headerBarRows) - footerRows)
    : fullscreen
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
  // Airy rows are two rows tall around one line of text on the top row: the highlight rises half a row to centre it.
  const lift = useHighlightLift();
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
      className={`flex flex-row ${aside || (airy && (spaced || !tight) && item.description === undefined) ? "items-center" : "items-start"} gap-2 ${spaced ? `pl-3 pr-2 ${item.description === undefined ? "" : "pb-row-1"}` : "px-2"} ${tall} rounded-row ${airy && (item.description === undefined || aside) ? lift : ""} text-ink data-[focus-visible]:bg-selected data-[disabled]:text-subtle`}
    >
      {spotlight === undefined && icons ? (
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
      hint={hint ?? config.palette.sheetHint}
      {...(spotlight === undefined
        ? {}
        : { spotlight: { top: Math.round((viewportRows * spotlight.top) / 100) } })}
      {...(fullscreen ? {} : { height: bodyRows })}
    >
      <div
        className={`flex flex-col ${zen ? "" : "gap-1"}`}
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
            className={`flex flex-col overflow-y-auto ${zen || tight ? "mt-[-1rem]" : ""} ${spaced ? "-ml-1" : ""}`}
            style={
              fullscreen && !zen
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
                group.results.map(zen ? (result) => zenRow(result, theme.icons) : row)
              ) : (
                <ListBoxSection key={group.title} id={group.title}>
                  <Header
                    className={`${zen ? "" : spaced ? "pl-3 pr-2" : "px-2"} ${spotlight === undefined && !zen ? "pt-row-1" : ""} ${(spaced || (airy && lift !== "")) && !zen ? "pb-row-1" : ""} ${theme.typography.footnote}`}
                  >
                    {group.title}
                  </Header>
                  {group.results.map(zen ? (result) => zenRow(result, theme.icons) : row)}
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
                className={
                  zen
                    ? "flex flex-row whitespace-pre text-ink data-[focus-visible]:bg-selected"
                    : `flex flex-row items-center gap-2 px-2 ${tall} rounded-row text-ink data-[focus-visible]:bg-selected`
                }
              >
                {({ isFocusVisible }) => (
                  <LoadMoreBody zen={zen} focused={isFocusVisible} label={loadMore} left={left} />
                )}
              </ListBoxItem>
            )}
          </ListBox>
        </Autocomplete>
        {scopeChips !== undefined && scopeChips.length > 0 && spotlight === undefined && !zen ? (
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
          <MinimalInset on={mode === "minimal"}>
            <PaletteHints
              hints={hints}
              scopes={scopeWordsList}
              quiet={spotlight !== undefined}
              zen={zen}
            />
          </MinimalInset>
        )}
        {footer}
      </div>
    </ModalSheet>
  );
}

/** Minimal: the hint rule reaches the card's own edges, not a cell past them; other modes draw it as is. */
function MinimalInset({ on, children }: { on: boolean; children: ReactNode }): ReactElement {
  return on ? <div className="mx-col-1">{children}</div> : <>{children}</>;
}
