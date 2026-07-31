/** Runtime version and stable types for independently installed extensions. */
export const EXTENSION_API_VERSION = "0.1";

export { projectStateDir, projectStateKey } from "./core/state-paths.ts";
export { parseSypiPackageManifest } from "./core/package-manifest.ts";

export type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	ExtensionFactory,
	ExtensionHandler,
} from "./core/extensions/types.ts";
export type {
	SypiExtensionManifest,
	SypiManifestIssue,
	SypiManifestResult,
	SypiPackageManifest,
	SypiProductManifest,
	SypiResourceManifest,
} from "./core/package-manifest.ts";
