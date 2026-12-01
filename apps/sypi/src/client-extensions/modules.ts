import type { ClientModuleLoaders } from "./manager.ts";

/**
 * The client halves that ship with this build, by the module name a manifest's `clientSurfaces`
 * gives. They load the first time an enabled package asks, so a package that is off costs nothing.
 */
export const clientModules: ClientModuleLoaders = {
  "usage-stats": async () => (await import("../client-modules/stats/index.tsx")).statsModule,
  "terminal-panes": async () => (await import("../client-modules/panes/index.ts")).panesModule,
};
