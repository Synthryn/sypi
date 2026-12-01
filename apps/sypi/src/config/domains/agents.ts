import { ADDRESSES_SETTINGS } from "./addresses.ts";
import { EDITS_SETTINGS } from "./edits.ts";

/** What the Agents tab holds beyond subagents: how the model edits, and what it may do through addresses. */
export const AGENTS_SETTINGS = [...EDITS_SETTINGS, ...ADDRESSES_SETTINGS] as const;
