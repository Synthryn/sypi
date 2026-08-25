/**
 * Public extension API for `@synthryn/sypi-coding-agent/extension-api`.
 *
 * A thin barrel over the `extension-api/` module directory: version contract,
 * registration surface, hook payloads and guards, UI helpers, provider auth,
 * config and gate edits, state, security, sandbox, cheap query, subagents, and
 * the remaining checkpoint/review/report/doctor/usage surface.
 */

export * from "./extension-api/version.ts";
export * from "./extension-api/registration.ts";
export * from "./extension-api/hooks.ts";
export * from "./extension-api/ui.ts";
export * from "./extension-api/auth.ts";
export * from "./extension-api/config.ts";
export * from "./extension-api/state.ts";
export * from "./extension-api/security.ts";
export * from "./extension-api/sandbox.ts";
export * from "./extension-api/cheap-query.ts";
export * from "./extension-api/subagents.ts";
export * from "./extension-api/skills.ts";
export * from "./extension-api/settings.ts";
export * from "./extension-api/misc.ts";
export * from "./extension-api/ask-user.ts";
export * from "./extension-api/rtk.ts";
export * from "./extension-api/catalog.ts";
export { VERSION } from "./config.ts";

// Declared here (not in the module dir) because check-spec mirrors the manifest
// against this file's literal; version.ts holds the range-grammar checkers.
export const EXTENSION_API_VERSION = "0.5" as const;
