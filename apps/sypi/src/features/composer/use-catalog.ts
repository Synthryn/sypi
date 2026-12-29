import { useRef } from "react";
import { buildCatalog, type ActionCatalog } from "../../actions/catalog.ts";
import type { ActionOverrides } from "../../actions/overrides.ts";
import type { ActionRegistry, ActionSpec } from "../../actions/registry.ts";

/**
 * The resolved catalog of the registry's actions, rebuilt only when an action was added, replaced
 * or removed, or the overrides changed: a keystroke renders the composer without touching either.
 */
export function useCatalog(actions: ActionRegistry, overrides: ActionOverrides): ActionCatalog {
  const last = useRef<{
    readonly list: readonly ActionSpec[];
    readonly overrides: ActionOverrides;
    readonly catalog: ActionCatalog;
  }>(undefined);
  const list = actions.list();
  const prior = last.current;
  if (
    prior !== undefined &&
    prior.overrides === overrides &&
    prior.list.length === list.length &&
    prior.list.every((action, at) => action === list[at])
  )
    return prior.catalog;
  const catalog = buildCatalog(list, overrides);
  last.current = { list, overrides, catalog };
  return catalog;
}
