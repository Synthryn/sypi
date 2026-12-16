import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { useFocusManagerRef, useRenderContext, VirtualFeed, type DirectHandle } from "sytui";
import type { SettingDefinition } from "../../config/registry.ts";
import { Slot } from "../../slots/slot.tsx";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { HintLine } from "../hint-line.tsx";
import { PageField } from "../page-field.tsx";
import {
  Divider,
  EmptyState,
  Refocus,
  gap as gapOf,
  gapY,
  px,
  useMetrics,
  useTextPress,
} from "../../ui/index.ts";
import { useCellCorners } from "../../ui/rounded.tsx";
import { createSettingsKeyHandlers, type SettingsKeyEvent } from "./keys.ts";
import { hitCounts, slug, tabDescription } from "./model.ts";
import { useReveal } from "./reveal.ts";
import { EditField, SettingCard, SettingDetail } from "./row.tsx";
import { DiscardNotice, ResetAction, Sidebar, TabStepper, TopBar } from "./tabs.tsx";
import type { Panels } from "./panels/index.tsx";
import { withSave } from "./panels/frame.tsx";
import type { SettingsPage } from "./state.ts";

/**
 * What the list holds: the tab's panel slot, then each group of settings in slices that stack into
 * one card. A group runs to ninety settings, and the list can only scroll and mount whole items.
 */
type Item =
  | { readonly section: true }
  | {
      readonly section?: false;
      readonly rows: readonly SettingDefinition[];
      /** The slice that opens its group's card with the group's name. */
      readonly first: boolean;
      readonly last: boolean;
    };
const SLICE = 3;
/** Columns the Reset button needs in the footer alongside the hint line. */
const RESET_WIDE = 14;

/** The full-screen Settings page: top toolbar, categorized sidebar, search, previews, explicit Save. */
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
  // Stable: the rows read it from context and must not redraw on every keystroke.
  const refocus = useCallback(() => (field.current ?? search.current)?.focus(), []);
  // The field is rebuilt when boxes change how they draw (ASCII mode turns round caps square): focus follows it.
  const cells = useCellCorners();
  // The page took the composer's place: the field takes its focus, again after each mode switch.
  useEffect(() => refocus(), [editing, refocus, cells]);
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
    atTop: list[0]?.id === state.selected,
    indexOf: () =>
      items.findIndex((item) => !item.section && item.rows.some((d) => d === selected)),
  });

  const { columns, rows } = useRenderContext().viewport;
  const narrow = columns < Math.max(config.responsive.narrowColumns, 64);
  const tall = rows >= 30;
  // Compact density drops the blank rows between settings, as a short window does.
  const roomy = tall && config.density !== "compact";
  const short = !tall && !narrow;
  const searching = state.query.trim() !== "" && state.panel === undefined;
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
  const items: Item[] = [
    ...(state.query === "" ? [{ section: true } as const] : []),
    ...groups.flatMap((group) =>
      Array.from(
        { length: Math.ceil(group.length / SLICE) },
        (_, at): Item => ({
          rows: group.slice(at * SLICE, (at + 1) * SLICE),
          first: at === 0,
          last: (at + 1) * SLICE >= group.length,
        }),
      ),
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
      `${ui.placeholder} (${page.definitions.length.toLocaleString("en-US")})`);
  const searchField = (
    <PageField
      testId="settings-search"
      fieldRef={editing ? search : field}
      fieldKey="search"
      rows={1}
      placeholder={searchPlaceholder}
      value={panelSearch || state.panel === undefined ? state.query : ""}
      onChange={(value) => {
        if (state.panel !== undefined && !panelSearch) return;
        page.setQuery(value);
      }}
      onKeyDown={onKeyDown}
    />
  );

  const content =
    Active !== undefined ? (
      <Active />
    ) : showSectionList ? (
      <Sidebar page={page} fullWidth roomy={roomy} onPicked={() => setBrowsingSections(false)} />
    ) : (
      <div
        key={state.tab}
        ref={body}
        className={`flex flex-col flex-1 min-w-0 min-h-0 ${narrow ? pad : "pr-2"}`}
      >
        {list.length === 0 ? (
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
        ) : (
          <VirtualFeed
            key={`${state.tab}:${state.query}`}
            ref={feed}
            items={items}
            getKey={(item) => (item.section ? "section" : (item.rows[0]?.id ?? ""))}
            initialPosition="head"
            followTail={false}
            overscan={4}
            className="flex flex-col flex-1 min-w-0 min-h-0"
            renderItem={(item) => {
              if (item.section)
                return (
                  <div
                    ref={section}
                    className={`flex flex-col mb-row-1 ${gapY(1)}`}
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
                      <span className="font-bold">{state.tab}</span>
                      <span className="text-subtle">{tabDescription(state.tab)}</span>
                    </div>
                    <Slot id={`settings.section.${slug(state.tab)}`} props={{ tab: state.tab }} />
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
          <div
            className={`flex flex-row flex-1 min-h-0 ${narrow || Active !== undefined ? "" : gapOf(1)}`}
          >
            {!narrow && Active === undefined && (
              <>
                <Sidebar page={page} roomy={roomy} {...(counts === undefined ? {} : { counts })} />
                <Divider vertical />
              </>
            )}
            <div className={`flex flex-col flex-1 min-w-0 min-h-0 ${gapY(narrow ? 0 : 1)}`}>
              <div
                className={`flex flex-row ${narrow ? pad : Active !== undefined ? pad : "pr-2"}`}
              >
                {searchField}
              </div>
              {searching && (
                <span className={`${narrow ? pad : "pr-2"} ${theme.typography.footnote}`}>
                  {`${list.length} / ${page.definitions.length}  ${ui.placeholder}`}
                </span>
              )}
              {narrow && !searching && shownPanel === undefined && !showSectionList && (
                <TabStepper page={page} onBrowseSections={() => setBrowsingSections(true)} />
              )}
              {content}
            </div>
          </div>
          {shownPanel === undefined && selected !== undefined && !showSectionList && (
            <div className={`flex flex-col ${pad}`}>
              <SettingDetail page={page} definition={selected} />
            </div>
          )}
          {state.confirmDiscard && (
            <div className={`flex flex-col ${pad}`}>
              <DiscardNotice page={page} />
            </div>
          )}
          <div
            className={`flex ${narrow ? "flex-col" : `flex-row items-center ${gapOf(2)}`} ${pad}`}
          >
            <div className="flex flex-col flex-1 min-w-0">
              {state.notice !== undefined ? (
                <span className={theme.typography.footnote}>{state.notice}</span>
              ) : (
                shownPanel === undefined && (
                  <HintLine
                    hints={withSave(ui.hints, config)}
                    align="text-left"
                    {...(narrow ? {} : { width: columns - 4 - RESET_WIDE })}
                  />
                )
              )}
            </div>
            <div
              className={`flex flex-row items-center justify-end ${narrow ? "" : "shrink-0"} ${gapOf(1)}`}
            >
              <ResetAction
                page={page}
                size={short ? "compact" : undefined}
                className={narrow ? "flex-1" : ""}
              />
            </div>
          </div>
        </div>
      </EditField.Provider>
    </Refocus.Provider>
  );
}
