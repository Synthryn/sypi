import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  useFocusManagerRef,
  useRenderContext,
  VirtualFeed,
  type DirectHandle,
} from "@synthryn/sytui";
import type { SettingDefinition } from "../../config/registry.ts";
import { Slot } from "../../slots/slot.tsx";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { SearchField } from "../../ui/list.tsx";
import { formatCount } from "../ledger/format.ts";
import { Divider, EmptyState, gapY, px, useMetrics } from "../../ui/index.ts";
import { ScrollBox } from "../../ui/grant-text.tsx";
import { focusInPlace, Refocus, useTextPress } from "../../ui/page-focus.ts";
import { useCellCorners } from "../../ui/rounded.tsx";
import { createSettingsKeyHandlers, type SettingsKeyEvent } from "./keys.ts";
import { hitCounts, slug, tabDescription } from "./model.ts";
import { useReveal } from "./reveal.ts";
import { fill } from "../../text/template.ts";
import { EditField, SettingCard } from "./row.tsx";
import { useSectionBox } from "./section-box.ts";
import { KeySink, Mounted, PageFooter } from "./feed-parts.tsx";
import { DiscardNotice, Sidebar, TabStepper, TopBar } from "./tabs.tsx";
import type { Panels } from "./panels/index.tsx";
import type { SettingsPage } from "./state.ts";

/**
 * What the list holds: the tab's panel slot, then each group of settings in slices that stack into
 * one card. A group runs to ninety settings, and the list can only scroll and mount whole items.
 */
type Item =
  | { readonly kind: "search" }
  | { readonly kind: "section" }
  | { readonly kind: "empty" }
  | {
      readonly kind: "slice";
      readonly rows: readonly SettingDefinition[];
      /** The slice that opens its group's card with the group's name. */
      readonly first: boolean;
      readonly last: boolean;
    };
/** Rows per slice on cells; graphics cannot round a card split across slices, so it keeps a group whole up to this many. */
const SLICE = 3;
const SLICE_GRAPHICS = 12;

