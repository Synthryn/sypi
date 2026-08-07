/**
 * sypi-permissions/config — approval ergonomics off the active profile.
 *
 * Reads an approval posture and autoApprove path globs from the profile's
 * `approval` key, validated defensively so a broken profile falls back to the
 * safe default (`suggest`, no globs). Never auto-approves alone — the caller
 * still runs the catastrophic floor, learned-deny, and quarantine.
 */
import {
  DEFAULT_PERMISSION_APPROVAL,
  getAgentDir,
  readPermissionApprovalConfig,
  type PermissionApprovalConfig,
} from "@synthryn/sypi-coding-agent";

/**
 * Autonomy dial: higher posture fast-paths more of the safe majority. The
 * floor/quarantine/learned-deny gates are unchanged at every level.
 */
export type PermissionPosture = PermissionApprovalConfig["posture"];

/** Fully-resolved approval tunables (every field defaulted). */
export interface ApprovalConfig {
  /**
   * - `suggest`  (default): fast-path ONLY in-cwd edits/writes matching an
   *   `autoApprove` glob.
   * - `copilot`: also fast-path every in-cwd edit/write (no glob needed).
   * - `autopilot`: additionally fast-path local, non-egress shell commands.
   */
  readonly posture: PermissionPosture;
  /** Path globs (cwd-relative) whose edits/writes skip confirmation under any posture. */
  readonly autoApprove: readonly string[];
}

/** The safe default: conservative posture, no auto-approved paths. */
export const DEFAULT_APPROVAL: ApprovalConfig = DEFAULT_PERMISSION_APPROVAL;

/**
 * Read the active profile's `approval` config, validated and clamped. Any
 * read/parse/shape failure yields the SAFE default — a broken or absent profile
 * never widens auto-approval, it only ever falls back to `suggest` with no globs.
 */
export function readApprovalConfig(cwd: string, projectTrusted = false): ApprovalConfig {
  return readPermissionApprovalConfig({ cwd, agentDir: getAgentDir(), projectTrusted });
}
