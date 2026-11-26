import { useEffect, useRef, type ReactElement } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "sytui";
import type { SettingDefinition } from "../../config/registry.ts";
import { Slot } from "../../slots/slot.tsx";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { matchesChord } from "../composer/model.ts";
import { KeyHints } from "../key-hints.tsx";
import { wrapRows } from "../page-shell.tsx";
import { Button, Card, Chip, Refocus } from "../ui.tsx";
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

/** Rows around the list: shell header and status line, title, tabs, notice, hints and buttons. */
const CHROME_ROWS = 10;
/** Rows a group card adds around its settings: border, heading, border. */
const CARD_ROWS = 3;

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
}: {
  readonly page: SettingsPage;
  readonly definition: SettingDefinition;
  readonly selected: boolean;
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
      className={`flex flex-col px-1 ${selected ? "bg-selected" : ""} ${theme.radius.control}`}
      onClick={() => page.select(definition.id)}
    >
      <div className="flex flex-row items-center gap-2">
        <span className="text-accent">{selected ? theme.icons.prompt : " "}</span>
        <span className={`${theme.typography.strong} text-ink`}>{definition.ui.label}</span>
        <span className="flex-1" />
        {pending !== undefined && <Chip tone="warning">{ui.unsaved}</Chip>}
        {!definition.hot && <Chip tone="warning">{ui.restart}</Chip>}
        <ValueChip value={value} selected={selected} />
      </div>
      <span className={`pl-3 text-subtle ${theme.typography.chrome}`}>
        {ui.descriptions ? definition.description : definition.id}
      </span>
      {selected && <span className={`pl-3 text-subtle ${theme.typography.chrome}`}>{detail}</span>}
    </div>
  );
}

function Tabs({ page }: { readonly page: SettingsPage }): ReactElement {
  const { config, theme } = useEnvironment();
  const { tab, query } = useStore(page.state, (s) => ({ tab: s.tab, query: s.query }), shallow);
  const count = page.visible().length;
  return (
    <div className="flex flex-row flex-wrap gap-x-1 px-2">
      {query.trim() === "" ? (
        page.tabs.map((name) => (
          <button
            key={name}
            className={`px-2 ${theme.radius.control} ${name === tab ? "bg-accent text-on-accent" : "text-subtle"}`}
            onClick={() => page.nextTab(page.tabs.indexOf(name) - page.tabs.indexOf(tab))}
          >
            {name}
          </button>
        ))
      ) : (
        <span className="text-subtle">{`${count} / ${page.definitions.length}  ${config.settingsUi.placeholder}`}</span>
      )}
    </div>
  );
}

/** The settings drawn in the rows left: the selection stays in view, each group under its card. */
function windowOf(
  list: readonly SettingDefinition[],
  at: number,
  budget: number,
  width: number,
  descriptions: boolean,
): { readonly first: number; readonly last: number } {
  const cost = (index: number, first: number): number => {
    const definition = list[index];
    if (definition === undefined) return 0;
    const heading = index === first || list[index - 1]?.ui.group !== definition.ui.group;
    const text = descriptions ? definition.description : definition.id;
    return (
      1 +
      wrapRows(text, Math.max(8, width - 8)).length +
      (index === at ? 1 : 0) +
      (heading ? CARD_ROWS : 0)
    );
  };
  const used = (first: number, last: number): number => {
    let sum = 0;
    for (let index = first; index <= last; index++) sum += cost(index, first);
    return sum;
  };
  let first = at;
  let last = at;
  // Grow around the selection, up first so it ends up near the middle, while rows are left.
  for (;;) {
    const up = first > 0 && used(first - 1, last) <= budget;
    if (up) first--;
    const down = last < list.length - 1 && used(first, last + 1) <= budget;
    if (down) last++;
    if (!up && !down) break;
  }
  return { first, last };
}

