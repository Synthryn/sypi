/**
 * sypi-permissions/config — approval ergonomics off the active profile.
 *
 * Reads an approval posture, autoApprove path globs, and the project auto-trust
 * opt-in from the profile's `approval` key, validated defensively so a broken
 * profile falls back to the safe default (`suggest`, no globs, no auto-trust).
 * Never auto-approves alone — the caller still runs the catastrophic floor,
 * learned-deny, and quarantine.
 */
import {
  DEFAULT_PERMISSION_APPROVAL,
  getAgentDir,
  permissionPathMatchesAutoApprove,
  permissionPathWithinCwd,
  readPermissionApprovalConfig,
} from "@synthryn/sypi-coding-agent";
/** The safe default: conservative posture, no auto-approved paths, no auto-trust. */
export const DEFAULT_APPROVAL = DEFAULT_PERMISSION_APPROVAL;
/**
 * Read the active profile's `approval` config, validated and clamped. Any
 * read/parse/shape failure yields the SAFE default — a broken or absent profile
 * never widens auto-approval, it only ever falls back to `suggest` with no globs.
 */
export function readApprovalConfig(cwd, projectTrusted = false) {
  return readPermissionApprovalConfig({ cwd, agentDir: getAgentDir(), projectTrusted });
}
/**
 * A fresh write target usually does not exist, so this walks up to the
 * closest real ancestor and re-appends the remaining segments, defeating an
 * in-cwd symlink escape (`cwd/link -> /etc`, target `cwd/link/x` ⇒ `/etc/x`).
 */
/**
 * A lexical check alone lets an in-cwd symlink smuggle a write out of the
 * tree, so package core resolves both sides through their nearest real
 * ancestor first. Degrades SAFE: any fs/realpath failure returns `false`.
 */
export function pathWithinCwd(path, cwd) {
  return permissionPathWithinCwd(path, cwd);
}
/**
 * Globs are matched against the cwd-relative, forward-slash form and, as a
 * fallback, the raw path as given.
 */
export function pathMatchesAutoApprove(globs, path, cwd) {
  return permissionPathMatchesAutoApprove(globs, path, cwd);
}
