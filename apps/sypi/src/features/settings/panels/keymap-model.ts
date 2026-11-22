import {
  buildCatalog,
  normalizeChord,
  parseOverrides,
  type ActionCatalog,
} from "../../../actions/catalog.ts";
import type { ActionMeta } from "../../../actions/registry.ts";

/** The `actions.keymap` table: keys per action id. */
export type Keymap = Readonly<
  Record<string, { readonly keys: readonly string[]; priority?: number }>
>;

export interface Holder {
  readonly id: string;
  readonly title: string;
}

/** The catalog the actions settle to under this keymap. */
export const catalogFor = (specs: readonly ActionMeta[], keymap: unknown): ActionCatalog =>
  buildCatalog(specs, parseOverrides({ keymap }).overrides);

/** The keymap with `id` bound to `keys`; an action given its shipped keys again carries no entry. */
function withKeys(
  specs: readonly ActionMeta[],
  keymap: Keymap,
  id: string,
  keys: readonly string[],
): Keymap {
  const shipped = (specs.find((spec) => spec.id === id)?.keys ?? []).map(normalizeChord);
  const { [id]: previous, ...rest } = keymap;
  const same = keys.length === shipped.length && keys.every((key, at) => key === shipped[at]);
  if (same && previous?.priority === undefined) return rest;
  return { ...rest, [id]: { ...previous, keys } };
}

/** `chord` for `id`, or the action that already holds it. */
export function rebind(
  specs: readonly ActionMeta[],
  keymap: Keymap,
  id: string,
  chord: string,
): { readonly keymap: Keymap } | { readonly holder: Holder } {
  const holder = catalogFor(specs, keymap).byKey(chord);
  if (holder !== undefined && holder.id !== id) {
    return { holder: { id: holder.id, title: holder.title } };
  }
  return { keymap: withKeys(specs, keymap, id, [chord]) };
}

/** `chord` goes to `id`; the holder takes the key `id` gave up, if it had one. */
export function swap(
  specs: readonly ActionMeta[],
  keymap: Keymap,
  id: string,
  chord: string,
): Keymap {
  const catalog = catalogFor(specs, keymap);
  const holder = catalog.byKey(chord);
  const former = catalog.actions.find((action) => action.id === id)?.keys[0];
  const moved = withKeys(specs, keymap, id, [chord]);
  if (holder === undefined || holder.id === id) return moved;
  const kept = holder.keys.filter((key) => key !== chord);
  return withKeys(specs, moved, holder.id, [
    ...new Set([...kept, ...(former === undefined ? [] : [former])]),
  ]);
}

/** The keymap without any entry for `id`: the action falls back to its shipped keys. */
export function reset(keymap: Keymap, id: string): Keymap {
  const { [id]: _dropped, ...rest } = keymap;
  return rest;
}
