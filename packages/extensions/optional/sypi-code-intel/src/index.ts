import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
import { SpawnBackend } from "./backend.ts";
import { registerCodeIntel } from "./tool.ts";

export { SpawnBackend } from "./backend.ts";
export type {
  CodeActionResult,
  CodeIntelBackend,
  DiagnosticsResult,
  RenamePreview,
} from "./backend.ts";
export { resetCodeIntelConfigWarnings, resolveCodeIntelConfig, serverFor } from "./servers.ts";
export type { CodeIntelConfig, LanguageServer } from "./servers.ts";
export { registerCodeIntel } from "./tool.ts";

export default function (api: ExtensionAPI): void {
  registerCodeIntel(api, (root, servers) => new SpawnBackend(root, undefined, undefined, servers));
}
