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
