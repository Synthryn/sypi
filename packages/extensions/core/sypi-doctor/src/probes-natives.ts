/**
 * sypi-doctor/probes-natives — natives domain: OS/platform-level facts —
 * an external native binary on PATH (rtk) and kernel-enforced filesystem
 * sandbox coverage, reported along its real dimensions (platform, tool
 * scope, operation scope, enforce-vs-report-only), never an on/off boolean.
 * A platform with no boundary reports "unavailable", never "on".
 */
import {
  SANDBOX_SCOPE_NOTE,
  type SandboxResolution,
  type SandboxSupport,
} from "@synthryn/sypi-coding-agent/extension-api";
import type { ProbeResult } from "./probes-shared.ts";

// ---------------------------------------------------------------------------
// rtk proxy binary
// ---------------------------------------------------------------------------

export function probeRtk(binary: string, binaryExists: (binary: string) => boolean): ProbeResult {
  const present = binaryExists(binary);
  return {
    id: "rtk",
    title: "rtk proxy binary",
    health: present ? "ok" : "warn",
    summary: present ? `${binary} on PATH` : `${binary} not found — bash runs raw (unproxied)`,
    detail: present
      ? []
      : ["rtk is per-machine (not chezmoi-synced); install it or set profile.rtk.binary"],
  };
}

// ---------------------------------------------------------------------------
// filesystem sandbox — coverage along its real dimensions (platform, tool
// scope, operation scope, enforce-vs-report-only), never an on/off boolean.
// A platform with no boundary reports "unavailable", never "on".
// ---------------------------------------------------------------------------

/** The coverage dimensions, stated with every report where the mechanism exists. */
function sandboxCoverage(support: SandboxSupport): string[] {
  return [
    support.detail,
    "tool scope: the bash tool only — write/edit tools and extension tools are not wrapped",
    "operation scope: file writes only — reads are unrestricted (credential files stay readable) and network is open",
    SANDBOX_SCOPE_NOTE,
  ];
}

export function probeSandbox(support: SandboxSupport, config: SandboxResolution): ProbeResult {
  const title = "filesystem sandbox";
  if (config.kind === "off") {
    if (support.enforcement === "full") {
      return {
        id: "sandbox",
        title,
        health: "ok",
        summary: "off — bash writes run with no kernel boundary (no `sandbox` block, or mode off)",
        detail: [
          ...sandboxCoverage(support),
          "opt in with profile sandbox.mode shadow (report-only) or enforce",
        ],
      };
    }
    return {
      id: "sandbox",
      title,
      health: "ok",
      summary: `${support.enforcement} on this platform — nothing is enforced while mode is off`,
      detail: [support.detail, SANDBOX_SCOPE_NOTE],
    };
  }
  if (config.kind === "invalid") {
    return {
      id: "sandbox",
      title,
      health: "warn",
      summary:
        "profile `sandbox` field malformed — fell back to shadow (report-only, nothing denied)",
      detail: sandboxCoverage(support),
    };
  }
  if (config.config.mode === "shadow") {
    return {
      id: "sandbox",
      title,
      health: "ok",
      summary: "shadow (report-only) — out-of-boundary bash writes are reported, never denied",
      detail: sandboxCoverage(support),
    };
  }
  if (support.enforcement !== "full") {
    return {
      id: "sandbox",
      title,
      health: "warn",
      summary: `enforce blocked — backend enforcement is ${support.enforcement}`,
      detail: [
        support.detail,
        SANDBOX_SCOPE_NOTE,
        "next: use a host with full enforcement, set sandbox.mode to off, or use an explicit one-command bypass",
      ],
    };
  }
  return {
    id: "sandbox",
    title,
    health: "ok",
    summary: "enforce — the kernel denies bash writes outside the workspace boundary",
    detail: sandboxCoverage(support),
  };
}
