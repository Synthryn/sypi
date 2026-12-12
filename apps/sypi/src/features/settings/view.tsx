import { useCallback, useEffect, useMemo, useRef, type ReactElement } from "react";
import {
  useFocusManagerRef,
  useRenderContext,
  VirtualFeed,
  type DirectHandle,
  type VirtualFeedHandle,
} from "sytui";
import type { SettingDefinition } from "../../config/registry.ts";
import { Slot } from "../../slots/slot.tsx";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { matchesChord } from "../composer/model.ts";
import { HintLine } from "../hint-line.tsx";
import { PageField } from "../page-field.tsx";
import { Refocus } from "../../ui/page-focus.ts";
import { IconButton } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { gap as gapOf, gapY, px } from "../../ui/space.ts";
import { slug } from "./model.ts";
import { EditField, SettingCard, SettingDetail } from "./row.tsx";
import { PageActions, Sidebar, TabStepper } from "./tabs.tsx";
import { chordOf, pressed } from "./panels/chords.ts";
import type { Panels } from "./panels/index.tsx";
import type { PanelKey } from "./panels/types.ts";
import { withSave } from "./panels/frame.tsx";
import type { SettingsPage } from "./state.ts";

type KeyEvent = PanelKey & { preventDefault(): void; stopPropagation(): void };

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
/** Columns the Reset, Revert and Save buttons need at regular size, with their gaps. */
const ACTIONS_WIDE = 44;

