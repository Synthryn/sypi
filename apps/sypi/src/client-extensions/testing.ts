import type { PluginManifestClientSurfaces } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { Feature } from "../features/feature.ts";
import type { InstalledExtension } from "../runtime/extensions.ts";
import type { RuntimeControl } from "../runtime/control.ts";
import type { PluginViews } from "../runtime/plugin-views.ts";
import type { ClientModule } from "./api.ts";
import {
  createClientExtensions,
  type ClientExtensions,
  type ClientModuleLoader,
} from "./manager.ts";

/**
 * A feature that runs `module` as the client half of an enabled package that declares `surfaces`
 * (`undefined` for a package whose pages the host draws, or a function that imports it); `setEnabled` turns the package on or off live.
 */
export function moduleFeature(
  module: ClientModule | (() => Promise<ClientModule>) | undefined,
  options: {
    readonly surfaces: PluginManifestClientSurfaces;
    readonly control?: Partial<RuntimeControl>;
    readonly id?: string;
    readonly home?: string;
    /** The actions the package adds, as the host registers them before the module loads. */
    readonly actions?: ClientModuleLoader["actions"];
    /** What packages publish, for pages the host draws from a view. */
    readonly views?: PluginViews;
    /** Called each time the module is loaded. */
    readonly onLoad?: () => void;
  },
): Feature & {
  readonly setEnabled: (enabled: boolean) => void;
  /** Resolves once the module has loaded and activated. */
  readonly ready: () => Promise<void>;
} {
  let manager: ClientExtensions | undefined;
  const installed = (enabled: boolean): readonly InstalledExtension[] => [
    {
      id: options.id ?? "fixture",
      name: options.id ?? "fixture",
      version: "1.0.0",
      description: "",
      permissions: { mode: "inherit-profile" },
      program: undefined,
      files: [],
      commands: [],
      tools: [],
      surfaces: { statusSegments: [], actions: [] },
      clientSurfaces: options.surfaces,
      enabled,
    },
  ];
  return {
    id: "client-module-fixture",
    install(context) {
      manager = createClientExtensions({
        context,
        control: (options.control ?? {}) as RuntimeControl,
        home: options.home ?? "/tmp/sypi-test-home",
        loaders:
          options.surfaces.module === undefined || module === undefined
            ? {}
            : {
                [options.surfaces.module]: {
                  load: () => {
                    options.onLoad?.();
                    return typeof module === "function" ? module() : Promise.resolve(module);
                  },
                  ...(options.actions === undefined ? {} : { actions: options.actions }),
                },
              },
        ...(options.views === undefined ? {} : { views: options.views }),
      });
      manager.sync(installed(true));
      return () => manager?.dispose();
    },
    setEnabled: (enabled) => manager?.sync(installed(enabled)),
    ready: async () => manager?.warm(),
  };
}
