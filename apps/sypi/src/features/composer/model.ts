import { buildCatalog, type ActionCatalog, type ActionOverrides } from "../../actions/catalog.ts";
import type { ActionMeta, ActionRegistry } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { cells } from "../../text/graphemes.ts";
import { CONNECTING_SESSION } from "../../runtime/pending.ts";
import { pressed } from "../settings/panels/chords.ts";
import { slashDescription, slashPosition } from "./slash-menu.ts";
import { fitsField } from "./field-limit.ts";
import { formatCount } from "../ledger/format.ts";

type ComposerConfig = SypiConfig["composer"];

/**
 * A large paste kept out of the visible text: `token` (a short numbered mark) stands for `text` until
 * sending; `label` is what its chip above the input says.
 */
export interface Paste {
  readonly token: string;
  readonly text: string;
  readonly label: string;
  /** The field kept only the beginning of what was pasted. */
  readonly cut?: boolean;
}

/** What stands in the input line for a chip; the chip above it carries the words. */
const pasteMark = (n: number): string => `[▣${n}]`;

/** What the composer remembers per session beyond the draft itself. */
export interface SessionMemory {
  pastes: Paste[];
  history: string[];
  /** Index into `history` while recalling; `undefined` while editing the live draft. */
  position: number | undefined;
  /** The live draft set aside while recalling history. */
  stash: string;
  /** The text one edit wiped out of the composer; Up on the empty composer brings it back. */
  cleared: string | undefined;
  /** An edit leaves history recall; one that empties a draft of more than a character (select all, cut) is kept for Up. */
  edited(before: string, after: string): void;
}

export type ComposerMemory = Map<string, SessionMemory>;

export function memoryOf(memory: ComposerMemory, key: string): SessionMemory {
  let entry = memory.get(key);
  if (entry === undefined && key !== CONNECTING_SESSION && key !== "") {
    // The runtime has just opened its session: chips and history made while connecting come along with the draft.
    entry = memory.get(CONNECTING_SESSION);
    if (entry !== undefined) {
      memory.delete(CONNECTING_SESSION);
      memory.set(key, entry);
    }
  }
  if (entry === undefined) {
    const fresh: SessionMemory = {
      pastes: [],
      history: [],
      position: undefined,
      stash: "",
      cleared: undefined,
      edited(before, after) {
        fresh.position = undefined;
        fresh.cleared = after === "" && before.length > 1 ? before : undefined;
      },
    };
    entry = fresh;
    memory.set(key, entry);
  }
  return entry;
}

export interface Edit {
  readonly start: number;
  readonly removed: number;
  readonly inserted: string;
}

/** The single replaced span that turns `before` into `after`. */
export function diffEdit(before: string, after: string): Edit {
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && before[start] === after[start]) start += 1;
  let tail = 0;
  while (
    tail < shortest - start &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail += 1;
  }
  return {
    start,
    removed: before.length - start - tail,
    inserted: after.slice(start, after.length - tail),
  };
}

export const countLines = (text: string): number => text.split("\n").length;

/** Whether a paste of `text` is big enough for the paste menu. */
export const pasteMenuOffered = (text: string, config: ComposerConfig): boolean =>
  config.pasteMenuLines > 0 && countLines(text) >= config.pasteMenuLines;

/** The edit when it is a single insertion that reaches the paste thresholds. */
export function bigPaste(before: string, after: string, config: ComposerConfig): Edit | undefined {
  const edit = diffEdit(before, after);
  const big =
    edit.inserted.length > edit.removed &&
    (countLines(edit.inserted) >= config.pasteLines ||
      edit.inserted.length >= config.pasteChars ||
      pasteMenuOffered(edit.inserted, config));
  return big ? edit : undefined;
}

/** The chip's words for a paste of `text`; a `cut` one says that its end is missing. */
export const pasteLabel = (text: string, config: ComposerConfig, cut = false): string =>
  config.pasteLabel
    .replaceAll("{lines}", String(countLines(text)))
    .replaceAll("{chars}", formatCount(text.length, config.locale)) +
  (cut ? " (cut at 16 KB)" : "");

/** Remembers `text` as a chip and returns the mark that stands for it in `draft`. */
export function addChip(
  draft: string,
  pastes: Paste[],
  text: string,
  label: string,
  cut = false,
): string {
  let n = 1;
  while (draft.includes(pasteMark(n)) || pastes.some((p) => p.token === pasteMark(n))) n += 1;
  const token = pasteMark(n);
  pastes.push({ token, text, label, cut });
  return token;
}

/**
 * Applies a user edit to the draft: a single insertion that reaches the paste thresholds, or that
 * the field cannot hold, becomes a chip mark and its text is remembered in `pastes`.
 */
export function collapsePaste(
  before: string,
  after: string,
  pastes: Paste[],
  config: ComposerConfig,
  cut = false,
): string {
  const edit =
    bigPaste(before, after, config) ?? (fitsField(after) ? undefined : diffEdit(before, after));
  if (edit === undefined) return after;
  const token = addChip(before, pastes, edit.inserted, pasteLabel(edit.inserted, config, cut), cut);
  return before.slice(0, edit.start) + token + after.slice(edit.start + edit.inserted.length);
}