/** The full-screen Settings page: tabs, search, one row per setting, explicit Save. */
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
  // The page took the composer's place: the field takes its focus, again after each mode switch.
  useEffect(() => refocus(), [editing, refocus]);
  /** The list's box, for the room the selected row must fit in. */
  const body = useRef<DirectHandle>(null);
  const feed = useRef<VirtualFeedHandle>(null);
  const section = useRef<DirectHandle>(null);
  const sectionFocus = useFocusManagerRef(section);
  const selectedRow = useRef<DirectHandle>(null);
  // Scroll the selected row into view once per move or when its field or error line grows it; an unmounted one is asked for.
  const pending = useRef(true);
  const asked = useRef("");
  const revealKey = `${state.tab}:${state.query}:${state.selected}`;
  // A tab opens at its top: its first setting may sit below a long panel and must not pull the list down.
  const atTop = list[0]?.id === state.selected;
  const shownTab = useRef(state.tab);
  useEffect(() => {
    pending.current = shownTab.current === state.tab || !atTop;
    shownTab.current = state.tab;
  }, [revealKey, state.tab, atTop, editing, error]);
  const reveal = (): void => {
    const box = body.current?.getRect();
    if (!pending.current || !box) return;
    const row = selectedRow.current?.getRect();
    if (!row) {
      const at = items.findIndex((item) => !item.section && item.rows.some((d) => d === selected));
      if (at >= 0 && asked.current !== revealKey) {
        asked.current = revealKey;
        feed.current?.scrollToIndex(at, "start");
      }
      return;
    }
    const top = row.row - box.row;
    const overflow = row.row + row.height - (box.row + box.height);
    const delta = top < 0 || row.height > box.height ? top : Math.max(0, overflow);
    // Done only once the row is in place: a rect read while an earlier scroll is still landing is stale, and the next layout checks again.
    if (delta === 0) pending.current = false;
    else feed.current?.scrollBy(delta, "row");
  };
  const revealNow = useRef(reveal);
  revealNow.current = reveal;
  const revealKeyNow = useRef(revealKey);
  revealKeyNow.current = revealKey;
  // A row that grew (its field opened, an error line came) is revealed again, as the effect that asked
  // read its rect before the new lines were laid out; heights compare within one selection only.
  const placed = useRef({ key: "", height: 0 });
  const onPlaced = useCallback(() => {
    const height = selectedRow.current?.getRect()?.height ?? 0;
    const key = revealKeyNow.current;
    if (placed.current.key === key && height > placed.current.height) pending.current = true;
    placed.current = { key, height };
    revealNow.current();
  }, []);
  useEffect(reveal);

  const onKeyDown = (event: KeyEvent): void => {
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    const plain = event.modifiers.length === 0;
    // A terminal sends Shift+Tab as its own key, Previous.
    const tab =
      event.key === "Previous"
        ? -1
        : event.key === "Tab"
          ? event.modifiers.includes("shift")
            ? -1
            : 1
          : 0;
    if (state.capturing) {
      // The next key is the answer, whatever it is; a bare modifier waits for its key.
      consume();
      if (event.key === "Escape" && plain) page.cancelCapture();
      else {
        const chord = chordOf(event);
        if (chord !== undefined) page.capture(chord);
      }
      return;
    }
    const opening = editing ? undefined : panels.all.find((p) => pressed(event, p.chord(config)));
    if (opening !== undefined) {
      consume();
      panels.open(opening);
      return;
    }
    if (shownPanel?.key(event, config) === true) {
      consume();
      return;
    }
    const chords: readonly [string, () => void][] = [
      [ui.keySave, () => page.save()],
      [ui.keyReset, () => page.resetSelected()],
      [ui.keyRevert, () => page.revert()],
      [ui.keyScope, () => page.cycleTarget()],
    ];
    const chord = chords.find(([keys]) => keys !== "" && matchesChord(event, keys));
    if (chord !== undefined) {
      consume();
      chord[1]();
    } else if (shownPanel !== undefined) {
      // A panel with a search keeps the typing for the field.
      if (!panelSearch || event.key === "Escape" || tab !== 0) consume();
      if (event.key === "Escape" && plain) page.openPanel(undefined);
      else if (tab !== 0) {
        // Tab leaves an editor for the next tab, as it moves between tabs everywhere else.
        page.openPanel(undefined);
        page.nextTab(tab);
      }
    } else if (event.key === "Escape" && plain) {
      consume();
      if (editing) page.cancelEdit();
      else if (state.query !== "") page.setQuery("");
      else page.close();
    } else if (event.key === "Enter" && plain) {
      consume();
      if (editing) page.commitEdit();
      else page.activate();
    } else if (!editing && tab !== 0) {
      consume();
      page.nextTab(tab);
    } else if (!editing && plain && (event.key === "PageDown" || event.key === "PageUp")) {
      consume();
      const rows = Math.max(1, (body.current?.getRect()?.height ?? 2) - 1);
      feed.current?.scrollBy(event.key === "PageDown" ? rows : -rows, "row");
    } else if (!editing && plain && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      consume();
      // Up from the first setting steps into the panel above it, when it has anything to focus.
      const top = event.key === "ArrowUp" && list[0]?.id === state.selected && state.query === "";
      if (!top || sectionFocus.focusFirst() === null) page.move(event.key === "ArrowDown" ? 1 : -1);
    } else if (
      !editing &&
      plain &&
      state.query === "" &&
      (event.key === "ArrowLeft" || event.key === "ArrowRight")
    ) {
      consume();
      page.adjust(event.key === "ArrowRight" ? 1 : -1);
    }
  };

  const groups = list.reduce<SettingDefinition[][]>((all, definition) => {
    const group = all.at(-1);
    if (group?.[0]?.ui.group === definition.ui.group) group.push(definition);
    else all.push([definition]);
    return all;
  }, []);
  const selected = page.selectedDefinition(state);
  const searching = state.query.trim() !== "" && state.panel === undefined;
  const pad = px(useMetrics().page);
  const { columns, rows } = useRenderContext().viewport;
  const narrow = columns < config.responsive.narrowColumns;
  const tall = rows >= 30;
  // Compact density drops the blank rows between settings, as a short window does.
  const roomy = tall && config.density !== "compact";
  // A short window has no rows to spare: the hint and the compact buttons share one footer row.
  const short = !tall && !narrow;
  // On a phone the three buttons share the footer's width.
  const fill = narrow ? "flex-1" : "";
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
  const content =
    Active !== undefined ? (
      <Active />
    ) : (
      <div
        key={state.tab}
        ref={body}
        className={`flex flex-col flex-1 min-w-0 min-h-0 ${narrow ? pad : "pr-2"}`}
      >
        {list.length === 0 && <span className="text-subtle">{ui.noMatches}</span>}
        {/* Only the cards near the window are mounted: over a thousand settings per tab; a new query is a new list. */}
        <VirtualFeed
          key={`${state.tab}:${state.query}`}
          ref={feed}
          items={items}
          getKey={(item) => (item.section ? "section" : (item.rows[0]?.id ?? ""))}
          initialPosition="head"
          followTail={false}
          // The feed's trim of far cards shifts the rects a reveal reads, and the row lands off screen.
          overscan={4}
          className="flex flex-col flex-1 min-w-0 min-h-0"
          renderItem={(item) => {
            if (item.section)
              return (
                <div
                  ref={section}
                  className={`flex flex-col mb-row-1 ${gapY(1)}`}
                  onKeyDown={(event) => {
                    // A panel's field has no use for the page keys: they scroll the page, as from a row.
                    if (event.key.startsWith("Page")) return keys.current(event);
                    if (event.key !== "Escape" || event.modifiers.length > 0) return;
                    event.preventDefault();
                    event.stopPropagation();
                    field.current?.focus();
                  }}
                >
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
      </div>
    );

  const keys = useRef(onKeyDown);
  keys.current = onKeyDown;
  // Stable, like `refocus`: the rows read it from context.
  const edit = useMemo(
    () => ({ fieldRef: field, onKeyDown: (event: KeyEvent) => keys.current(event) }),
    [],
  );
  const searchField = (
    <PageField
      testId="settings-search"
      fieldRef={editing ? search : field}
      fieldKey="search"
      placeholder={state.capturing ? ui.capture : (shownPanel?.search?.(config) ?? ui.placeholder)}
      value={panelSearch || state.panel === undefined ? state.query : ""}
      onChange={(value) => {
        if (state.panel !== undefined && !panelSearch) return;
        page.setQuery(value);
      }}
      onKeyDown={onKeyDown}
    />
  );
  const closeButton = (
    <IconButton
      icon="close"
      variant="quiet"
      tabStop={false}
      label={ui.close}
      onPress={() => page.close()}
    />
  );
  return (
    <Refocus.Provider value={refocus}>
      <EditField.Provider value={edit}>
        <div
          className={`flex flex-col flex-1 min-h-0 bg-canvas text-ink ${gapY(narrow ? 0 : 1)} ${theme.typography.body}`}
        >
          <div
            className={`flex flex-row items-center ${gapOf(2)} ${pad} ${tall && !narrow ? "pt-row-1" : ""}`}
          >
            <span
              className={`${narrow ? "flex-1" : ""} ${theme.typography.body} ${theme.typography.strong} text-ink`}
            >
              {ui.title}
            </span>
            {narrow ? null : searchField}
            {closeButton}
          </div>
          {narrow && <div className={`flex flex-row ${pad}`}>{searchField}</div>}
          {searching && (
            <span className={`${pad} ${theme.typography.footnote}`}>
              {`${list.length} / ${page.definitions.length}  ${ui.placeholder}`}
            </span>
          )}
          {narrow && !searching && <TabStepper page={page} />}
          {!narrow && !searching ? (
            <div className={`flex flex-row flex-1 min-h-0 ${gapOf(2)} ${pad}`}>
              <Sidebar page={page} />
              {content}
            </div>
          ) : (
            content
          )}
          {shownPanel === undefined && selected !== undefined && (
            <div className={`flex flex-col ${pad}`}>
              <SettingDetail page={page} definition={selected} />
            </div>
          )}
          <div
            className={`flex ${narrow ? "flex-col" : `flex-row items-center ${gapOf(2)}`} ${pad}`}
          >
            <div className="flex flex-col flex-1 min-w-0">
              {state.confirmDiscard ? (
                <span className="text-warning">{ui.discard}</span>
              ) : state.notice !== undefined ? (
                <span className={theme.typography.footnote}>{state.notice}</span>
              ) : (
                shownPanel === undefined && (
                  <HintLine
                    hints={withSave(ui.hints, config)}
                    align="text-left"
                    {...(narrow ? {} : { width: columns - 4 - (short ? 36 : ACTIONS_WIDE) })}
                  />
                )
              )}
            </div>
            <div
              className={`flex flex-row items-center justify-end ${narrow ? "" : "shrink-0"} ${gapOf(1)}`}
            >
              <PageActions page={page} size={short ? "compact" : undefined} className={fill} />
            </div>
          </div>
        </div>
      </EditField.Provider>
    </Refocus.Provider>
  );
}
