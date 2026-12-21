import type { ActionResult } from "../../actions/registry.ts";
import { equal } from "../../config/files.ts";
import type { SettingDefinition, SettingsRegistry } from "../../config/registry.ts";
import type { Settings } from "../../config/settings.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import {
  defaultTarget,
  parseText,
  stepValue,
  tabsOf,
  targetsOf,
  visibleSettings,
  editTextOf,
  isChoice,
  type Pending,
} from "./model.ts";

export interface PageState {
  readonly open: boolean;
  readonly query: string;
  readonly tab: string;
  readonly selected: string | undefined;
  /** The reader has moved to or picked a setting; until then the first one is only the key target, not marked. */
  readonly touched: boolean;
  /** The text being edited for the selected setting; `undefined` while browsing. */
  readonly editing: string | undefined;
  /** The selected key binding waits for the chord that replaces it. */
  readonly capturing: boolean;
  /** The selected choice's menu is open. */
  readonly choosing: boolean;
  readonly pending: Readonly<Record<string, Pending>>;
  readonly notice: string | undefined;
  /** Closing was asked once with staged changes. */
  readonly confirmDiscard: boolean;
  /** The editor panel in front of the list, by id. */
  readonly panel: string | undefined;
  /** Whether the terminal draws images; the page reports it, rows that need it hide without. */
  readonly graphics: boolean;
  /** Bumped when applied settings change, so the page redraws provenance and values. */
  readonly revision: number;
}

export interface SettingsPage {
  readonly state: Store<PageState>;
  readonly definitions: readonly SettingDefinition[];
  readonly settings: Settings;
  readonly tabs: readonly string[];
  /** The listed settings under the current query and tab. */
  visible(state?: PageState): SettingDefinition[];
  /** How many settings a page lists (those that apply here), whatever the query. */
  count(tab: string): number;
  selectedDefinition(state?: PageState): SettingDefinition | undefined;
  /** The error of the open edit's text, `undefined` when it is valid or nothing is edited. */
  editError(state?: PageState): string | undefined;
  setGraphics(graphics: boolean): void;
  open(id?: string): void;
  /** Close; with staged changes the first call only warns. Returns whether it closed. */
  close(): boolean;
  /** Dismiss the unsaved-changes discard warning and continue editing. */
  cancelDiscard(): void;
  setQuery(query: string): void;
  move(delta: number): void;
  nextTab(delta: number): void;
  selectTab(tab: string): void;
  select(id: string): void;
  /** Open or close the selected choice's menu. */
  choose(open: boolean): void;
  /** Show an editor panel (see `panels/`) in place of the list; `undefined` returns to the list. */
  openPanel(id: string | undefined): void;
  /** A setting's value as the page shows it: staged, else in effect. */
  get(id: string): unknown;
  /** The name a value goes by, such as a theme's for its id; `undefined` when it has none. */
  nameOf(definition: SettingDefinition, value: unknown): string | undefined;
  /** Stage a value for a setting by id; the next Save writes it. */
  set(id: string, value: unknown): void;
  /** Drop a setting's staged change. */
  clear(id: string): void;
  /** Enter: toggle, open a choice's menu, start editing text, or wait for a key chord. */
  activate(): void;
  /** The chord pressed while a key binding is capturing: stages it as the new value. */
  capture(chord: string): void;
  cancelCapture(): void;
  adjust(direction: 1 | -1): void;
  setEditText(text: string): void;
  commitEdit(): void;
  cancelEdit(): void;
  resetSelected(): void;
  /** Whether Reset would change anything: the selected setting has a value of its own or a staged change. */
  canReset(): boolean;
  cycleTarget(): void;
  revert(): void;
  /** Whether Revert would undo anything: a staged change, an edit or a chord capture. */
  canRevert(): boolean;
  save(): void;
}

const INITIAL: PageState = {
  open: false,
  query: "",
  tab: "",
  selected: undefined,
  touched: false,
  editing: undefined,
  capturing: false,
  choosing: false,
  pending: {},
  notice: undefined,
  confirmDiscard: false,
  panel: undefined,
  graphics: true,
  revision: 0,
};

