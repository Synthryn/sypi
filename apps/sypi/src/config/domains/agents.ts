import { ADDRESSES_SETTINGS } from "./addresses.ts";
import { EDITS_SETTINGS } from "./edits.ts";
import { RUNTIME_LIMIT_SETTINGS } from "./runtime-limits.ts";

/** What the Agents tab holds beyond subagents (how the model edits, what it may do through addresses), and the runtime's command and tool limits. */
export const AGENTS_SETTINGS = [
  ...EDITS_SETTINGS,
  ...ADDRESSES_SETTINGS,
  ...RUNTIME_LIMIT_SETTINGS,
] as const;
