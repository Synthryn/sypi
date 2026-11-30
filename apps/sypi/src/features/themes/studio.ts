import { join } from "node:path";
import type { ThemeOverrides } from "../../config/domains/theme.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { createStore, type Store } from "../../state/create-store.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { LiveCatalog } from "../../theme/live.ts";
import { layer, type ThemeCatalog } from "../../theme/registry.ts";
import { builtinThemes, DEFAULT_THEME_ID } from "../../theme/themes/builtin.ts";
import type { ColorRole, Theme, ThemeSpec } from "../../theme/tokens.ts";
import { fill } from "../session-commands/model.ts";
import {
  deleteThemeFile,
  listThemeFiles,
  readThemeFile,
  themePath,
  writeThemeFile,
} from "./files.ts";
import {
  deriveFromAccent,
  draftSpec,
  FLAT,
  normalizeHex,
  nudge,
  resolveDraft,
  slug,
  type Draft,
} from "./model.ts";

export interface Notice {
  readonly ok: boolean;
  readonly text: string;
}

export interface StudioState {
  readonly open: boolean;
  readonly draft: Draft | undefined;
  /** The draft resolved; what the preview draws. */
  readonly theme: Theme | undefined;
  /** Row of the token list. */
  readonly selected: number;
  /** Text of the colour field, which may be mid-typing. */
  readonly hex: string;
  readonly hexValid: boolean;
  readonly file: string;
  readonly notice: Notice | undefined;
  readonly confirmRemove: boolean;
  /** Ids of the themes in the user folder. */
  readonly saved: ReadonlySet<string>;
}

const CLOSED: StudioState = {
  open: false,
  draft: undefined,
  theme: undefined,
  selected: 0,
  hex: "",
  hexValid: true,
  file: "",
  notice: undefined,
  confirmRemove: false,
  saved: new Set(),
};

const builtinSpec = (id: string): ThemeSpec | undefined =>
  builtinThemes().find((spec) => spec.id === id);
export const isBuiltinTheme = (id: string): boolean => builtinSpec(id) !== undefined;
const sameColors = (a: Theme["colors"], b: Theme["colors"]): boolean =>
  (Object.keys(a) as ColorRole[]).every((role) => a[role] === b[role]);

export interface Studio {
  readonly state: Store<StudioState>;
  /**
   * Opens the studio. With no `id` it starts on a copy of the current theme (a saved theme of the
   * user's opens itself); with one it edits that theme in place, a built-in as a user copy under
   * the same id that `remove` resets.
   */
  open(id?: string): void;
  close(): void;
  select(row: number): void;
  move(step: 1 | -1): void;
  /** The colour field's text changed: a full `#rrggbb[aa]` applies at once. */
  typeHex(text: string): void;
  /** Enter in the colour field: applies what is typed, shorthand included, and shows the full form. */
  commitHex(): void;
  nudge(change: "lighten" | "darken" | "hueDown" | "hueUp"): void;
  reset(): void;
  derive(): void;
  /** Turns the draft into a new theme of its colours, named after it, still to be saved. */
  duplicate(): void;
  /** Switches between the dark and the light ladder and derives the palette again from the accent. */
  flipScheme(): void;
  setName(name: string): void;
  setFile(path: string): void;
  save(): void;
  exportFile(): void;
  importFile(): void;
  remove(): void;
}

/**
 * The theme studio's editor state: a draft theme over its base, resolved on every edit, saved as a
 * user theme file (which the live catalog then hot-reloads) or exported as a self-contained file.
 */
