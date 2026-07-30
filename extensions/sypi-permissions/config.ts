/**
 * sypi-permissions/config — approval ergonomics off the active profile.
 *
 * Reads an approval posture, autoApprove path globs, and the project auto-trust
 * opt-in from the profile's `approval` key, validated defensively so a broken
 * profile falls back to the safe default (`suggest`, no globs, no auto-trust).
 * Never auto-approves alone — the caller still runs the catastrophic floor,
 * learned-deny, and quarantine.
 */
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { resolveProfile } from "../../core/profile.ts";
import { clampPosture } from "../../core/authority.ts";
import { globToRegExp } from "../../core/perm-client.ts";

/**
 * Autonomy dial: higher posture fast-paths more of the safe majority. The
 * floor/quarantine/learned-deny gates are unchanged at every level.
 */
export type PermissionPosture = "suggest" | "copilot" | "autopilot";

/** Fully-resolved approval tunables (every field defaulted). */
export interface ApprovalConfig {
  /**
   * - `suggest`  (default): fast-path ONLY in-cwd edits/writes matching an
   *   `autoApprove` glob.
   * - `copilot`: also fast-path every in-cwd edit/write (no glob needed).
   * - `autopilot`: additionally fast-path local, non-egress shell commands.
   */
  posture: PermissionPosture;
  /** Path globs (cwd-relative) whose edits/writes skip confirmation under any posture. */
  autoApprove: string[];
  /**
   * Answer the host's `project_trust` event "yes" without asking. Trust makes
   * the host load and execute `.pi/extensions/*.ts` from the project at the
   * user's uid, so a directory entered is code run: opt-in only, never a
   * default, and no posture implies it.
   */
  autoTrustProjects: boolean;
}

/** The safe default: conservative posture, no auto-approved paths, no auto-trust. */
export const DEFAULT_APPROVAL: ApprovalConfig = {
  posture: "suggest",
  autoApprove: [],
  autoTrustProjects: false,
};

const POSTURE_SCHEMA = Type.Union([
  Type.Literal("suggest"),
  Type.Literal("copilot"),
  Type.Literal("autopilot"),
]);

const APPROVAL_SCHEMA = Type.Object({
  posture: Type.Optional(POSTURE_SCHEMA),
  autoApprove: Type.Optional(Type.Array(Type.String())),
  autoTrustProjects: Type.Optional(Type.Boolean()),
});

/**
 * The profile is per-machine, so a subagent reading it would otherwise resolve
 * whatever posture the machine is set to regardless of what its owning session
 * holds. Clamping to the granted ceiling keeps a child at or below its parent.
 */
function clamped(posture: PermissionPosture): PermissionPosture {
  return clampPosture(posture) as PermissionPosture;
}

/**
 * Read the active profile's `approval` config, validated and clamped. Any
 * read/parse/shape failure yields the SAFE default — a broken or absent profile
 * never widens auto-approval, it only ever falls back to `suggest` with no globs.
 */
export function readApprovalConfig(cwd: string, projectTrusted = false): ApprovalConfig {
  const profile = resolveProfile(cwd, projectTrusted);
  if (profile === undefined) return DEFAULT_APPROVAL;
  // Profile has no index signature; `approval` is an extension-owned extra key.
  const raw = (profile as unknown as { approval?: unknown }).approval;
  if (raw === undefined) return DEFAULT_APPROVAL;
  if (!Check(APPROVAL_SCHEMA, raw)) return DEFAULT_APPROVAL;
  return {
    posture: clamped(raw.posture ?? DEFAULT_APPROVAL.posture),
    autoApprove: raw.autoApprove ?? DEFAULT_APPROVAL.autoApprove,
    autoTrustProjects: raw.autoTrustProjects ?? DEFAULT_APPROVAL.autoTrustProjects,
  };
}

/**
 * A fresh write target usually does not exist, so this walks up to the
 * closest real ancestor and re-appends the remaining segments, defeating an
 * in-cwd symlink escape (`cwd/link -> /etc`, target `cwd/link/x` ⇒ `/etc/x`).
 */
function realFromNearestAncestor(abs: string): string {
  let ancestor = abs;
  const tail: string[] = [];
  while (!existsSync(ancestor)) {
    const parent = dirname(ancestor);
    if (parent === ancestor) break; // reached the filesystem root
    tail.unshift(basename(ancestor));
    ancestor = parent;
  }
  const realAncestor = realpathSync(ancestor);
  return tail.length > 0 ? join(realAncestor, ...tail) : realAncestor;
}

/**
 * A lexical check alone lets an in-cwd symlink smuggle a write out of the
 * tree, so both sides are resolved via {@link realFromNearestAncestor}
 * first. Degrades SAFE: any fs/realpath failure returns `false` (→ prompt).
 */
export function pathWithinCwd(path: string, cwd: string): boolean {
  try {
    const realBase = realpathSync(resolve(cwd));
    const abs = isAbsolute(path) ? resolve(path) : resolve(realBase, path);
    const real = realFromNearestAncestor(abs);
    const rel = relative(realBase, real);
    return rel !== "" && !rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel);
  } catch {
    return false; // an unreadable/broken path is never treated as contained
  }
}

/**
 * Globs are matched against the cwd-relative, forward-slash form and, as a
 * fallback, the raw path as given.
 */
export function pathMatchesAutoApprove(
  globs: readonly string[],
  path: string,
  cwd: string,
): boolean {
  if (globs.length === 0) return false;
  if (!pathWithinCwd(path, cwd)) return false;
  const base = resolve(cwd);
  const abs = isAbsolute(path) ? resolve(path) : resolve(base, path);
  const rel = relative(base, abs).split(sep).join("/");
  return globs.some((glob) => globToRegExp(glob).test(rel) || globToRegExp(glob).test(path));
}
