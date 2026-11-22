import { useEffect, useRef, type ReactElement } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "sytui";
import type { SettingDefinition } from "../../config/registry.ts";
import { Slot } from "../../slots/slot.tsx";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { matchesChord } from "../composer/model.ts";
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

/** Lines a setting takes: label, description, provenance. */
const ROW_LINES = 3;
/** Rows around the list: title, search, tabs, notice, buttons, hints. */
const CHROME_ROWS = 7;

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
    `${ui.setIn} ${where}`,
    ...(ui.defaults ? [`${ui.defaultLabel} ${show(definition.default)}`] : []),
    ...(definition.type === "integer" ? [`${definition.min}..${definition.max}`] : []),
  ].join("  |  ");
  return (
    <div
      className={`flex flex-col px-2 ${selected ? "bg-raised" : ""}`}
      onClick={() => page.select(definition.id)}
    >
      <div className="flex flex-row gap-2">
        <span className="text-accent">{selected ? theme.icons.prompt : " "}</span>
        <span className={`${theme.typography.strong} ${selected ? "text-accent" : "text-ink"}`}>
          {definition.ui.label}
        </span>
        <span className="text-ink flex-1">{show(value)}</span>
        {pending !== undefined && <span className="text-warning">{ui.unsaved}</span>}
        {!definition.hot && <span className="text-warning">{ui.restart}</span>}
      </div>
      <span className="text-subtle">
        {ui.descriptions ? `${definition.id}: ${definition.description}` : definition.id}
      </span>
      <span className="text-subtle">{detail}</span>
    </div>
  );
}

function Tabs({ page }: { readonly page: SettingsPage }): ReactElement {
  const { config } = useEnvironment();
  const { tab, query } = useStore(page.state, (s) => ({ tab: s.tab, query: s.query }), shallow);
  const count = page.visible().length;
  return (
    <div className="flex flex-row gap-1 px-2 bg-surface">
      {query.trim() === "" ? (
        page.tabs.map((name) => (
          <button
            key={name}
            className={`px-1 ${name === tab ? "bg-accent text-on-accent" : "text-subtle"}`}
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

  // Window of rows around the selection, by lines.
  const budget = Math.max(ROW_LINES, rows - CHROME_ROWS - (editing ? 4 : 0));
  const at = Math.max(
    0,
    list.findIndex((d) => d.id === state.selected),
  );
  const fit = Math.max(1, Math.floor(budget / ROW_LINES) - 1);
  const first = Math.max(0, at - fit + 1);
  const shown = list.slice(first, first + fit + 1);
  const selected = page.selectedDefinition(state);

  return (
    <div className={`flex flex-col flex-1 min-h-0 bg-canvas text-ink ${theme.typography.body}`}>
      <div className="flex flex-row gap-2 px-2 bg-surface">
        <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
          {ui.title}
        </span>
        <span className="text-accent">{theme.icons.prompt}</span>
        <div className="flex-1" style={{ height: `${editing ? 4 : 1}rem` }}>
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
      </div>
      {editing && error !== undefined && <span className="px-2 text-danger">{error}</span>}
      <Tabs page={page} />
      {Active !== undefined ? (
        <Active />
      ) : (
        <div className="flex flex-col flex-1 min-h-0">
          {list.length === 0 && <span className="px-2 text-subtle">{ui.noMatches}</span>}
          {shown.map((definition, offset) => {
            const previous = list[first + offset - 1];
            const heading = previous?.ui.group !== definition.ui.group || offset === 0;
            return (
              <div key={definition.id} className="flex flex-col">
                {heading && (
                  <span className={`px-2 ${theme.typography.strong} text-accent`}>
                    {state.query === ""
                      ? definition.ui.group
                      : `${definition.ui.tab} / ${definition.ui.group}`}
                  </span>
                )}
                <SettingRow
                  page={page}
                  definition={definition}
                  selected={definition === selected}
                />
              </div>
            );
          })}
          {state.query === "" && (
            <Slot id={`settings.section.${slug(state.tab)}`} props={{ tab: state.tab }} />
          )}
        </div>
      )}
      <div className="flex flex-row gap-2 px-2 bg-surface">
        <span className={`flex-1 ${state.confirmDiscard ? "text-warning" : "text-subtle"}`}>
          {state.confirmDiscard ? ui.discard : (state.notice ?? ui.hints)}
        </span>
        <button
          className={`px-2 bg-accent text-on-accent ${theme.radius.control}`}
          onClick={() => page.save()}
        >
          {ui.save}
        </button>
        <button
          className={`px-2 bg-raised text-ink ${theme.radius.control}`}
          onClick={() => page.revert()}
        >
          {ui.revert}
        </button>
        <button
          className={`px-2 bg-raised text-ink ${theme.radius.control}`}
          onClick={() => page.resetSelected()}
        >
          {ui.reset}
        </button>
        <button
          className={`px-2 bg-raised text-ink ${theme.radius.control}`}
          onClick={() => page.close()}
        >
          {ui.close}
        </button>
      </div>
    </div>
  );
}