export function SettingsView({
  page,
  panels,
}: {
  readonly page: SettingsPage;
  readonly panels: Panels;
}): ReactElement {
  const { config, theme, graphics } = useEnvironment();
  const ui = config.settingsUi;
  const state = useStore(page.state, (s) => s);
  useEffect(() => page.setGraphics(graphics), [page, graphics]);
  const [browsingSections, setBrowsingSections] = useState(false);
  const list = page.visible(state);
  const editing = state.editing !== undefined;
  const error = page.editError(state);
  const shownPanel = panels.all.find((p) => p.id === state.panel);
  const Active = shownPanel?.View;
  const panelSearch = shownPanel?.search !== undefined;
  const field = useRef<DirectHandle>(null);
  // Editing moves the keys and the focus to the field the selected row opens in place.
  const search = useRef<DirectHandle>(null);
  // The search field sits in the list and leaves it when scrolled away: a hidden twin then keeps the keys.
  const sink = useRef<DirectHandle>(null);
  const [searchHere, setSearchHere] = useState(true);
  // Stable: the rows read it from context and must not redraw on every keystroke.
  const refocus = useCallback(
    () => focusInPlace(field.current ?? search.current ?? sink.current),
    [],
  );
  const searchMounted = useCallback(
    (mounted: boolean) => {
      setSearchHere(mounted);
      if (mounted) refocus();
    },
    [refocus],
  );
  const cells = useCellCorners();
  // A search that matches more than the last one rebuilds the list, so no window sized for a short list is stretched over a long one.
  const widened = useRef({ query: state.query, count: 0, generation: 0 });
  if (widened.current.query !== state.query) {
    if (list.length > widened.current.count) widened.current.generation++;
    widened.current.query = state.query;
  }
  widened.current.count = list.length;
  const feedKey = `${state.tab}:${widened.current.generation}`;
  // The field is rebuilt when boxes change how they draw (ASCII mode squares round caps) and focus follows it.
  useEffect(() => refocus(), [editing, refocus, cells, feedKey, searchHere]);
  const section = useRef<DirectHandle>(null);
  const sectionFocus = useFocusManagerRef(section);
  const sectionPress = useTextPress(refocus);
  const {
    body,
    feed,
    row: selectedRow,
    onPlaced,
  } = useReveal({
    tab: state.tab,
    move: `${state.tab}:${state.query}:${state.selected}`,
    form: `${editing}:${error ?? ""}`,
    busy: state.choosing || editing,
    atTop: list[0]?.id === state.selected,
    indexOf: () =>
      items.findIndex((item) => item.kind === "slice" && item.rows.some((d) => d === selected)),
  });

  const sectionBox = useSectionBox(body, section, feed);

  // The field is the first item of the list: a new query starts the list at its top, field in view (clearing it leaves the list to the selected row), and keeps the field mounted.
  useEffect(() => {
    if (state.query !== "") feed.current?.scrollToIndex(0, "start");
  }, [state.query, feed]);

  const { columns, rows } = useRenderContext().viewport;
  const narrow = columns < Math.max(config.responsive.narrowColumns, 64);
  const tall = rows >= 30;
  // Compact density drops the blank rows between settings, as a short window does.
  const roomy = tall && config.density !== "compact";
  const searching = state.query.trim() !== "" && state.panel === undefined;
  // A section page reads best at a measure; the editor panels use the whole width.
  const capped = !narrow && Active === undefined;
  // The hints sit under the page, not the whole window: the section list (26 columns and its divider) and the gutter are not theirs.
  const hintColumns = columns - 30 - 4;
  const showSectionList = narrow && browsingSections && !searching && shownPanel === undefined;

  useEffect(() => {
    if (!narrow || searching || shownPanel !== undefined) setBrowsingSections(false);
  }, [narrow, searching, shownPanel]);

  const { onKeyDown, onRootKeyDown } = createSettingsKeyHandlers({
    page,
    panels,
    config,
    state,
    editing,
    shownPanel,
    panelSearch,
    showSectionList,
    firstId: list[0]?.id,
    body,
    feed,
    focusFirstSection: () => sectionFocus.focusFirst(),
    exitSectionList: () => setBrowsingSections(false),
  });

  const groups = list.reduce<SettingDefinition[][]>((all, definition) => {
    const group = all.at(-1);
    if (group?.[0]?.ui.group === definition.ui.group) group.push(definition);
    else all.push([definition]);
    return all;
  }, []);
  const selected = page.selectedDefinition(state);
  const counts = useMemo(
    () => (searching ? hitCounts(page.definitions, state.query) : undefined),
    [searching, page.definitions, state.query],
  );
  const pad = px(useMetrics().page);
  // A page beside the section list starts two cells past its divider and three short of its right edge.
  const gutter = "pl-col-2 pr-col-3";
  const slice = cells ? SLICE : SLICE_GRAPHICS;
  // On a wide section page the search field is the first thing in the list and scrolls away with it.
  const searchInFeed = !narrow && Active === undefined;
  const items: Item[] = [
    ...(searchInFeed ? [{ kind: "search" } as const] : []),
    ...(state.query === "" ? [{ kind: "section" } as const] : []),
    ...(list.length === 0 && searchInFeed ? [{ kind: "empty" } as const] : []),
    ...groups.flatMap((group) =>
      Array.from({ length: Math.ceil(group.length / slice) }, (_, at): Item => ({
        kind: "slice",
        rows: group.slice(at * slice, (at + 1) * slice),
        first: at === 0,
        last: (at + 1) * slice >= group.length,
      })),
    ),
  ];

  const keys = useRef(onKeyDown);
  keys.current = onKeyDown;
  // Stable, like `refocus`: the rows read it from context.
  const edit = useMemo(
    () => ({ fieldRef: field, onKeyDown: (event: SettingsKeyEvent) => keys.current(event) }),
    [],
  );
  const searchPlaceholder = state.capturing
    ? ui.capture
    : (shownPanel?.search?.(config) ??
      fill(ui.placeholder, {
        count: formatCount(page.definitions.length, config.environment.locale),
      }));
  const searchField = (
    <div className="flex-1 min-w-0">
      <SearchField
        label={searchPlaceholder}
        testId="settings-search"
        fieldRef={editing ? search : field}
        fieldKey="search"
        placeholder={searchPlaceholder}
        value={panelSearch || state.panel === undefined ? state.query : ""}
        onChange={(value) => {
          if (state.panel !== undefined && !panelSearch) return;
          page.setQuery(value);
        }}
        onKeyDown={onKeyDown}
      />
    </div>
  );

  const empty = (
    <EmptyState
      testId="settings-empty"
      icon="search"
      title={ui.noMatches}
      {...(searching
        ? {
            hint: "Try a different keyword or clear the search filter.",
            actionLabel: "Clear search",
            onAction: () => {
              page.setQuery("");
              refocus();
            },
          }
        : {})}
    />
  );

  const content =
    Active !== undefined ? (
      <Active />
    ) : showSectionList ? (
      <Sidebar page={page} fullWidth roomy={roomy} onPicked={() => setBrowsingSections(false)} />
    ) : (
      <div
        key={feedKey}
        ref={body}
        className={`flex flex-col flex-1 min-w-0 min-h-0 ${narrow ? pad : gutter}`}
      >
        {list.length === 0 && !searchInFeed ? (
          empty
        ) : (
          <VirtualFeed
            key={feedKey}
            ref={feed}
            items={items}
            getKey={(item) => (item.kind === "slice" ? (item.rows[0]?.id ?? "") : item.kind)}
            initialPosition="head"
            followTail={false}
            overscan={4}
            // The renamed build adds this to the feed's defaults, whose focus bar would take a column.
            className="flex flex-col flex-1 min-w-0 min-h-0 border-l-0"
            renderItem={(item) => {
              if (item.kind === "search")
                return (
                  <div className={`flex flex-col ${roomy ? "mb-row-1" : ""}`}>
                    <div className="flex flex-row">
                      <Mounted onChange={searchMounted}>{searchField}</Mounted>
                    </div>
                    {searching && (
                      <span className={theme.typography.footnote}>
                        {`${list.length} / ${page.definitions.length}`}
                      </span>
                    )}
                  </div>
                );
              if (item.kind === "empty") return empty;
              if (item.kind === "section")
                return (
                  <div
                    ref={section}
                    className="flex flex-col mb-row-1"
                    {...sectionPress}
                    onKeyDown={(event) => {
                      if (event.key.startsWith("Page")) return keys.current(event);
                      if (event.key !== "Escape" || event.modifiers.length > 0) return;
                      event.preventDefault();
                      event.stopPropagation();
                      field.current?.focus();
                    }}
                  >
                    <div className="flex flex-col">
                      <span className={`${theme.typography.headline} text-ink`}>{state.tab}</span>
                      <span className={theme.typography.footnote}>{tabDescription(state.tab)}</span>
                    </div>
                    <ScrollBox.Provider value={sectionBox}>
                      <Slot id={`settings.section.${slug(state.tab)}`} props={{ tab: state.tab }} />
                    </ScrollBox.Provider>
                  </div>
                );
              return (
                <SettingCard
                  page={page}
                  rows={item.rows}
                  first={item.first}
                  last={item.last}
                  roomy={roomy}
                  title={(definition) =>
                    state.query === ""
                      ? definition.ui.group
                      : `${definition.ui.tab} / ${definition.ui.group}`
                  }
                  selected={selected}
                  rowRef={selectedRow}
                  onPlaced={onPlaced}
                />
              );
            }}
          />
        )}
      </div>
    );

  return (
    <Refocus.Provider value={refocus}>
      <EditField.Provider value={edit}>
        <div
          data-testid="settings-view"
          onKeyDown={onRootKeyDown}
          className={`flex flex-col flex-1 min-h-0 bg-canvas text-ink ${theme.typography.body}`}
        >
          <TopBar
            page={page}
            narrow={narrow}
            browsingSections={showSectionList}
            onBack={() => setBrowsingSections(false)}
          />
          {/* The page ends a row above the status line, so neither list runs into it. */}
          <div
            className={`flex flex-row flex-1 min-h-0 ${rows < config.responsive.compactBelowRows ? "" : "pb-row-1"}`}
          >
            {!narrow && Active === undefined && (
              <>
                <Sidebar page={page} {...(counts === undefined ? {} : { counts })} />
                <Divider vertical />
              </>
            )}
            <div className="flex flex-col flex-1 min-w-0 min-h-0">
              <div
                // Cells already have the top bar's row of air above the page.
                className={`flex flex-col flex-1 min-w-0 min-h-0 ${gapY(narrow ? 0 : 1)} ${narrow || !graphics ? "" : "pt-row-1"}`}
                style={
                  capped
                    ? {
                        maxWidth: `${ui.contentColumns}ch`,
                      }
                    : undefined
                }
              >
                {searchInFeed && !searchHere && (
                  <KeySink sinkRef={sink} query={state.query} page={page} onKeyDown={onKeyDown} />
                )}
                {!searchInFeed && (
                  <div className={`flex flex-row ${narrow || Active !== undefined ? pad : gutter}`}>
                    {searchField}
                  </div>
                )}
                {!searchInFeed && searching && (
                  <span className={`${narrow ? pad : gutter} ${theme.typography.footnote}`}>
                    {`${list.length} / ${page.definitions.length}`}
                  </span>
                )}
                {narrow && !searching && shownPanel === undefined && !showSectionList && (
                  <TabStepper page={page} onBrowseSections={() => setBrowsingSections(true)} />
                )}
                {content}
              </div>
              {!narrow && (
                <PageFooter
                  page={page}
                  selected={selected}
                  showDetail={
                    ui.detail && shownPanel === undefined && (state.touched || state.query !== "")
                  }
                  hints={ui.hints}
                  pad={Active === undefined ? gutter : pad}
                  roomy={roomy}
                  hintWidth={capped ? hintColumns : undefined}
                />
              )}
            </div>
          </div>
          {state.confirmDiscard && (
            <div className={`flex flex-col ${pad}`}>
              <DiscardNotice page={page} />
            </div>
          )}
          {state.notice !== undefined && (
            <div className={`flex flex-col ${pad}`}>
              <span className={theme.typography.footnote}>{state.notice}</span>
            </div>
          )}
        </div>
      </EditField.Provider>
    </Refocus.Provider>
  );
}
