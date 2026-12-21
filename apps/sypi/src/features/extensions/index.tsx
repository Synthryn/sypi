import { createElement } from "react";
import type { Settings } from "../../config/settings.ts";
import type { ExtensionsSource } from "../../runtime/extensions.ts";
import type { PluginProfileSource } from "../../runtime/plugin-profile.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import type { ClientExtensions } from "../../client-extensions/manager.ts";
import type { Feature, FeatureContext } from "../feature.ts";
import { showToast } from "../toasts/hub.ts";
import { createContributions } from "./contributions.ts";
import { setPluginMenus } from "../context-menu/plugin-items.ts";
import { setPluginProviders } from "../../runtime/roles.ts";
import { setPluginNames } from "../tool-cards/plugin-names.ts";
import { createBundles } from "./bundles.ts";
import { createExtensions } from "./model.ts";
import { createSources, fetchIndexOverHttps, saveSourceList, type FetchIndex } from "./sources.ts";
import { createPluginProfile } from "./profile.ts";
import { offerMovedPackages } from "./upgrade.ts";
import { ExtensionsSheet } from "./sheet.tsx";
import { ExtensionsManager } from "./view.tsx";

export const EXTENSIONS_OPEN = "extensions.open";
/** Reads the installed packages and what they contribute again. */
export const EXTENSIONS_RELOAD = "extensions.reload";

/**
 * The extension manager: installed extensions as cards, a review of exactly what a package asks
 * for before it is installed, and install, update, enable, disable and remove, all live. It sits
 * first in the Plugins tab of Settings (slot `settings.section.plugins`) and in the palette
 * behind `extensions.open`. What installed extensions declare is drawn through the same slots and
 * actions as built-ins and leaves with them. Built per client because the source is the runtime's.
 */
export function extensionsFeature(deps: {
  readonly source: ExtensionsSource;
  /** The profile draft behind the plugin order and layout controls, with what packages register. */
  readonly profile?: { readonly source: PluginProfileSource; readonly views: PluginViews };
  /** Runs the client half of enabled packages that add pages or terminals. */
  readonly clients?: (context: FeatureContext) => ClientExtensions;
  /** Where the answer to the moved-packages offer is remembered; without it the offer is not made. */
  readonly settings?: Settings;
  /** Whether any conversation exists yet; the moved-packages offer is made only if one does. */
  readonly hadHistory?: () => Promise<boolean>;
  /** Reads a catalog source's index; the guarded https fetch unless a test supplies one. */
  readonly fetchIndex?: FetchIndex;
}): Feature {
  return {
    id: "extensions",
    install(context) {
      const { slots, actions, config, app } = context;
      const clients = deps.clients?.(context);
      const extensions = createExtensions(
        deps.source,
        () => config.get().extensions,
        () => config.get().extensionOps,
      );
      const bundles = createBundles(deps.source, {
        confirmRemove: () => config.get().extensions.confirmRemove,
        changed: extensions.refresh,
      });
      const profile =
        deps.profile === undefined
          ? undefined
          : createPluginProfile(
              deps.profile.source,
              deps.profile.views,
              () => config.get().extensionOps,
            );
      const settings = deps.settings;
      const sources =
        settings === undefined
          ? undefined
          : createSources({
              text: () => config.get().extensionSources,
              fetchIndex: deps.fetchIndex ?? fetchIndexOverHttps(),
              offline: () => config.get().privacy.offline,
              save: (urls) => saveSourceList(settings, urls),
            });
      const panel = {
        ...(profile === undefined ? {} : { profile, views: deps.profile?.views }),
        sources,
      };
      const contributions = createContributions({ slots });
      let lastInstalled = extensions.state.get().installed;
      const toasted = new Map<string, string>();
      const stop = extensions.state.subscribe(() => {
        const { installed } = extensions.state.get();
        if (installed === lastInstalled) return;
        lastInstalled = installed;
        // A problem the runtime newly reports (a view it refused, a package that stopped) is said once.
        for (const { id, name, problem } of installed) {
          if (problem === toasted.get(id)) continue;
          if (problem === undefined) toasted.delete(id);
          else {
            toasted.set(id, problem);
            const text = config
              .get()
              .extensionOps.problemToast.replace("{name}", name)
              .replace("{problem}", problem);
            if (text !== "") showToast(app, { tone: "warning", source: "plugin", from: id, text });
          }
        }
        contributions.sync(installed);
        clients?.sync(installed);
        setPluginNames(installed);
        setPluginMenus(installed);
        setPluginProviders(installed);
      });
      const section = slots.register({
        slot: "settings.section.plugins",
        owner: "extensions",
        // Installed plugins lead the tab; their settings, secrets and labels follow.
        op: { kind: "add", placement: "before" },
        render: () => createElement(ExtensionsManager, { extensions, bundles, ...panel }),
      });
      const sheet = slots.register({
        slot: "palette",
        owner: "extensions",
        op: { kind: "add" },
        render: () => createElement(ExtensionsSheet, { extensions, bundles, ...panel }),
      });
      const undo = actions.provide({
        id: EXTENSIONS_OPEN,
        run: () => extensions.open(),
      });
      // Extensions installed earlier draw their surfaces from the start, and a package that
      // starts or stops contributing changes them while the app runs.
      const stopOffer =
        deps.settings === undefined
          ? undefined
          : offerMovedPackages({
              settings: deps.settings,
              extensions,
              config,
              app,
              actions,
              hadHistory: deps.hadHistory ?? (async () => false),
            });
      // A command a package adds exists only once its list is read: a slash typed before that is held, not refused.
      actions.hold(extensions.refresh());
      // With `reload.auto` off a package that starts or stops shows its change on /reload.
      const unwatch = deps.source.onChanged?.(() => {
        if (config.get().reload.auto) void extensions.refresh();
      });
      const reload = actions.provide({
        id: EXTENSIONS_RELOAD,
        title: "Reload plugins",
        palette: false,
        async run() {
          await extensions.refresh();
          const { status, error } = extensions.state.get();
          return status === "failed"
            ? { ok: false, reason: error ?? "plugins unreadable" }
            : undefined;
        },
      });
      return () => {
        reload();
        unwatch?.();
        stopOffer?.();
        undo();
        stop();
        setPluginNames([]);
        setPluginMenus([]);
        setPluginProviders([]);
        contributions.dispose();
        clients?.dispose();
        extensions.close();
        extensions.dispose();
        for (const result of [section, sheet]) if (result.ok) result.registration.dispose();
      };
    },
  };
}
