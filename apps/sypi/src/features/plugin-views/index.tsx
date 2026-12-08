import { createElement } from "react";
import type { ContributionRecord } from "../../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import type { Registration } from "../../slots/registry.ts";
import { DockedViews, dockedOf } from "./docked.tsx";
import { isDocked, newestPerView } from "./text.ts";
import { ViewsHost } from "./host.tsx";
import { createStore } from "../../state/create-store.ts";
import type { Feature } from "../feature.ts";
import type { ExtensionsSource } from "../../runtime/extensions.ts";
import {
  commandMetaOf,
  PLUGIN_PANEL_CLOSE,
  syncCommands,
  unregisterCommands,
  type CommandMeta,
} from "./commands.ts";
import { Modules, type ModulesState, type ModuleView } from "./modules.tsx";
import { createPluginViews } from "./model.ts";
import {
  catalogueOf,
  parsePreferences,
  preferencesFromLayout,
  selectModules,
  type SidebarSide,
} from "./sidebar.ts";

const SIDES: readonly SidebarSide[] = ["left", "right", "home"];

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
 * (slots `sidebar.left` and `sidebar.right`; layouts placed `top` are home dashboard cards) and their commands as slash commands. Folds are the
 * person's and outlive the package being turned off and on.
 */
export function pluginViewsFeature(deps: {
  readonly views: PluginViews;
  readonly dataRoot?: string;
  /** The installed packages, for the icons and aliases their manifests give commands. */
  readonly extensions?: ExtensionsSource;
}): Feature {
  return {
    id: "plugin-views",
    install({ slots, actions, config, client, app }) {
      const { views } = deps;
      const model = createPluginViews(views, () => config.get().pluginViews, deps.dataRoot);
      const modules = createStore<ModulesState>({ left: [], right: [], home: [] });
      /** Folds the person chose, by module key: independent of each other and of registration. */
      const folds = new Map<string, boolean>();
      const shown = new Map<SidebarSide, Registration>();
      const toggle = (key: string): void => {
        const now = modules.get();
        const current = [...now.left, ...now.right].find((module) => module.key === key);
        folds.set(key, !(current?.expanded ?? true));
        sync();
      };
      let commandMeta: CommandMeta = new Map();
      const readMeta = (): void =>
        void deps.extensions?.list().then((listing) => {
          if (!listing.ok) return false;
          commandMeta = commandMetaOf(listing.installed);
          sync();
          return true;
        });
      function sync(): void {
        const ui = config.get().pluginViews;
        const records = views.records();
        const preferences = parsePreferences(ui.sidebar) ?? preferencesFromLayout(views.layout());
        const selected = selectModules(
          preferences,
          catalogueOf(records, { side: ui.defaultSide, expanded: ui.defaultExpanded }),
        ).filter(({ effectiveVisible }) => effectiveVisible);
        const next: Record<SidebarSide, ModuleView[]> = { left: [], right: [], home: [] };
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
              slot: side === "home" ? "home.card.plugins" : `sidebar.${side}`,
              owner: "plugin-views",
              op: { kind: "add" },
              // Layouts are sidebar modules: Minimal has no sidebars.
              mode: "full",
              render: () => createElement(Modules, { store: modules, side, toggle, client }),
            });
            if (result.ok) shown.set(side, result.registration);
          }
        }
        syncCommands(views, actions, () => config.get().pluginViews, commandMeta);
      }
      /** The docked panels hold one place in the chosen sidebar while any package has a live view to show. */
      let docked: { readonly side: SidebarSide; readonly registration: Registration } | undefined;
      function syncDock(): void {
        const ui = config.get().pluginViews;
        const want = dockedOf(model, model.state.get().deliveries, ui.dockedPanels).length > 0;
        if (docked !== undefined && (!want || docked.side !== ui.dockSide)) {
          docked.registration.dispose();
          docked = undefined;
        }
        if (!want || docked !== undefined) return;
        // Minimal has no sidebar: docked panels sit in the dock above the composer.
        const slot = config.get().ui.mode === "minimal" ? "session.dock" : `sidebar.${ui.dockSide}`;
        const result = slots.register({
          slot,
          owner: "plugin-views",
          op: { kind: "add" },
          render: () => createElement(DockedViews, { model, client }),
        });
        if (result.ok) docked = { side: ui.dockSide, registration: result.registration };
      }
      /** A live view in the panel above the composer crowds out the landing's artwork. */
      function syncOpen(): void {
        const ui = config.get().pluginViews;
        const open =
          ui.show &&
          newestPerView(model.state.get().deliveries).some(
            (delivery) =>
              delivery.delivery.kind !== "notification" &&
              !model.state.get().dismissed.includes(delivery.deliveryId) &&
              !model.isHistory(delivery) &&
              !isDocked(ui.dockedPanels, delivery),
          );
        app.set((state) =>
          (state.panelOpen ?? false) === open
            ? state
            : { ...state, panelOpen: open, ...(open ? {} : { panelFocused: false }) },
        );
      }
      const unregisterClose = actions.register({
        id: PLUGIN_PANEL_CLOSE,
        title: "Close plugin panel",
        owner: "core",
        palette: false,
        async run() {
          const { deliveries, dismissed } = model.state.get();
          const ui = config.get().pluginViews;
          // The panel nearest the composer is the newest one; docked and earlier-run panels are not closed here.
          const top = newestPerView(deliveries)
            .filter(
              (d) =>
                !dismissed.includes(d.deliveryId) &&
                !model.isHistory(d) &&
                !isDocked(ui.dockedPanels, d),
            )
            .at(-1);
          if (top === undefined) return { ok: false, reason: "no plugin panel is open" };
          model.dismiss(top.deliveryId);
          return { ok: true };
        },
      });
      const surface = slots.register({
        slot: "plugin.views",
        owner: "plugin-views",
        op: { kind: "add" },
        render: () => createElement(ViewsHost, { model, client, app }),
      });
      const stops = [
        views.subscribe(sync),
        config.subscribe(sync),
        model.state.subscribe(syncDock),
        config.subscribe(syncDock),
        model.state.subscribe(syncOpen),
        config.subscribe(syncOpen),
        ...[deps.extensions?.onChanged?.(readMeta)].flatMap((stop) => (stop ? [stop] : [])),
      ];
      readMeta();
      sync();
      syncDock();
      syncOpen();
      return () => {
        for (const stop of stops) stop();
        model.dispose();
        docked?.registration.dispose();
        for (const drawn of shown.values()) drawn.dispose();
        shown.clear();
        unregisterCommands(actions);
        unregisterClose();
        if (surface.ok) surface.registration.dispose();
      };
    },
  };
}
