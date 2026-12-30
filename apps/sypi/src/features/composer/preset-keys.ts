import { normalizeChord, type ActionCatalog } from "../../actions/catalog.ts";
import { SCROLL_ACTIONS, VIM_NORMAL, VIM_NORMAL_SCOPE } from "../../actions/preset-meta.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { AppStore } from "../../state/app-state.ts";
import { selectDraft } from "../../state/selectors.ts";
import type { FeatureContext } from "../feature.ts";
import { composerShortcut, FIND_OPEN } from "../find-bar/shortcut.ts";
import { COMPOSER_EOF, COMPOSER_INTERRUPT } from "./exit-keys.ts";
import { COMPOSER_PASTE_IMAGE } from "./use-paste-image.ts";
import { chordOf } from "../settings/panels/chords.ts";
import { APP_SUSPEND, undoHint } from "../../suspend-key.tsx";
import { postNotice } from "../../state/notice.ts";
import { matchesChord } from "./model.ts";

interface KeyEvent {
  readonly key: string;
  readonly shortcutKey?: string;
  readonly modifiers: readonly string[];
}

export interface ComposerKeyEvent extends KeyEvent {
  preventDefault(): void;
  stopPropagation(): void;
}

/**
 * The vim edit command a typed key spells. Commands are US letters, also where the layout types
 * another script, and `D` is not `d`: the typed letter's case is kept.
 */
export function vimLetter(event: KeyEvent): string | undefined {
  if (event.key.length !== 1 || !event.modifiers.every((mod) => mod === "shift")) return undefined;
  const letter = event.shortcutKey ?? event.key;
  return event.key === event.key.toLowerCase() ? letter : letter.toUpperCase();
}

/** With the vim preset set to start in normal mode, puts the composer there (at start, after a send). */
export function enterVimStart(app: AppStore, config: SypiConfig): void {
  const { preset, vimStartMode } = config.keyPresets;
  if (preset !== "vim" || vimStartMode !== "normal") return;
  app.set((state) => (state.vimNormal === true ? state : { ...state, vimNormal: true }));
}

const SCROLL_IDS: ReadonlySet<string> = new Set(Object.values(SCROLL_ACTIONS));

/** Chords the text field would read as caret moves (Ctrl+B is "left"): these actions are taken before it. */
const CHORD_IDS: ReadonlySet<string> = new Set([
  ...Object.values(SCROLL_ACTIONS),
  "palette.open",
  "sidebar.left.toggle",
  "sidebar.right.toggle",
  COMPOSER_INTERRUPT,
  COMPOSER_EOF,
  COMPOSER_PASTE_IMAGE,
]);

/** The chord a vim normal-mode key spells: `g`, `shift+g`, `/`, `ctrl+d`. */
function typed(event: KeyEvent): string {
  const mods = event.modifiers.map((mod) => (mod === "control" ? "ctrl" : mod));
  const key = event.shortcutKey ?? event.key;
  const letter = /^\p{L}$/u.test(key);
  if (letter && key !== key.toLowerCase() && !mods.includes("shift")) mods.push("shift");
  return normalizeChord(
    [...(letter ? mods : mods.filter((mod) => mod !== "shift")), key.toLowerCase()].join("+"),
  );
}

const isSuspendChord = (
  event: Parameters<typeof matchesChord>[0],
  catalog: ActionCatalog,
): boolean =>
  catalog.actions
    .find((action) => action.id === APP_SUSPEND)
    ?.keys.some((chord) => matchesChord(event, chord)) ?? false;

let undoHinted = false;

/**
 * What a key typed in the composer asks for instead of editing the text: the id of an action to
 * run, `null` to swallow the key (vim normal mode never types), or `undefined` to leave it to
 * the text field. Insert mode, and every preset but vim, leave typing alone: the only keys taken
 * are the find, scroll and sidebar chords the keymap binds (a text field would read those as cursor moves),
 * the suspend chord on an empty composer and, with the vim preset, the normal-mode key on an empty composer.
 */
export function composerKey(
  event: KeyEvent,
  view: {
    readonly context: FeatureContext;
    readonly sessionId: string;
    readonly running: boolean;
    readonly catalog: ActionCatalog;
    readonly config: SypiConfig;
  },
): string | null | undefined {
  const { context, sessionId, running, catalog, config } = view;
  const draft = selectDraft(context.client.get(), sessionId);
  const normal = context.app.get().vimNormal === true;
  const find = catalog.actions.find((action) => action.id === FIND_OPEN)?.keys;
  const shortcut = composerShortcut(event, config, find);
  if (shortcut !== undefined) return shortcut;
  // The text field reads Ctrl+Z as undo; with nothing typed there is nothing to undo, so it suspends.
  // With a draft it undoes instead: say why the first time.
  if (isSuspendChord(event, catalog)) {
    if (draft === "") return APP_SUSPEND;
    if (!undoHinted) postNotice(context.client, undoHint(chordOf(event) ?? ""));
    undoHinted = true;
  }
  const { preset, vimNormal } = config.keyPresets;
  if (preset === "vim") {
    if (!normal) {
      return draft === "" && !running && matchesChord(event, vimNormal) ? VIM_NORMAL : undefined;
    }
    const chord = typed(event);
    const bound = catalog.actions.find(
      (action) => action.keyScope === VIM_NORMAL_SCOPE && action.keys.includes(chord),
    );
    if (bound !== undefined) return bound.id;
    if (event.key.length === 1 && event.modifiers.every((mod) => mod === "shift")) return null;
  }
  // PageUp and PageDown scroll the conversation unmodified; the text field would move the caret.
  const scroll = catalog.actions.find(
    (action) =>
      SCROLL_IDS.has(action.id) && action.keys.some((chord) => matchesChord(event, chord)),
  );
  if (scroll !== undefined) return scroll.id;
  if (event.modifiers.length === 0) return undefined;
  return catalog.actions.find(
    (action) => CHORD_IDS.has(action.id) && action.keys.some((chord) => matchesChord(event, chord)),
  )?.id;
}
