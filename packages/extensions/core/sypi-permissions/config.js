/**
 * Approval settings from the active profile.
 *
 * Reads the approval posture and `autoApprove` path globs from `approval`.
 * Invalid profiles use the safe default (`suggest`, no globs). The caller still
 * runs the catastrophic floor, learned-deny, and quarantine checks.
 */
import {
  DEFAULT_PERMISSION_APPROVAL,
  getAgentDir,
  readPermissionApprovalConfig,
} from "@synthryn/sypi-coding-agent";
/** The safe default: conservative posture, no auto-approved paths. */
export const DEFAULT_APPROVAL = DEFAULT_PERMISSION_APPROVAL;
/**
 * Read the active profile's `approval` config, validated and clamped. Any
 * read/parse/shape failure yields the SAFE default — a broken or absent profile
 * never widens auto-approval, it only ever falls back to `suggest` with no globs.
 */
export function readApprovalConfig(cwd, projectTrusted = false) {
  return readPermissionApprovalConfig({ cwd, agentDir: getAgentDir(), projectTrusted });
}
