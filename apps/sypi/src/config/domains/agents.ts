import { ACP_SETTINGS } from "./acp.ts";
import { ADDRESSES_SETTINGS } from "./addresses.ts";
import { EDITS_SETTINGS } from "./edits.ts";

/** What the Agents tab holds beyond subagents: how the model edits, what it may do through addresses and the editor server. */
export const AGENTS_SETTINGS = [...EDITS_SETTINGS, ...ADDRESSES_SETTINGS, ...ACP_SETTINGS] as const;
