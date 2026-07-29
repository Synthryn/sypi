/**
 * sypi-core/sandbox — the filesystem-sandbox subsystem: profile resolution, the
 * shadow-mode write scan, the macOS seatbelt wrapper, and the per-command
 * policy. Everything here is decidable without a UI; rendering the decision and
 * asking the human belongs to whatever registers the hook.
 */
export * from "./analyze.ts";
export * from "./config.ts";
export * from "./policy.ts";
export * from "./seatbelt.ts";
