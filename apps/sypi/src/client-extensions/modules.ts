import { panesActions } from "../client-modules/panes/actions.ts";
import type { SypiConfig } from "../config/schema.ts";
import type { ActionMeta } from "../actions/registry.ts";
import type { ClientModuleLoaders } from "./manager.ts";

/**
 * The client halves that ship with this build, by the module name a manifest's `clientSurfaces`
 * gives. The host registers each one's entries (pages from the manifest, `actions` from here) when
 * its package is enabled, but loads the module itself on first use, so an enabled package that is
 * never opened costs no more than a package that is off.
 */
export const clientModules: ClientModuleLoaders = {
  "usage-stats": {
    load: async () => (await import("../client-modules/stats/index.tsx")).statsModule,
  },
  "terminal-panes": {
    load: async () => (await import("../client-modules/panes/index.ts")).panesModule,
    actions: panesActions,
    // Its terminals fill the screen in Minimal.
    minimal: true,
  },
};

/**
 * Every action a bundled package may add, under the person's key settings. The keymap SyTUI reads
 * is compiled once per mount, so it must already hold their chords (and the person's rebindings);
 * a chord whose package is off finds no action and does nothing.
 */
export const bundledActions = (keys: SypiConfig["keys"]): readonly ActionMeta[] =>
  Object.values(clientModules).flatMap((module) => module.actions?.(keys) ?? []);
