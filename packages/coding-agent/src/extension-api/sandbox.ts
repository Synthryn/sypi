/**
 * Sandbox surface: the filesystem-sandbox subsystem — profile resolution, the
 * shadow-mode write scan, the macOS seatbelt wrapper, and the per-command
 * policy. Everything here is decidable without a UI; the hook layer renders the
 * decision and feeds back the human's answer.
 */

// ── config resolution ──

/** The filesystem-boundary axis: "off" | "shadow" | "enforce". */
export type { SandboxMode } from "../core/sandbox/config.ts";
/** The human-escalation axis: "never" | "on-request" | "untrusted". */
export type { ApprovalPolicy } from "../core/sandbox/config.ts";
/** Resolved sandbox config: mode, approval, and trusted write roots. */
export type { SandboxConfig } from "../core/sandbox/config.ts";
/** Read outcome: off, malformed (fails closed to shadow), or active. */
export type { SandboxResolution } from "../core/sandbox/config.ts";
/** Resolve a raw sandbox block; unset mode defaults to shadow. */
export { resolveConfig } from "../core/sandbox/config.ts";
/** Read the effective profile's sandbox config; absent means off. */
export { readSandboxConfig } from "../core/sandbox/config.ts";

// ── decision policy ──

/** Whether a kernel-enforced filesystem boundary exists on a platform. */
export type { SandboxSupport } from "../core/sandbox/policy.ts";
/** Per-platform coverage claim; the single place it is stated. */
export { sandboxSupport } from "../core/sandbox/policy.ts";
/** The limit that holds even where enforcement works, stated once. */
export { SANDBOX_SCOPE_NOTE } from "../core/sandbox/policy.ts";
/** The YOLO per-invocation bypass prefix and its stripper. */
export { isYolo, stripYolo } from "../core/sandbox/policy.ts";
/** Append one command to the sandbox-bypass audit log. */
export { logSandboxBypass } from "../core/sandbox/policy.ts";
/** What to do with one bash command: pass, bypass, observe, escalate, wrap. */
export type { SandboxDecision, SandboxDecisionInput } from "../core/sandbox/policy.ts";
/** Decide one bash command without any UI. */
export { decideCommand } from "../core/sandbox/policy.ts";
/** The first few flagged targets, for a one-line human summary. */
export { targetList } from "../core/sandbox/policy.ts";

// ── seatbelt wrapper ──

/** Whether a command is already wrapped by this product's seatbelt signature. */
export { isSandboxWrapped } from "../core/sandbox/seatbelt.ts";
/** Single-quote a value for embedding in a wrapped command. */
export { shellSingleQuote } from "../core/sandbox/seatbelt.ts";
/** Canonical absolute form for seatbelt subpath matching. */
export { canonicalRoot } from "../core/sandbox/seatbelt.ts";
/** Build a seatbelt profile that allows only the given write roots. */
export { buildSeatbeltProfile } from "../core/sandbox/seatbelt.ts";
/** Write roots for cwd: itself, OS temp dirs, and trusted folders. */
export { defaultWriteRoots } from "../core/sandbox/seatbelt.ts";
/** Wrap a command with a profile for the given write roots. */
export { wrapCommandWithRoots } from "../core/sandbox/seatbelt.ts";
/** Wrap a command so the kernel denies writes outside cwd, temp, and trusted folders. */
export { wrapWithSandbox } from "../core/sandbox/seatbelt.ts";