export function createSettingsPage(
  settings: Settings,
  registry: SettingsRegistry,
  messages: {
    readonly saved: () => string;
    readonly blocked: () => string;
    /** Enter on a setting that has its own picker: opens it, resolving to the refusal if any; `undefined` for any other setting. */
    readonly pick?: (definition: SettingDefinition) => Promise<ActionResult> | undefined;
    readonly name?: (definition: SettingDefinition, value: unknown) => string | undefined;
  },
): SettingsPage {
  const definitions = registry.definitions.filter((d) => d.internal !== true);
  const tabs = tabsOf(definitions);
  const state = createStore<PageState>({ ...INITIAL, tab: tabs[0] ?? "" });
  settings.observe(() => state.set((s) => ({ ...s, revision: s.revision + 1 })));

  const patch = (changes: Partial<PageState>): void => state.set((s) => ({ ...s, ...changes }));
  const listed = (s: PageState, query: string, tab: string): SettingDefinition[] =>
    visibleSettings(definitions, query, tab, {
      platform: process.platform,
      graphics: s.graphics,
      get: (id) => {
        const definition = registry.get(id);
        return definition === undefined ? undefined : current(definition);
      },
    });
  const visible = (s = state.get()): SettingDefinition[] => listed(s, s.query, s.tab);
  const selectedDefinition = (s = state.get()): SettingDefinition | undefined =>
    s.selected === undefined ? undefined : registry.get(s.selected);
  const firstVisible = (s: PageState): string | undefined => visible(s)[0]?.id;
  /** Keep a valid selection after the list changed. */
  const settle = (s: PageState): PageState =>
    s.selected !== undefined && visible(s).some((d) => d.id === s.selected)
      ? s
      : { ...s, selected: firstVisible(s) };

  const stage = (definition: SettingDefinition, change: Pending | undefined): void => {
    const rest = Object.fromEntries(
      Object.entries(state.get().pending).filter(([id]) => id !== definition.id),
    );
    patch({
      pending: change === undefined ? rest : { ...rest, [definition.id]: change },
      notice: undefined,
      confirmDiscard: false,
    });
  };
  const scopeOf = (definition: SettingDefinition): "global" | "project" | undefined =>
    state.get().pending[definition.id]?.scope ??
    defaultTarget(definition, settings.effective(definition).source);
  const stageValue = (definition: SettingDefinition, value: unknown): void => {
    const scope = scopeOf(definition);
    if (scope === undefined) {
      patch({ notice: `${definition.ui.label} cannot be saved to a file` });
      return;
    }
    // Back to what is in effect: nothing to write.
    stage(
      definition,
      equal(value, settings.effective(definition).value) && state.get().pending[definition.id]
        ? undefined
        : { kind: "set", value, scope },
    );
  };
  const current = (definition: SettingDefinition): unknown => {
    const pending = state.get().pending[definition.id];
    return pending?.kind === "set" ? pending.value : settings.effective(definition).value;
  };
  const editError = (s = state.get()): string | undefined => {
    const definition = selectedDefinition(s);
    if (s.editing === undefined || definition === undefined) return undefined;
    const parsed = parseText(definition, s.editing);
    return "error" in parsed ? parsed.error : undefined;
  };

  return {
    nameOf: (definition, value) => messages.name?.(definition, value),
    state,
    definitions,
    settings,
    tabs,
    visible,
    count: (tab) => listed(state.get(), "", tab).length,
    selectedDefinition,
    editError,
    setGraphics: (graphics) => {
      if (state.get().graphics !== graphics) state.set((s) => settle({ ...s, graphics }));
    },
    open(id) {
      const target = id === undefined ? undefined : registry.get(id);
      state.set((s) =>
        settle({
          ...s,
          open: true,
          query: "",
          editing: undefined,
          capturing: false,
          panel: undefined,
          notice: undefined,
          confirmDiscard: false,
          tab: target?.ui.tab ?? (s.tab === "" ? (tabs[0] ?? "") : s.tab),
          selected: target?.id ?? s.selected,
          touched: target !== undefined,
        }),
      );
    },
    close() {
      const s = state.get();
      if (Object.keys(s.pending).length > 0 && !s.confirmDiscard) {
        patch({ confirmDiscard: true });
        return false;
      }
      patch({
        open: false,
        query: "",
        panel: undefined,
        pending: {},
        editing: undefined,
        capturing: false,
        confirmDiscard: false,
        notice: undefined,
      });
      return true;
    },
    cancelDiscard: () => patch({ confirmDiscard: false }),
    setQuery: (query) =>
      state.set((s) => settle({ ...s, query, editing: undefined, capturing: false })),
    move(delta) {
      const list = visible();
      if (list.length === 0) return;
      const at = list.findIndex((d) => d.id === state.get().selected);
      const next = list[(Math.max(at, 0) + delta + list.length) % list.length];
      patch({
        selected: next?.id,
        touched: true,
        editing: undefined,
        capturing: false,
        choosing: false,
      });
    },
    nextTab(delta) {
      const at = tabs.indexOf(state.get().tab);
      const tab = tabs[(at + delta + tabs.length) % tabs.length] ?? state.get().tab;
      state.set((s) => settle({ ...s, tab, query: "", editing: undefined, capturing: false }));
    },
    selectTab(tab) {
      if (!tabs.includes(tab)) return;
      state.set((s) => settle({ ...s, tab, query: "", editing: undefined, capturing: false }));
    },
    openPanel: (panel) => patch({ panel, editing: undefined, capturing: false, query: "" }),
    get(id) {
      const definition = registry.get(id);
      return definition === undefined ? undefined : current(definition);
    },
    set(id, value) {
      const definition = registry.get(id);
      if (definition !== undefined) stageValue(definition, value);
    },
    clear(id) {
      const definition = registry.get(id);
      if (definition !== undefined) stage(definition, undefined);
    },
    select: (id) =>
      patch({ selected: id, touched: true, editing: undefined, capturing: false, choosing: false }),
    choose: (choosing) => patch({ choosing }),
    activate() {
      const definition = selectedDefinition();
      if (definition === undefined) return;
      const picking = messages.pick?.(definition);
      if (picking !== undefined) {
        void picking.then((result) => (result.ok ? undefined : patch({ notice: result.reason })));
        return;
      }
      if (definition.chord === true) {
        patch({ capturing: true });
        return;
      }
      if (isChoice(definition)) {
        patch({ choosing: true });
        return;
      }
      const next = stepValue(definition, current(definition), 1);
      if (next !== undefined && definition.type !== "integer") stageValue(definition, next);
      else patch({ editing: editTextOf(definition, current(definition)) });
    },
    capture(chord) {
      const definition = selectedDefinition();
      if (definition !== undefined && definition.chord === true) stageValue(definition, chord);
      patch({ capturing: false });
    },
    cancelCapture: () => patch({ capturing: false }),
    adjust(direction) {
      const definition = selectedDefinition();
      if (definition === undefined || isChoice(definition)) return;
      const next = stepValue(definition, current(definition), direction);
      if (next !== undefined) stageValue(definition, next);
    },
    setEditText: (editing) => patch({ editing }),
    commitEdit() {
      const s = state.get();
      const definition = selectedDefinition(s);
      if (definition === undefined || s.editing === undefined) return;
      const parsed = parseText(definition, s.editing);
      if ("error" in parsed) return;
      stageValue(definition, parsed.value);
      patch({ editing: undefined });
    },
    cancelEdit: () => patch({ editing: undefined }),
    resetSelected() {
      const definition = selectedDefinition();
      const scope = definition === undefined ? undefined : scopeOf(definition);
      if (definition === undefined || scope === undefined) return;
      const effective = settings.effective(definition);
      const unset = effective.source.layer === "default";
      stage(definition, unset ? undefined : { kind: "reset", scope });
    },
    canReset() {
      const definition = selectedDefinition();
      const scope = definition === undefined ? undefined : scopeOf(definition);
      if (definition === undefined || scope === undefined) return false;
      const pending = state.get().pending[definition.id];
      if (settings.effective(definition).source.layer === "default") return pending !== undefined;
      return pending?.kind !== "reset" || pending.scope !== scope;
    },
    cycleTarget() {
      const definition = selectedDefinition();
      if (definition === undefined) return;
      const targets = targetsOf(definition);
      const scope = scopeOf(definition);
      const next = targets[(targets.indexOf(scope ?? "global") + 1) % targets.length];
      const pending = state.get().pending[definition.id];
      if (next === undefined) return;
      const base: Pending = pending ?? { kind: "set", value: current(definition), scope: next };
      stage(definition, { ...base, scope: next });
    },
    revert: () =>
      patch({
        pending: {},
        editing: undefined,
        capturing: false,
        notice: undefined,
        confirmDiscard: false,
      }),
    canRevert() {
      const s = state.get();
      return Object.keys(s.pending).length > 0 || s.editing !== undefined || s.capturing;
    },
    save() {
      const s = state.get();
      if (s.editing !== undefined && editError(s) !== undefined) {
        patch({ notice: messages.blocked() });
        return;
      }
      if (s.editing !== undefined) this.commitEdit();
      const failures: string[] = [];
      const left: Record<string, Pending> = {};
      for (const [id, change] of Object.entries(state.get().pending)) {
        const definition = registry.get(id);
        if (definition === undefined) continue;
        const result =
          change.kind === "set"
            ? settings.set(definition, change.value, change.scope)
            : settings.reset(definition, change.scope);
        if (!result.ok) {
          failures.push(result.message);
          left[id] = change;
        }
      }
      patch({
        pending: left,
        notice: failures.length > 0 ? failures.join("; ") : messages.saved(),
        confirmDiscard: false,
      });
    },
  };
}
