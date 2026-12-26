import type { ActionRegistry } from "../../actions/registry.ts";
import { buildCatalog, type ResolvedAction } from "../../actions/catalog.ts";
import type { SypiConfig } from "../../config/schema.ts";

/** A titled group on the key basics step: its actions with their current keys. */
export interface KeyGroup {
  readonly title: string;
  readonly actions: readonly ResolvedAction[];
}

/** A theme the theme step offers; the step lists dark and light ones in two columns. */
export function keyGroups(config: SypiConfig, actions: ActionRegistry): readonly KeyGroup[] {
  const catalog = buildCatalog(actions.list(), config.actions);
  const titles = (config.onboarding.text["keyGroups"] ?? "").split(";");
  return config.onboarding.keyActions.flatMap((ids, at) => {
    const listed = ids.flatMap((id) => catalog.actions.find((action) => action.id === id) ?? []);
    return listed.length === 0 ? [] : [{ title: titles[at]?.trim() ?? "", actions: listed }];
  });
}
