/**
 * rtk surface: the forced token-killer proxy helpers (bypass detection and
 * command rewriting) plus the local shell backend extensions can delegate
 * `user_bash` execution to.
 */

/** Default bypass prefix. A profile may replace it at the extension boundary. */
export { BYPASS_PREFIX } from "../core/rtk.ts";
/** Is a command explicitly exempt from rtk rewriting? */
export { isBypass } from "../core/rtk.ts";
/** Remove a bypass prefix, leaving the raw command. */
export { stripBypass } from "../core/rtk.ts";
/** Prefix a simple command with rtk, leaving bypasses and shell control alone. */
export { wrapBash } from "../core/rtk.ts";
/** Append one bypassed command to the shared rtk-bypass log. */
export { logBypass } from "../core/rtk.ts";
/** Pluggable operations for the bash tool. Override to delegate elsewhere. */
export type { BashOperations } from "../core/tools/bash.ts";
/** Create bash operations using the built-in local shell execution backend. */
export { createLocalBashOperations } from "../core/tools/bash.ts";
