/**
 * sypi-core/sandbox/config — resolves the profile's `sandbox` field: mode
 * (off/shadow/enforce, the fs write boundary) x approval (never/on-request/
 * untrusted, when to prompt), plus a `trustedFolders` write allowlist. Read
 * defensively; malformed input fails CLOSED to a shadow config, never to no sandbox.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { resolveProfile } from "../profile.ts";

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

/** `off`: inert. `invalid`: malformed, fails CLOSED to a shadow config (caller
 * warns once). `active`: a usable config to observe or enforce with. */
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

/** Fail-closed fallback for a malformed `sandbox` field: observe + report, never block. */
const SHADOW_FALLBACK: SandboxConfig = {
  mode: "shadow",
  approval: "never",
  trustedFolders: [],
};

/** Absent `sandbox` means `off`; malformed fails CLOSED to the shadow fallback. */
export function readSandboxConfig(cwd?: string, projectTrusted = false): SandboxResolution {
  const profile = resolveProfile(cwd, projectTrusted);
  if (profile === undefined) return { kind: "off" };
  const raw = (profile as unknown as { sandbox?: unknown }).sandbox;
  if (raw === undefined) return { kind: "off" };
  if (!Check(SANDBOX_SCHEMA, raw)) return { kind: "invalid", config: SHADOW_FALLBACK };
  return resolveConfig(raw as RawSandbox);
}
