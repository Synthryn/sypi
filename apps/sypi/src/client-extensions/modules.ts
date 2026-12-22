import { panesActions } from "../client-modules/panes/actions.ts";
import type { SypiConfig } from "../config/schema.ts";
import type { ActionMeta } from "../actions/registry.ts";
import type { ClientModuleLoaders } from "./manager.ts";

/** The client halves that ship with this build, by a manifest's `clientSurfaces.module`. */
export const clientModules: ClientModuleLoaders = {
  "usage-stats": {
    load: async () => (await import("../client-modules/stats/index.tsx")).statsModule,
  },
  "terminal-panes": {
    load: async () => (await import("../client-modules/panes/index.ts")).panesModule,
    actions: panesActions,
    // Its terminals fill the screen in Zen.
    zen: true,
  },
};

/**
 * The keymap is compiled once per mount, so it must already hold every bundled package's chords; a
 * chord whose package is off finds no action.
 */
export const bundledActions = (keys: SypiConfig["keys"]): readonly ActionMeta[] =>
  Object.values(clientModules).flatMap((module) => module.actions?.(keys) ?? []);
