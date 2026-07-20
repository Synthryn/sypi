/**
 * jardopi-sandbox/config — the two-axis sandbox control read off the profile.
 *
 * One profile field, `sandbox`, composes two orthogonal axes (the Codex shape):
 *   - sandbox-mode (`mode`): the filesystem boundary — `off` | `shadow` | `enforce`.
 *   - approval-policy (`approval`): when a flagged command escalates to the human
 *     — `never` | `on-request` | `untrusted`.
 * Plus a `trustedFolders` write allowlist (roots where writes are permitted
 * beyond the working directory).
 *
 * Core now declares `sandbox` in its Profile schema, but this still reads it
 * defensively — a malformed field is the whole point of the fail-closed posture.
 * The profile is narrowed to `unknown`, the `sandbox` sub-object is validated
 * against a local Typebox schema, and anything malformed resolves to `invalid`,
 * which fails CLOSED to a safe `shadow` config (observe + report, never block)
 * rather than silently disabling the sandbox — a user who opted into sandboxing
 * must not get NO sandbox because of a typo. The field being ABSENT is the
 * opt-in gate — with no `sandbox` key the extension is completely inert. This
 * mirrors jardopi-verify/config's defensive profile read.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { activeProfile, readProfile } from "../../core/index.ts";

/** The filesystem-boundary axis. `shadow` observes, `enforce` denies (kernel). */
export type SandboxMode = "off" | "shadow" | "enforce";

/** The human-escalation axis. `never` never prompts (overnight-safe default). */
export type ApprovalPolicy = "never" | "on-request" | "untrusted";

/** Fully-resolved sandbox tunables (every field defaulted). */
export interface SandboxConfig {
  mode: SandboxMode;
  approval: ApprovalPolicy;
  /** Write roots beyond cwd + the OS temp dirs (absolute paths). */
  trustedFolders: string[];
}

/**
 * Resolution of the profile's `sandbox` field:
 *   - `off`     — absent, `mode:"off"` — the extension does nothing.
 *   - `invalid` — present but malformed — fails CLOSED to a `shadow` config
 *                 (observe + report, never block); the caller warns once so the
 *                 user knows their config is broken.
 *   - `active`  — a usable config to observe or enforce with.
 */
export type SandboxResolution =
  | { kind: "off" }
  | { kind: "invalid"; config: SandboxConfig }
  | { kind: "active"; config: SandboxConfig };

const MODE_SCHEMA = Type.Union([
  Type.Literal("off"),
  Type.Literal("shadow"),
  Type.Literal("enforce"),
]);

const APPROVAL_SCHEMA = Type.Union([
  Type.Literal("never"),
  Type.Literal("on-request"),
  Type.Literal("untrusted"),
]);

const SANDBOX_SCHEMA = Type.Object({
  mode: Type.Optional(MODE_SCHEMA),
  approval: Type.Optional(APPROVAL_SCHEMA),
  trustedFolders: Type.Optional(Type.Array(Type.String())),
});

/** The subset of profile fields this extension reads (core's Profile omits `sandbox`). */
type RawSandbox = {
  mode?: SandboxMode;
  approval?: ApprovalPolicy;
  trustedFolders?: string[];
};

/**
 * When a profile opts in (`sandbox` present) but leaves `mode` unset, default to
 * `shadow`: turning the sandbox ON must never silently start blocking — observe
 * first, enforce only on an explicit `mode:"enforce"`. `approval` defaults to
 * `never` so a long unattended run is never gated by a prompt.
 */
export function resolveConfig(raw: RawSandbox): SandboxResolution {
  const mode = raw.mode ?? "shadow";
  if (mode === "off") return { kind: "off" };
  return {
    kind: "active",
    config: {
      mode,
      approval: raw.approval ?? "never",
      trustedFolders: raw.trustedFolders ?? [],
    },
  };
}

/**
 * The fail-closed fallback for a malformed `sandbox` field: `shadow` mode with no
 * trusted folders and no approval prompt — observe + report, never block. Values
 * from a malformed field cannot be trusted, so none are read; a broken config
 * degrades to the safe, non-blocking middle rather than to NO sandbox at all.
 */
const SHADOW_FALLBACK: SandboxConfig = {
  mode: "shadow",
  approval: "never",
  trustedFolders: [],
};

/**
 * Read the active profile's `sandbox` config. An absent field is the opt-in gate
 * (`off`); a present-but-malformed field is `invalid` — surfaced (not silently
 * disarmed) and failed CLOSED to a `shadow` fallback, so a security control the
 * user thinks is on degrades to observe-only rather than vanishing quietly.
 */
export function readSandboxConfig(cwd?: string): SandboxResolution {
  const profile = readProfile(activeProfile(cwd));
  if (profile === undefined) return { kind: "off" };
  const raw = (profile as unknown as { sandbox?: unknown }).sandbox;
  if (raw === undefined) return { kind: "off" };
  if (!Check(SANDBOX_SCHEMA, raw)) return { kind: "invalid", config: SHADOW_FALLBACK };
  return resolveConfig(raw as RawSandbox);
}
