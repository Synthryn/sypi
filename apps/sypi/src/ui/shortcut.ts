import { useMemo } from "react";
import { buildCatalog, type ActionCatalog } from "../actions/catalog.ts";
import type { ActionRegistry, ActionSpec } from "../actions/registry.ts";
import type { SypiConfig } from "../config/schema.ts";
import { useEnvironment } from "../theme/context.tsx";

/** `ctrl+shift+p` as `Ctrl+Shift+P`. */
export const formatChord = (chord: string): string =>
  chord
    .split("+")
    .map((part) => (part.length === 0 ? part : part[0]?.toUpperCase() + part.slice(1)))
    .join("+");

const built = new WeakMap<
  ActionRegistry,
  { list: readonly ActionSpec[]; overrides: SypiConfig["actions"]; catalog: ActionCatalog }
>();

/** One catalog per registry state and overrides, shared by every button that shows a shortcut. */
function catalogOf(actions: ActionRegistry, overrides: SypiConfig["actions"]): ActionCatalog {
  const list = actions.list();
  const known = built.get(actions);
  if (
    known !== undefined &&
    known.overrides === overrides &&
    known.list.length === list.length &&
    known.list.every((spec, at) => spec === list[at])
  )
    return known.catalog;
  const catalog = buildCatalog(list, overrides);
  built.set(actions, { list, overrides, catalog });
  return catalog;
}

/** The first key bound to an action under the user's keymap, ready to show; `undefined` when unbound. */
export function useShortcut(id: string): string | undefined {
  const { actions, config } = useEnvironment();
  const catalog = useMemo(() => catalogOf(actions, config.actions), [actions, config.actions]);
  const key = catalog.actions.find((action) => action.id === id)?.keys[0];
  return key === undefined ? undefined : formatChord(key);
}
