/**
 * sypi-core/sandbox/config — resolves the profile's `sandbox` field: mode
 * (off/shadow/enforce, the fs write boundary) x approval (never/on-request/
 * untrusted, when to prompt), plus a `trustedFolders` write allowlist. Read
 * defensively; malformed input fails closed to an enforcing config, never to
 * observation or no sandbox.
 *
 * Profile reads use the product `resolveEffectiveProfile` (global + trusted
 * project layer) rather than `readProfileBlock`: the block reader collapses a
 * non-object `sandbox` to `undefined` (reported as `off`), while the fail-closed
 * contract demands any malformed field read as `invalid` with the shadow
 * fallback. Reading the effective body directly keeps `Object.hasOwn` +
 * Typebox `Check` semantics byte-identical to the root facade this replaced.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { getAgentDir } from "../../config.ts";
import { resolveEffectiveProfile, type EffectiveProfileOptions } from "../profile.ts";

/** The filesystem-boundary axis. `shadow` observes, `enforce` denies (kernel). */
export type SandboxMode = "off" | "shadow" | "enforce";

/** The human-escalation axis. `never` never prompts (overnight-safe default). */
export type ApprovalPolicy = "never" | "on-request" | "untrusted";

export interface SandboxConfig {
  mode: SandboxMode;
  approval: ApprovalPolicy;
  /** Write roots beyond cwd + the OS temp dirs (absolute paths). */
  trustedFolders: string[];
}

/** `off`: inert. `invalid`: malformed, carries enforcing defaults for callers
 * that do not block it outright. `active`: a usable config to observe or enforce with. */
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

/** Unset `mode` defaults to `shadow` (never silently start blocking); unset
 * `approval` defaults to `never` (an unattended run is never gated). */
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

/** Fail-closed fallback for a malformed `sandbox` field. */
const ENFORCE_FALLBACK: SandboxConfig = {
  mode: "enforce",
  approval: "never",
  trustedFolders: [],
};

/** Absent `sandbox` means `off`; malformed fails closed to enforcing defaults. */
export function readSandboxConfig(cwd?: string, projectTrusted = false): SandboxResolution {
  const options: EffectiveProfileOptions = {
    cwd: cwd ?? "",
    agentDir: getAgentDir(),
    projectTrusted,
  };
  const body = resolveEffectiveProfile(options).body;
  const raw = body["sandbox"];
  if (raw === undefined) return { kind: "off" };
  if (!Check(SANDBOX_SCHEMA, raw)) return { kind: "invalid", config: ENFORCE_FALLBACK };
  return resolveConfig(raw as RawSandbox);
}
