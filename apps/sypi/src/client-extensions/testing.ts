import type { PluginManifestClientSurfaces } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { Feature } from "../features/feature.ts";
import type { InstalledExtension } from "../runtime/extensions.ts";
import type { RuntimeControl } from "../runtime/control.ts";
import type { ClientModule } from "./api.ts";
import { createClientExtensions, type ClientExtensions } from "./manager.ts";

/** A feature that runs `module` as the client half of an enabled package that declares `surfaces`; `setEnabled` turns the package on or off live. */
export function moduleFeature(
  module: ClientModule,
  options: {
    readonly surfaces: PluginManifestClientSurfaces;
    readonly control?: Partial<RuntimeControl>;
    readonly id?: string;
    readonly home?: string;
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
        loaders: { [options.surfaces.module]: () => Promise.resolve(module) },
      });
      manager.sync(installed(true));
      return () => manager?.dispose();
    },
    setEnabled: (enabled) => manager?.sync(installed(enabled)),
    ready: async () => manager?.idle(),
  };
}
