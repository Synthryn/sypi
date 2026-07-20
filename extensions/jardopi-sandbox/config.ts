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
 * Core's `Profile` type does not (yet) declare `sandbox`, so it is read
 * defensively: the profile is narrowed to `unknown`, the `sandbox` sub-object is
 * validated against a local Typebox schema, and anything malformed is surfaced
 * as `invalid` (not silently treated as off). The field being ABSENT is the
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
 *   - `invalid` — present but malformed — inert, but the caller warns once.
 *   - `active`  — a usable config to observe or enforce with.
 */
export type SandboxResolution =
  | { kind: "off" }
  | { kind: "invalid" }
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
 * Read the active profile's `sandbox` config. An absent field is the opt-in gate
 * (`off`); a present-but-malformed field is `invalid` (surfaced, not silently
 * disarmed — a security control the user thinks is on should not vanish quietly).
 */
export function readSandboxConfig(cwd?: string): SandboxResolution {
  const profile = readProfile(activeProfile(cwd));
  if (profile === undefined) return { kind: "off" };
  const raw = (profile as unknown as { sandbox?: unknown }).sandbox;
  if (raw === undefined) return { kind: "off" };
  if (!Check(SANDBOX_SCHEMA, raw)) return { kind: "invalid" };
  return resolveConfig(raw as RawSandbox);
}
