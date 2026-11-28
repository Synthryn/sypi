import { createElement } from "react";
import type { ContributionRecord } from "../../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import type { Registration } from "../../slots/registry.ts";
import { ViewsHost } from "./host.tsx";
import { createStore } from "../../state/store.ts";
import type { Feature } from "../feature.ts";
import { syncCommands, unregisterCommands } from "./commands.ts";
import { Modules, type ModulesState, type ModuleView } from "./modules.tsx";
import { createPluginViews } from "./model.ts";
import {
  catalogueOf,
  parsePreferences,
  preferencesFromLayout,
  selectModules,
  type SidebarSide,
} from "./sidebar.ts";

const SIDES: readonly SidebarSide[] = ["left", "right"];

function componentsOf(records: readonly ContributionRecord[], layout: ContributionRecord) {
  if (layout.descriptor.kind !== "layout") return [];
  return layout.descriptor.components.flatMap((id) => {
    const found = records.find(
      (record) =>
        record.state === "eligible" &&
        record.descriptor.kind === "component" &&
        record.key.origin === layout.key.origin &&
        record.key.packageId === layout.key.packageId &&
        record.key.generation === layout.key.generation &&
        record.key.contributionId === id,
    );
    return found?.descriptor.kind === "component" ? [found.descriptor.root] : [];
  });
}

/**
 * What installed packages publish, drawn natively: their forms, choices and notices inside a frame
 * the host owns (slot `plugin.views`), their layouts as sidebar modules with a fold of their own
 * (slots `sidebar.left` and `sidebar.right`) and their commands as slash commands. Folds are the
 * person's and outlive the package being turned off and on.
 */
export function pluginViewsFeature(deps: {
  readonly views: PluginViews;
  readonly dataRoot?: string;
}): Feature {
  return {
    id: "plugin-views",
    install({ slots, actions, config, client }) {
      const { views } = deps;
      const model = createPluginViews(views, () => config.get().pluginViews, deps.dataRoot);
      const modules = createStore<ModulesState>({ left: [], right: [] });
      /** Folds the person chose, by module key: independent of each other and of registration. */
      const folds = new Map<string, boolean>();
      const shown = new Map<SidebarSide, Registration>();
      const toggle = (key: string): void => {
        const now = modules.get();
        const current = [...now.left, ...now.right].find((module) => module.key === key);
        folds.set(key, !(current?.expanded ?? true));
        sync();
      };
      function sync(): void {
        const ui = config.get().pluginViews;
        const records = views.records();
        const preferences = parsePreferences(ui.sidebar) ?? preferencesFromLayout(views.layout());
        const selected = selectModules(
          preferences,
          catalogueOf(records, { side: ui.defaultSide, expanded: ui.defaultExpanded }),
        ).filter(({ effectiveVisible }) => effectiveVisible);
        const next: Record<SidebarSide, ModuleView[]> = { left: [], right: [] };
        for (const { definition, preference } of selected) {
          const layout = records.find(
            (record) =>
              record.state === "eligible" &&
              record.descriptor.kind === "layout" &&
              `${record.key.origin}/${record.key.packageId}/${record.key.contributionId}` ===
                definition.key,
          );
          if (layout === undefined) continue;
          next[preference.side].push({
            key: definition.key,
            origin: layout.key.origin,
            packageId: layout.key.packageId,
            expanded: folds.get(definition.key) ?? preference.expanded,
            components: componentsOf(records, layout),
          });
        }
        modules.set(next);
        for (const side of SIDES) {
          const drawn = shown.get(side);
          if (next[side].length === 0) {
            drawn?.dispose();
            shown.delete(side);
          } else if (drawn?.active !== true) {
            const result = slots.register({
              slot: `sidebar.${side}`,
              owner: "plugin-views",
              op: { kind: "add" },
              render: (() => createElement(Modules, { store: modules, side, toggle })) as never,
            });
            if (result.ok) shown.set(side, result.registration);
          }
        }
        syncCommands(views, actions, () => config.get().pluginViews);
      }
      const surface = slots.register({
        slot: "plugin.views",
        owner: "plugin-views",
        op: { kind: "add" },
        render: (() => createElement(ViewsHost, { model, client })) as never,
      });
      const stops = [views.subscribe(sync), config.subscribe(sync)];
      sync();
      return () => {
        for (const stop of stops) stop();
        model.dispose();
        for (const drawn of shown.values()) drawn.dispose();
        shown.clear();
        unregisterCommands(actions);
        if (surface.ok) surface.registration.dispose();
      };
    },
  };
}
