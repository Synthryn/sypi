import { useEffect, useRef, type ReactElement, type RefObject } from "react";
import { useFocusManagerRef, useRenderContext, type DirectHandle } from "sytui";
import type { SettingDefinition } from "../../config/registry.ts";
import { Slot } from "../../slots/slot.tsx";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { matchesChord } from "../composer/model.ts";
import { HintLine } from "../hint-line.tsx";
import { PageField } from "../page-field.tsx";
import { Refocus } from "../ui.tsx";
import { Button, IconButton } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { gap as gapOf, gapY, px } from "../../ui/space.ts";
import { Card, Chip, SectionHeader } from "../../ui/surfaces.tsx";
import { describeSource, shownValue, show, slug } from "./model.ts";
import { pressed } from "./panels/chords.ts";
import type { Panels } from "./panels/index.tsx";
import type { SettingsPage } from "./state.ts";

interface KeyEvent {
  readonly key: string;
  readonly modifiers: readonly string[];
  preventDefault(): void;
  stopPropagation(): void;
}

/** Columns the compact Reset, Revert and Save buttons need, with their gaps. */
const ACTIONS_WIDE = 36;

function ValueChip({
  value,
  selected,
}: {
  readonly value: unknown;
  readonly selected: boolean;
}): ReactElement {
  const { theme } = useEnvironment();
  const tone =
    value === true
      ? "bg-success-soft text-success"
      : selected
        ? "bg-accent text-on-accent"
        : "bg-raised text-ink";
  return (
    <span className={`min-w-0 truncate px-2 ${theme.radius.control} ${tone}`}>{show(value)}</span>
  );
}