export function createStudio(deps: {
  readonly app: AppStore;
  readonly config: Store<SypiConfig>;
  readonly catalog: ThemeCatalog | LiveCatalog;
}): Studio {
  const { app, config, catalog } = deps;
  const state = createStore<StudioState>(CLOSED);
  let specs = new Map<string, ThemeSpec>();
  let held: ThemeOverrides | undefined;
  let stopWaiting: (() => void) | undefined;
  const directory = (): string => config.get().theme.directory;
  const text = () => config.get().studio.text;
  const patch = (next: Partial<StudioState>): void => state.set((s) => ({ ...s, ...next }));
  const say = (ok: boolean, message: string): void => patch({ notice: { ok, text: message } });

  const restoreLive = (): void => {
    if (held === undefined) return;
    const original = held;
    held = undefined;
    config.set((c) => ({ ...c, theme: { ...c.theme, overrides: original } }));
  };
  const applyLive = (theme: Theme): void => {
    if (!config.get().studio.applyLive) return;
    held ??= config.get().theme.overrides;
    config.set((c) => ({ ...c, theme: { ...c.theme, overrides: { colors: theme.colors } } }));
  };

  /** Replaces the draft when it resolves; says why when it does not. */
  const setDraft = (draft: Draft, extra: Partial<StudioState> = {}): boolean => {
    let theme: Theme;
    try {
      theme = resolveDraft(specs, draft);
    } catch (error) {
      say(
        false,
        fill(text().failed, { reason: error instanceof Error ? error.message : String(error) }),
      );
      return false;
    }
    const row = extra.selected ?? state.get().selected;
    patch({
      draft,
      theme,
      hex: theme.colors[FLAT[row]?.role ?? "canvas"],
      hexValid: true,
      ...extra,
    });
    applyLive(theme);
    return true;
  };

  const role = (): ColorRole => FLAT[state.get().selected]?.role ?? "canvas";
  /** Sets the selected token; `typed` keeps the text of the field as it is instead of the colour. */
  const edit = (color: string, typed?: string): void => {
    const { draft } = state.get();
    if (draft === undefined) return;
    setDraft(
      { ...draft, edits: { ...draft.edits, [role()]: color } },
      { notice: undefined, confirmRemove: false, ...(typed === undefined ? {} : { hex: typed }) },
    );
  };
  const select = (row: number): void => {
    const selected = Math.max(0, Math.min(FLAT.length - 1, row));
    const theme = state.get().theme;
    patch({
      selected,
      notice: undefined,
      hexValid: true,
      hex: theme?.colors[FLAT[selected]?.role ?? "canvas"] ?? "",
    });
  };

  const derive = (flip: boolean): void => {
    const { draft, theme } = state.get();
    if (draft === undefined || theme === undefined) return;
    const scheme = flip ? (theme.scheme === "dark" ? "light" : "dark") : theme.scheme;
    const edits = { ...draft.edits, ...deriveFromAccent(theme.colors.accent, scheme) };
    setDraft({ ...draft, scheme, edits }, { notice: undefined, confirmRemove: false });
  };

  const stopAdopting = (): void => {
    stopWaiting?.();
    stopWaiting = undefined;
  };

  /** Switches the app to saved theme `id` once the live catalog serves these colours. */
  const adopt = (id: string, colors: Theme["colors"]): void => {
    stopAdopting();
    const ready = (): boolean => {
      const served = catalog.get(id);
      if (served === undefined || !sameColors(served.colors, colors)) return false;
      app.set((a) => (a.themeId === id ? a : { ...a, themeId: id }));
      restoreLive();
      return true;
    };
    if (!ready() && "subscribe" in catalog) {
      const stop = catalog.subscribe(() => {
        if (ready()) stopAdopting();
      });
      stopWaiting = stop;
    }
  };

  return {
    state,
    open(id) {
      const userFiles = listThemeFiles(directory());
      const current = id !== undefined && catalog.get(id) !== undefined ? id : app.get().themeId;
      const own = userFiles.find((f) => f.spec.id === current)?.spec;
      // The theme being edited sits on what it overrides, not on its own saved edits.
      specs = new Map(builtinThemes().map((spec) => [spec.id, spec]));
      for (const { spec } of userFiles) {
        if (spec.id !== current || spec.extends !== spec.id) layer(specs, spec);
      }
      const saved = new Set(userFiles.map((f) => f.spec.id));
      const base = catalog.get(current);
      let draft: Draft;
      if (own !== undefined) {
        draft = {
          id: own.id,
          name: own.name,
          ...(own.extends === undefined ? {} : { extends: own.extends }),
          ...(own.scheme === undefined ? {} : { scheme: own.scheme }),
          edits: { ...own.colors },
          fresh: false,
        };
      } else if (id !== undefined && builtinSpec(current) !== undefined) {
        draft = {
          id: current,
          name: base?.name ?? current,
          extends: current,
          edits: {},
          fresh: false,
        };
      } else {
        const name = `${base?.name ?? current} custom`;
        draft = { id: slug(name), name, extends: current, edits: {}, fresh: true };
      }
      const file = join(config.get().studio.exportDirectory, `${draft.id}.json`);
      state.set({ ...CLOSED, open: true, saved, file });
      setDraft(draft, { selected: 0 });
    },
    close() {
      stopAdopting();
      restoreLive();
      state.set(CLOSED);
    },
    select,
    move: (step) => select((state.get().selected + step + FLAT.length) % FLAT.length),
    typeHex(value) {
      // The three-digit shorthand waits for `commitHex`: deleting a digit would otherwise apply it.
      const color = /^#?([0-9a-f]{6}|[0-9a-f]{8})$/iu.test(value.trim())
        ? normalizeHex(value)
        : undefined;
      if (color === undefined) return patch({ hex: value, hexValid: value.trim() === "" });
      edit(color, value);
    },
    commitHex() {
      const color = normalizeHex(state.get().hex);
      if (color === undefined) return patch({ hexValid: false });
      edit(color);
    },
    nudge(change) {
      const theme = state.get().theme;
      if (theme === undefined) return;
      const { nudge: lightness, hueStep } = config.get().studio;
      const by = {
        lighten: { lightness },
        darken: { lightness: -lightness },
        hueDown: { hue: -hueStep },
        hueUp: { hue: hueStep },
      }[change];
      edit(nudge(theme.colors[role()], by));
    },
    reset() {
      const { draft } = state.get();
      if (draft === undefined || draft.edits[role()] === undefined) return;
      const { [role()]: _gone, ...edits } = draft.edits;
      setDraft({ ...draft, edits }, { notice: undefined });
    },
    derive: () => derive(false),
    duplicate() {
      const { draft, theme } = state.get();
      if (draft === undefined || theme === undefined) return;
      const name = fill(text().copyName, { name: draft.name });
      const copy: Draft = {
        id: slug(name),
        name,
        scheme: theme.scheme,
        edits: { ...theme.colors },
        fresh: true,
        basedOn: draft.name,
      };
      const file = join(config.get().studio.exportDirectory, `${copy.id}.json`);
      if (setDraft(copy, { notice: undefined, confirmRemove: false })) patch({ file });
    },
    flipScheme: () => derive(true),
    setName(name) {
      const { draft } = state.get();
      if (draft !== undefined) patch({ draft: { ...draft, name }, confirmRemove: false });
    },
    setFile(file) {
      patch({ file });
    },
    save() {
      const { draft, theme, saved } = state.get();
      if (draft === undefined || theme === undefined) return;
      const name = draft.name.trim();
      const id = draft.fresh ? slug(name) : draft.id;
      if (name === "" || id === "") return say(false, text().nameRequired);
      if (draft.fresh && builtinSpec(id) !== undefined) {
        return say(false, fill(text().builtinRefused, { id }));
      }
      if (draft.fresh && saved.has(id)) return say(false, fill(text().exists, { id }));
      const next: Draft = { ...draft, id, name, fresh: false };
      const path = themePath(directory(), id);
      try {
        writeThemeFile(path, draftSpec(next));
      } catch (error) {
        return say(false, fill(text().failed, { reason: String(error) }));
      }
      specs.set(id, draftSpec(next));
      patch({
        draft: next,
        saved: new Set([...saved, id]),
        notice: { ok: true, text: fill(text().saved, { name, file: path }) },
        confirmRemove: false,
      });
      adopt(id, theme.colors);
    },
    exportFile() {
      const { draft, theme, file } = state.get();
      if (draft === undefined || theme === undefined) return;
      const id = draft.fresh ? slug(draft.name) || draft.id : draft.id;
      try {
        writeThemeFile(file, { id, name: draft.name, scheme: theme.scheme, colors: theme.colors });
      } catch (error) {
        return say(false, fill(text().failed, { reason: String(error) }));
      }
      say(true, fill(text().exported, { file }));
    },
    importFile() {
      const read = readThemeFile(state.get().file);
      if ("problems" in read)
        return say(false, fill(text().failed, { reason: read.problems.join("; ") }));
      const { spec } = read;
      const imported: Draft = {
        id: spec.id,
        name: spec.name,
        ...(spec.extends === undefined ? {} : { extends: spec.extends }),
        ...(spec.scheme === undefined ? {} : { scheme: spec.scheme }),
        edits: { ...spec.colors },
        fresh: !state.get().saved.has(spec.id),
      };
      setDraft(imported, {
        notice: { ok: true, text: fill(text().imported, { name: spec.name }) },
      });
    },
    remove() {
      const { draft, saved, confirmRemove } = state.get();
      if (draft === undefined || !saved.has(draft.id)) return say(false, text().notSaved);
      if (!confirmRemove) return patch({ confirmRemove: true });
      deleteThemeFile(directory(), draft.id);
      const rest = new Set(saved);
      rest.delete(draft.id);
      const original = builtinSpec(draft.id);
      if (original !== undefined) {
        // A built-in goes back to what it shipped as; the app keeps showing it.
        patch({ saved: rest });
        setDraft(
          { id: draft.id, name: original.name, extends: draft.id, edits: {}, fresh: false },
          {
            notice: { ok: true, text: fill(text().resetDone, { name: original.name }) },
            confirmRemove: false,
          },
        );
        return;
      }
      specs.delete(draft.id);
      if (app.get().themeId === draft.id) {
        const fallback =
          draft.extends !== undefined && specs.has(draft.extends)
            ? draft.extends
            : DEFAULT_THEME_ID;
        app.set((a) => ({ ...a, themeId: fallback }));
      }
      patch({
        saved: rest,
        draft: { ...draft, fresh: true },
        confirmRemove: false,
        notice: { ok: true, text: fill(text().deleted, { name: draft.name }) },
      });
    },
  };
}