/** The text to send: every chip still in the draft replaced by what was pasted. */
export function expandPastes(draft: string, pastes: readonly Paste[]): string {
  let text = draft;
  for (const paste of pastes) text = text.replace(paste.token, () => paste.text);
  return text;
}

/** Whether a key event matches a chord such as `alt+enter`; `ArrowUp` is the chord's `up`. */
export function matchesChord(
  event: { readonly key: string; readonly modifiers: readonly string[] },
  chord: string,
): boolean {
  return pressed(event, chord);
}

/** Where Alt+D stops: past any separators after `at`, then to the end of the word (readline's kill-word). */
function wordEnd(text: string, at: number): number {
  const word = /[\p{L}\p{N}_]/u;
  let end = at;
  while (end < text.length && !word.test(text[end] ?? "")) end++;
  while (end < text.length && word.test(text[end] ?? "")) end++;
  return end;
}

/** Alt+D: `text` without the word after `at` (the text field has no forward word delete). */
export function cutWord(text: string, at: number): string {
  const from = Math.min(at, text.length);
  return text.slice(0, from) + text.slice(wordEnd(text, from));
}

/** Rows the text occupies at `width` columns, counting soft wraps (unknown width: line breaks only). */
export function visualRows(text: string, width: number): number {
  let rows = 0;
  for (const line of text.split("\n")) {
    rows += width > 0 ? Math.max(1, Math.ceil(cells(line) / width)) : 1;
  }
  return rows;
}

export interface Completion {
  readonly actionId: string;
  /** The name that matched, without the slash. */
  readonly name: string;
  /** The other names of the action. */
  readonly aliases: readonly string[];
  readonly title: string;
  /** The action's semantic icon id, if it names one. */
  readonly icon: string | undefined;
}

/** Lower is better; `undefined` when `query` does not match `name`. */
export function matchRank(
  name: string,
  query: string,
  mode: ComposerConfig["completionMatch"],
): number | undefined {
  const lower = name.toLowerCase();
  if (lower === query) return 0;
  if (query === "" || lower.startsWith(query)) return 1;
  if (mode === "prefix") return undefined;
  const at = lower.indexOf(query);
  if (at >= 0) return 2 + at;
  let cursor = -1;
  let span = 0;
  for (const letter of query) {
    const next = lower.indexOf(letter, cursor + 1);
    if (next < 0) return undefined;
    span += cursor < 0 ? 0 : next - cursor - 1;
    cursor = next;
  }
  return 100 + span;
}

/** Slash commands matching the typed `/query`, best first, otherwise in the slash menu's order. */
export function completions(
  actions: readonly (Pick<ActionMeta, "id" | "title" | "slash"> & {
    readonly icon?: string | undefined;
    readonly retitled?: boolean | undefined;
  })[],
  query: string,
  mode: ComposerConfig["completionMatch"],
): Completion[] {
  const needle = query.toLowerCase();
  const ranked: { item: Completion; rank: number; order: number }[] = [];
  actions.forEach((action, order) => {
    const names = action.slash ?? [];
    let best: { name: string; rank: number } | undefined;
    for (const name of names) {
      const rank = matchRank(name, needle, mode);
      if (rank !== undefined && (best === undefined || rank < best.rank)) best = { name, rank };
    }
    if (best === undefined) return;
    const matched = best.name;
    ranked.push({
      item: {
        actionId: action.id,
        name: matched,
        aliases: names.filter((name) => name !== matched),
        title: (action.retitled ? undefined : slashDescription(action.id)) ?? action.title,
        icon: action.icon,
      },
      rank: best.rank,
      order: slashPosition(action.id) * actions.length + order,
    });
  });
  return ranked.toSorted((a, b) => a.rank - b.rank || a.order - b.order).map((r) => r.item);
}

/** `/name rest` split into its parts, or `undefined` when the text does not start with `prefix` and a name. */
export function parseSlash(
  text: string,
  prefix = "/",
): { name: string; argument: string } | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith(prefix)) return undefined;
  const match = /^(\S+)(?:\s+([\s\S]*))?$/u.exec(trimmed.slice(prefix.length));
  return match === null ? undefined : { name: match[1] ?? "", argument: (match[2] ?? "").trim() };
}

/**
 * The action a slash name answers to. A name nothing answers to yet may belong to a package whose
 * list is still being read, so it waits for those before it is called unknown; a path stays one.
 */
export async function resolveSlash(
  name: string | undefined,
  catalog: ActionCatalog,
  actions: ActionRegistry,
  overrides: ActionOverrides,
) {
  if (name === undefined) return undefined;
  const found = catalog.bySlash(name);
  if (found !== undefined || name.includes("/")) return found;
  await actions.settled();
  return buildCatalog(actions.list(), overrides).bySlash(name);
}
