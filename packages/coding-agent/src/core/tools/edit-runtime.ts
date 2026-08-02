import type { ExtensionAPI } from "../extensions/types.ts";
import { createEditToolDefinition, type EditToolOptions } from "./edit.ts";

/** Register the one strict replace-or-patch edit definition for package hosts. */
export function registerStrictEditRuntime(
	api: Pick<ExtensionAPI, "registerTool">,
	cwd: string,
	options?: EditToolOptions,
): void {
	api.registerTool(createEditToolDefinition(cwd, options));
}