function SettingRow({
  page,
  definition,
  selected,
  rowRef,
}: {
  readonly page: SettingsPage;
  readonly definition: SettingDefinition;
  readonly selected: boolean;
  /** Set on the selected row, for the page to scroll it into view. */
  readonly rowRef: RefObject<DirectHandle | null>;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.settingsUi;
  const pending = useStore(page.state, (s) => s.pending[definition.id]);
  const effective = page.settings.effective(definition);
  const value = shownValue(effective, pending);
  const where = pending === undefined ? describeSource(effective.source) : pending.scope;
  const detail = [
    definition.id,
    `${ui.setIn} ${where}`,
    ...(ui.defaults ? [`${ui.defaultLabel} ${show(definition.default)}`] : []),
    ...(definition.type === "integer" ? [`${definition.min}..${definition.max}`] : []),
  ].join("  |  ");
  return (
    <div
      className={`flex flex-col px-2 ${selected ? "bg-selected" : ""} ${theme.radius.control}`}
      {...(selected ? { ref: rowRef } : {})}
      onClick={() => page.select(definition.id)}
    >
      <div className="flex flex-row flex-wrap items-center gap-x-2">
        <span className="text-accent">{selected ? theme.icons.prompt : " "}</span>
        <span className={`${theme.typography.strong} text-ink`}>{definition.ui.label}</span>
        <span className="flex-1" />
        {pending !== undefined && <Chip tone="warning" text={ui.unsaved} />}
        {!definition.hot && <Chip tone="warning" text={ui.restart} />}
        <ValueChip value={value} selected={selected} />
      </div>
      <span className={`pl-3 ${theme.typography.footnote}`}>
        {ui.descriptions ? definition.description : definition.id}
      </span>
      {selected && <span className={`pl-3 ${theme.typography.footnote}`}>{detail}</span>}
    </div>
  );
}

/** Fourteen tabs would take five rows on a phone: one row steps through them instead. */
function TabStepper({ page }: { readonly page: SettingsPage }): ReactElement {
  const { theme } = useEnvironment();
  const { page: padding } = useMetrics();
  const tab = useStore(page.state, (s) => s.tab);
  const at = page.tabs.indexOf(tab);
  return (
    <div className={`flex flex-row items-center ${gapOf(1)} ${px(padding)}`}>
      <Button variant="quiet" tabStop={false} label={"\u2039"} onPress={() => page.nextTab(-1)} />
      <span className={`flex-1 text-center ${theme.typography.headline} text-ink`}>
        {`${tab}  ${at + 1}/${page.tabs.length}`}
      </span>
      <Button variant="quiet" tabStop={false} label={"\u203a"} onPress={() => page.nextTab(1)} />
    </div>
  );
}

/** The tabs as a list down the left of a wide window; the open tab is filled. */
function Sidebar({ page }: { readonly page: SettingsPage }): ReactElement {
  const { theme } = useEnvironment();
  const tab = useStore(page.state, (s) => s.tab);
  return (
    <div className="flex flex-col shrink-0 overflow-y-auto" style={{ width: "22ch" }}>
      {page.tabs.map((name) => (
        <div
          key={name}
          className={`flex flex-row items-center px-2 truncate ${theme.radius.control} ${name === tab ? "bg-selected text-ink font-semibold" : "text-subtle"}`}
          onClick={() => page.nextTab(page.tabs.indexOf(name) - page.tabs.indexOf(tab))}
        >
          {name}
        </div>
      ))}
    </div>
  );
}

/** The full-screen Settings page: tabs, search, one row per setting, explicit Save. */
export function SettingsView({
  page,
  panels,
}: {
  readonly page: SettingsPage;
  readonly panels: Panels;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.settingsUi;
  const state = useStore(page.state, (s) => s);
  const list = page.visible(state);
  const editing = state.editing !== undefined;
  const error = page.editError(state);
  const shownPanel = panels.all.find((p) => p.id === state.panel);
  const Active = shownPanel?.View;
  const field = useRef<DirectHandle>(null);
  // The page took the composer's place: the field takes its focus, again after each mode switch.
  useEffect(() => field.current?.focus(), [editing]);
  const body = useRef<DirectHandle>(null);
  const section = useRef<DirectHandle>(null);
  const sectionFocus = useFocusManagerRef(section);
  const scrollBy = (rows: number): void => {
    const at = body.current?.getScroll();
    if (at !== null && at !== undefined) body.current?.scrollTo(Math.max(0, at.offset.row + rows));
  };
  const selectedRow = useRef<DirectHandle>(null);
  const pending = useRef(true);
  useEffect(() => {
    pending.current = true;
  }, [state.selected, state.tab]);
  // A new selection is moved into view once a frame has placed its row, by only as many rows as it is off.
  useEffect(() => {
    const box = body.current?.getRect();
    const row = selectedRow.current?.getRect();
    if (
      !pending.current ||
      box === null ||
      box === undefined ||
      row === null ||
      row === undefined
    ) {
      return;
    }
    pending.current = false;
    const above = box.row - row.row;
    const below = row.row + row.height - (box.row + box.height);
    if (above > 0) scrollBy(-above);
    else if (below > 0) scrollBy(below);
  });

  const onKeyDown = (event: KeyEvent): void => {
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    const plain = event.modifiers.length === 0;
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
      consume();
      if (event.key === "Escape" && plain) page.openPanel(undefined);
    } else if (event.key === "Escape" && plain) {
      consume();
      if (editing) page.cancelEdit();
      else page.close();
    } else if (event.key === "Enter" && plain) {
      consume();
      if (editing) page.commitEdit();
      else page.activate();
    } else if (!editing && event.key === "Tab") {
      consume();
      page.nextTab(event.modifiers.includes("shift") ? -1 : 1);
    } else if (!editing && plain && (event.key === "PageDown" || event.key === "PageUp")) {
      consume();
      const rows = Math.max(1, (body.current?.getRect()?.height ?? 2) - 1);
      scrollBy(event.key === "PageDown" ? rows : -rows);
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
  const metrics = useMetrics();
  const narrow = useRenderContext().viewport.columns < config.responsive.narrowColumns;
  const searching = state.query.trim() !== "";
  const pad = px(metrics.page);
  const { columns, rows } = useRenderContext().viewport;
  const tall = rows >= 30;
  // A short window has no rows to spare: the hint and the compact buttons share one footer row.
  const short = !tall && !narrow;
  const size = short ? "compact" : undefined;

  const content =
    Active !== undefined ? (
      <Active />
    ) : (
      <div
        key={state.tab}
        ref={body}
        className={`flex flex-col flex-1 min-w-0 min-h-0 ${narrow ? pad : "pr-2"} overflow-y-auto`}
      >
        <div className={`flex flex-col shrink-0 ${gapY(1)}`}>
          {state.query === "" && (
            <div
              ref={section}
              className={`flex flex-col ${gapY(1)}`}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || event.modifiers.length > 0) return;
                event.preventDefault();
                event.stopPropagation();
                field.current?.focus();
              }}
            >
              <Slot id={`settings.section.${slug(state.tab)}`} props={{ tab: state.tab }} />
            </div>
          )}
          {list.length === 0 && <span className="text-subtle">{ui.noMatches}</span>}
          {groups.map((group) => {
            const definition = group[0];
            if (definition === undefined) return null;
            return (
              <Card key={definition.id}>
                <SectionHeader
                  title={
                    state.query === ""
                      ? definition.ui.group
                      : `${definition.ui.tab} / ${definition.ui.group}`
                  }
                />
                {group.map((item) => (
                  <SettingRow
                    key={item.id}
                    page={page}
                    definition={item}
                    selected={item === selected}
                    rowRef={selectedRow}
                  />
                ))}
              </Card>
            );
          })}
        </div>
      </div>
    );

  const search = (
    <PageField
      fieldRef={field}
      fieldKey={editing ? "edit" : "search"}
      icon={editing ? "prompt" : "search"}
      placeholder={editing ? "" : ui.placeholder}
      rows={editing ? 4 : undefined}
      value={state.panel !== undefined ? "" : editing ? (state.editing ?? "") : state.query}
      onChange={(value) => {
        if (state.panel !== undefined) return;
        if (editing) page.setEditText(value);
        else page.setQuery(value);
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
      shortcut="Esc"
      onPress={() => page.close()}
    />
  );
  return (
    <Refocus.Provider value={() => field.current?.focus()}>
      <div
        className={`flex flex-col flex-1 min-h-0 bg-canvas text-ink ${gapY(1)} ${theme.typography.body}`}
      >
        <div className={`flex flex-row items-center ${gapOf(2)} ${pad} ${tall ? "pt-[16px]" : ""}`}>
          <span
            className={`${narrow ? "flex-1" : ""} ${theme.typography.title} ${theme.typography.strong} text-ink`}
          >
            {ui.title}
          </span>
          {narrow ? null : search}
          {closeButton}
        </div>
        {narrow && <div className={`flex flex-row ${pad}`}>{search}</div>}
        {editing && error !== undefined && <span className={`${pad} text-danger`}>{error}</span>}
        {searching && state.panel === undefined && (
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
        <div className={`flex ${short ? `flex-row items-center ${gapOf(2)}` : "flex-col"} ${pad}`}>
          <div className="flex flex-col flex-1 min-w-0">
            {state.confirmDiscard ? (
              <span className="text-warning">{ui.discard}</span>
            ) : state.notice !== undefined ? (
              <span className={theme.typography.footnote}>{state.notice}</span>
            ) : (
              shownPanel === undefined && (
                <HintLine
                  hints={ui.hints}
                  align="text-left"
                  {...(short ? { width: columns - 4 - ACTIONS_WIDE } : {})}
                />
              )
            )}
          </div>
          <div className={`flex flex-row items-center justify-end shrink-0 ${gapOf(1)}`}>
            <Button size={size} label={ui.reset} onPress={() => page.resetSelected()} />
            <Button size={size} label={ui.revert} onPress={() => page.revert()} />
            <Button size={size} variant="primary" label={ui.save} onPress={() => page.save()} />
          </div>
        </div>
      </div>
    </Refocus.Provider>
  );
}
