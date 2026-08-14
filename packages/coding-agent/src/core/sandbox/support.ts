/** Host backend support, determined once through an injectable functional probe. */
import { spawnSync } from "node:child_process";

/** Completeness of the backend's promised file-write boundary. */
export type SandboxEnforcement = "full" | "partial" | "unavailable";

/** Host support with the legacy boolean narrowed to full enforcement only. */
export type SandboxSupport =
  | { readonly enforcement: "full"; readonly enforced: true; readonly detail: string }
  | {
      readonly enforcement: "partial" | "unavailable";
      readonly enforced: false;
      readonly detail: string;
    };

/** Result of functionally exercising one implemented backend. */
export interface SandboxProbeResult {
  readonly enforcement: SandboxEnforcement;
  readonly detail?: string;
}

/** Injectable backend probes; only candidates implemented by SyPi are represented. */
export interface SandboxPlatformProbes {
  readonly seatbelt: () => SandboxProbeResult;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function defaultSeatbeltProbe(): SandboxProbeResult {
  try {
    const result = spawnSync(
      "sandbox-exec",
      ["-p", "(version 1)\n(allow default)\n(deny file-write*)", "/usr/bin/true"],
      { encoding: "utf8", timeout: 2_000 },
    );
    if (result.status === 0) return { enforcement: "full" };
    const stderr = result.stderr.trim().split(/\r?\n/u)[0];
    const detail =
      result.error?.message ??
      (stderr === undefined || stderr === ""
        ? `sandbox-exec exited with status ${String(result.status)}`
        : stderr);
    return { enforcement: "unavailable", detail };
  } catch (error) {
    return { enforcement: "unavailable", detail: errorMessage(error) };
  }
}

const DEFAULT_PROBES: SandboxPlatformProbes = { seatbelt: defaultSeatbeltProbe };

function seatbeltSupport(result: SandboxProbeResult): SandboxSupport {
  const mechanism =
    "macOS seatbelt (`sandbox-exec`) for bash commands sypi launches; " +
    "Apple has deprecated `sandbox-exec` since 10.10";
  if (result.enforcement === "full") {
    return { enforcement: "full", enforced: true, detail: `${mechanism}; probe passed` };
  }
  const probeDetail =
    result.detail === undefined ? "probe did not establish full confinement" : result.detail;
  return {
    enforcement: result.enforcement,
    enforced: false,
    detail: `${mechanism}; ${result.enforcement}: ${probeDetail}`,
  };
}

/** Report full, partial, or unavailable enforcement without treating a no-op as coverage. */
export function sandboxSupport(
  platform: NodeJS.Platform,
  probes: SandboxPlatformProbes = DEFAULT_PROBES,
): SandboxSupport {
  if (platform === "darwin") {
    try {
      return seatbeltSupport(probes.seatbelt());
    } catch (error) {
      return seatbeltSupport({ enforcement: "unavailable", detail: errorMessage(error) });
    }
  }
  if (platform === "linux") {
    return {
      enforcement: "unavailable",
      enforced: false,
      detail: "no filesystem sandbox on Linux - bubblewrap and Landlock are not wired up",
    };
  }
  if (platform === "win32") {
    return {
      enforcement: "unavailable",
      enforced: false,
      detail: "no filesystem sandbox on Windows - restricted-token ACL confinement is not wired up",
    };
  }
  return {
    enforcement: "unavailable",
    enforced: false,
    detail: `no filesystem sandbox on ${platform}`,
  };
}
