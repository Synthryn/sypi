import { ACP_SETTINGS } from "./acp.ts";
import { ADDRESSES_SETTINGS } from "./addresses.ts";
import { EDITS_SETTINGS } from "./edits.ts";

export const AGENTS_SETTINGS = [...EDITS_SETTINGS, ...ADDRESSES_SETTINGS, ...ACP_SETTINGS] as const;
