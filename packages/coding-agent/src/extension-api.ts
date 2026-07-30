/** Runtime version and stable types for independently installed extensions. */
export const EXTENSION_API_VERSION = "0.1";

export type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	ExtensionFactory,
	ExtensionHandler,
} from "./core/extensions/types.ts";
