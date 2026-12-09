import { COMMAND_SAFETY_SETTINGS } from "./command-safety.ts";
import { DENIED_PATH_SETTINGS } from "./denied-paths.ts";
import { TOOL_APPROVAL_SETTINGS } from "./tool-approval.ts";
import { NETWORK_PROXY_SETTINGS } from "./network-proxy.ts";
import { RUNTIME_LIMIT_SETTINGS } from "./runtime-limits.ts";
import { TRANSPORT_SETTINGS } from "./transport.ts";
import { TURN_GUARD_SETTINGS } from "./turn-guards.ts";

/** What the runtime is tuned by: its provider and extension transport, and its command, job and tool limits. */
export const RUNTIME_SETTINGS = [
  ...TRANSPORT_SETTINGS,
  ...RUNTIME_LIMIT_SETTINGS,
  ...COMMAND_SAFETY_SETTINGS,
  ...DENIED_PATH_SETTINGS,
  ...TOOL_APPROVAL_SETTINGS,
  ...NETWORK_PROXY_SETTINGS,
  ...TURN_GUARD_SETTINGS,
] as const;
