import { buildCatalog, normalizeChord, type ActionCatalog } from "../../../actions/catalog.ts";
import { parseOverrides, type ActionOverrides } from "../../../actions/overrides.ts";
import { presetKeys, withPreset } from "../../../actions/presets.ts";
import type { ActionMeta } from "../../../actions/registry.ts";
import type { KeyPreset } from "../../../config/domains/key-presets.ts";

/** The `actions.keymap` table: keys per action id. */
export type Keymap = Readonly<
  Record<string, { readonly keys: readonly string[]; priority?: number }>
>;

export interface Holder {
  readonly id: string;
  readonly title: string;
}

/** The user's keymap laid over the key preset's: what the actions settle to. */
export const layered = (preset: KeyPreset, keymap: unknown): ActionOverrides =>
  withPreset(preset, parseOverrides({ keymap }).overrides);

/** The catalog the actions settle to under this keymap and key preset. */
export const catalogFor = (
  specs: readonly ActionMeta[],
  keymap: unknown,
  preset: KeyPreset = "default",
): ActionCatalog => buildCatalog(specs, layered(preset, keymap));

/** The keymap with `id` bound to `keys`; an action given its shipped keys again carries no entry. */
function withKeys(
  specs: readonly ActionMeta[],
  preset: KeyPreset,
  keymap: Keymap,
  id: string,
  keys: readonly string[],
): Keymap {
  const shipped = (presetKeys(preset, id) ?? specs.find((spec) => spec.id === id)?.keys ?? []).map(
    normalizeChord,
  );
  const { [id]: previous, ...rest } = keymap;
  const same = keys.length === shipped.length && keys.every((key, at) => key === shipped[at]);
  if (same && previous?.priority === undefined) return rest;
  return { ...rest, [id]: { ...previous, keys } };
}

/** `chord` for `id`, or the action that already holds it. */
export function rebind(
  specs: readonly ActionMeta[],
  preset: KeyPreset,
  keymap: Keymap,
  id: string,
  chord: string,
): { readonly keymap: Keymap } | { readonly holder: Holder } {
  const holder = catalogFor(specs, keymap, preset).byKey(chord);
  if (holder !== undefined && holder.id !== id) {
    return { holder: { id: holder.id, title: holder.title } };
  }
  return { keymap: withKeys(specs, preset, keymap, id, [chord]) };
}

/** `chord` goes to `id`; the holder takes the key `id` gave up, if it had one. */
export function swap(
  specs: readonly ActionMeta[],
  preset: KeyPreset,
  keymap: Keymap,
  id: string,
  chord: string,
): Keymap {
  const catalog = catalogFor(specs, keymap, preset);
  const holder = catalog.byKey(chord);
  const former = catalog.actions.find((action) => action.id === id)?.keys[0];
  const moved = withKeys(specs, preset, keymap, id, [chord]);
  if (holder === undefined || holder.id === id) return moved;
  const kept = holder.keys.filter((key) => key !== chord);
  return withKeys(specs, preset, moved, holder.id, [
    ...new Set([...kept, ...(former === undefined ? [] : [former])]),
  ]);
}

/** The keymap without any entry for `id`: the action falls back to its shipped keys. */
export function reset(keymap: Keymap, id: string): Keymap {
  const { [id]: _dropped, ...rest } = keymap;
  return rest;
}
