import { SpawnBackend } from "./backend.js";
import { registerCodeIntel } from "./tool.js";
export { SpawnBackend } from "./backend.js";
export { resetCodeIntelConfigWarnings, resolveCodeIntelConfig, serverFor } from "./servers.js";
export { registerCodeIntel } from "./tool.js";
export default function (api) {
  registerCodeIntel(api, (root, servers) => new SpawnBackend(root, undefined, undefined, servers));
}
