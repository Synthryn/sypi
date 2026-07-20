/**
 * jardopi-permissions/config — approval ergonomics off the active profile (T-243).
 *
 * ~93% of permission prompts get approved, so per-prompt confirmation is mostly
 * theater. This reads two tunables that collapse that friction WITHOUT lowering
 * the catastrophic-op floor: an approval *posture* (the autonomy dial) and a set
 * of *autoApprove* path globs. They live under an `approval` key in the profile
 * JSON. Core's `Profile` type does not declare that key, so — exactly like
 * jardopi-verify's config — we read it defensively: the profile object is
 * narrowed to `unknown`, its `approval` sub-object validated against a local
 * Typebox schema, and anything missing or malformed falls back to the SAFE
 * default (`suggest`, no globs). A broken profile can only ever be conservative.
 *
 * Security: nothing here can auto-approve on its own. It only answers "does the
 * posture / a declared glob permit fast-pathing this ordinarily-approved ask?" —
 * the caller (index.ts) still runs the catastrophic floor, the learned-deny
 * floor, and the T-229 quarantine before honoring a `true`.
 */
import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { activeProfile, globToRegExp, readProfile } from "../../core/index.ts";

/**
 * The autonomy dial (AC1). More autonomous ⇒ more of the safe majority is
 * fast-pathed; the floor/quarantine/learned-deny gates are unchanged at every
 * level. `suggest` is the conservative default — it only ever fast-paths the
 * paths a user explicitly declared via `autoApprove` globs.
 */
export type PermissionPosture = "suggest" | "copilot" | "autopilot";

/** Fully-resolved approval tunables (every field defaulted). */
export interface ApprovalConfig {
  /**
   * - `suggest`  (default): fast-path ONLY in-cwd edits/writes matching an
   *   `autoApprove` glob. Everything else prompts, exactly like before.
   * - `copilot`: also fast-path every in-cwd edit/write (no glob needed).
   * - `autopilot`: additionally fast-path local, non-egress shell commands.
   */
  posture: PermissionPosture;
  /** Path globs (cwd-relative) whose edits/writes skip confirmation under any posture. */
  autoApprove: string[];
}

/** The safe default: conservative posture, no auto-approved paths. */
export const DEFAULT_APPROVAL: ApprovalConfig = { posture: "suggest", autoApprove: [] };

const POSTURE_SCHEMA = Type.Union([
  Type.Literal("suggest"),
  Type.Literal("copilot"),
  Type.Literal("autopilot"),
]);

const APPROVAL_SCHEMA = Type.Object({
  posture: Type.Optional(POSTURE_SCHEMA),
  autoApprove: Type.Optional(Type.Array(Type.String())),
});

/**
 * Read the active profile's `approval` config, validated. Any read/parse/shape
 * failure yields the SAFE default — a broken or absent profile never widens
 * auto-approval, it only ever falls back to `suggest` with no globs.
 */
export function readApprovalConfig(cwd: string): ApprovalConfig {
  const profile = readProfile(activeProfile(cwd));
  if (profile === undefined) return DEFAULT_APPROVAL;
  // Profile has no index signature; `approval` is an extension-owned extra key.
  const raw = (profile as unknown as { approval?: unknown }).approval;
  if (raw === undefined) return DEFAULT_APPROVAL;
  if (!Check(APPROVAL_SCHEMA, raw)) return DEFAULT_APPROVAL;
  return {
    posture: raw.posture ?? DEFAULT_APPROVAL.posture,
    autoApprove: raw.autoApprove ?? DEFAULT_APPROVAL.autoApprove,
  };
}

/**
 * Realpath the target by resolving symlinks in its nearest EXISTING ancestor,
 * then re-attaching the not-yet-existing tail. A fresh write target usually does
 * not exist, so we walk up to the closest real path (cwd always exists, so this
 * terminates), `realpathSync` that, and re-append the remaining segments. This
 * is what defeats an in-cwd symlink escape (`cwd/link -> /etc`, target
 * `cwd/link/x` ⇒ `/etc/x`). Throws only if `realpathSync` fails — the caller
 * treats that as NOT contained (fail safe).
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
 * Is `path` a real location strictly inside `cwd`? Resolves relative paths
 * against `cwd` AND resolves symlinks (via {@link realFromNearestAncestor}) on
 * both sides before comparing — a lexical check alone lets an in-cwd symlink
 * (`cwd/link -> /etc`) smuggle a write out of the tree. The cwd itself and
 * anything at/above it (a `..` escape, a different drive) are OUT. Degrades SAFE:
 * any fs/realpath failure returns `false` (→ prompt), never a false "contained".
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
 * Does `path` sit inside `cwd` AND match one of the `autoApprove` globs? Globs
 * are matched against the cwd-relative, forward-slash form (`src/**` matches
 * `src/a/b.ts`) and, as a fallback, the raw path as given. Empty glob list or an
 * out-of-cwd path ⇒ never a match.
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
