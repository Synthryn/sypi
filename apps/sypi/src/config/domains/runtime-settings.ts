import { RUNTIME_LIMIT_SETTINGS } from "./runtime-limits.ts";
import { TRANSPORT_SETTINGS } from "./transport.ts";

/** What the runtime is tuned by: its provider and extension transport, and its command, job and tool limits. */
export const RUNTIME_SETTINGS = [...TRANSPORT_SETTINGS, ...RUNTIME_LIMIT_SETTINGS] as const;