function shallow<T extends object>(a: T, b: T): boolean {
  return Object.entries(a).every(([key, value]) => Object.is(value, b[key as keyof T]));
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
  const { rows } = useRenderContext().viewport;
  const state = useStore(page.state, (s) => s);
  const list = page.visible(state);
  const editing = state.editing !== undefined;
  const error = page.editError(state);
  const shownPanel = panels.all.find((p) => p.id === state.panel);
  const Active = shownPanel?.View;
  const field = useRef<DirectHandle>(null);
  // The page took the composer's place: the field takes its focus, again after each mode switch.
  useEffect(() => field.current?.focus(), [editing]);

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
    } else if (!editing && plain && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      consume();
      page.move(event.key === "ArrowDown" ? 1 : -1);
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

  // Settings that fit in the rows left, around the selection.
  const budget = Math.max(4, rows - CHROME_ROWS - (editing ? 4 : 0));
  const at = Math.max(
    0,
    list.findIndex((d) => d.id === state.selected),
  );
  const columns = useRenderContext().viewport.columns;
  const { first, last } = windowOf(list, at, budget, columns, ui.descriptions);
  const shown = list.slice(first, last + 1);
  const groups = shown.reduce<SettingDefinition[][]>((all, definition) => {
    const group = all.at(-1);
    if (group?.[0]?.ui.group === definition.ui.group) group.push(definition);
    else all.push([definition]);
    return all;
  }, []);
  const selected = page.selectedDefinition(state);
  const { gap } = theme.spacing[config.density];

  return (
    <Refocus.Provider value={() => field.current?.focus()}>
      <div className={`flex flex-col flex-1 min-h-0 bg-canvas text-ink ${theme.typography.body}`}>
        <div className={`flex flex-row items-center px-2 bg-surface ${gap}`}>
          <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
            {ui.title}
          </span>
          <div
            className={`flex-1 px-2 bg-raised ${theme.radius.control}`}
            style={{ height: `${editing ? 4 : 1}rem` }}
          >
            <TextArea
              key={editing ? "edit" : "search"}
              ref={field}
              className="h-full w-full text-ink"
              placeholder={editing ? "" : ui.placeholder}
              value={state.panel !== undefined ? "" : editing ? (state.editing ?? "") : state.query}
              onChange={(value) => {
                if (state.panel !== undefined) return;
                if (editing) page.setEditText(value);
                else page.setQuery(value);
              }}
              onKeyDown={onKeyDown}
            />
          </div>
          <Button onClick={() => page.close()}>{ui.close}</Button>
        </div>
        {editing && error !== undefined && <span className="px-2 text-danger">{error}</span>}
        <Tabs page={page} />
        {Active !== undefined ? (
          <Active />
        ) : (
          <div className="flex flex-col flex-1 min-h-0 px-2">
            {list.length === 0 && <span className="text-subtle">{ui.noMatches}</span>}
            {groups.map((group) => {
              const definition = group[0];
              if (definition === undefined) return null;
              return (
                <Card
                  key={definition.id}
                  heading={
                    state.query === ""
                      ? definition.ui.group
                      : `${definition.ui.tab} / ${definition.ui.group}`
                  }
                >
                  {group.map((item) => (
                    <SettingRow
                      key={item.id}
                      page={page}
                      definition={item}
                      selected={item === selected}
                    />
                  ))}
                </Card>
              );
            })}
            {state.query === "" && (
              <Slot id={`settings.section.${slug(state.tab)}`} props={{ tab: state.tab }} />
            )}
          </div>
        )}
        <div className="flex flex-col px-2 bg-surface">
          {state.confirmDiscard ? (
            <span className="text-warning">{ui.discard}</span>
          ) : state.notice !== undefined ? (
            <span className="text-subtle">{state.notice}</span>
          ) : (
            <KeyHints hints={ui.hints} />
          )}
          <div className={`flex flex-row justify-end ${gap}`}>
            <Button kind="primary" onClick={() => page.save()}>
              {ui.save}
            </Button>
            <Button onClick={() => page.revert()}>{ui.revert}</Button>
            <Button onClick={() => page.resetSelected()}>{ui.reset}</Button>
          </div>
        </div>
      </div>
    </Refocus.Provider>
  );
}
