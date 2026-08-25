/**
 * Writable-root resolution shared by shadow analysis and kernel enforcement.
 * Roots are canonicalized once, deduplicated by platform identity, and rejected
 * when the workspace and a temporary root overlap.
 */
import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { posix, win32 } from "node:path";

/** Refusal code for a root that cannot name an absolute directory boundary. */
export const SANDBOX_ROOT_INVALID = "SANDBOX_ROOT_INVALID";
/** Refusal code for workspace/temp aliases or containment. */
export const SANDBOX_ROOT_OVERLAP = "SANDBOX_ROOT_OVERLAP";

/** Structured root-resolution refusal codes. */
export type SandboxRootErrorCode = typeof SANDBOX_ROOT_INVALID | typeof SANDBOX_ROOT_OVERLAP;

/** Injectable path facts for deterministic cross-platform decisions. */
export interface WritableRootOptions {
  readonly platform?: NodeJS.Platform;
  readonly tempRoots?: readonly string[];
  readonly realpath?: (path: string) => string;
}

/** Canonical roots or the exact reason no safe allowlist can be built. */
export type WritableRootResolution =
  | { readonly kind: "ready"; readonly roots: readonly string[] }
  | {
      readonly kind: "invalid";
      readonly code: SandboxRootErrorCode;
      readonly detail: string;
    };

function pathApi(platform: NodeJS.Platform): typeof posix {
  return platform === "win32" ? win32 : posix;
}

function pathKey(path: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? path.toLowerCase() : path;
}

function canonicalize(
  path: string,
  platform: NodeJS.Platform,
  realpath: ((path: string) => string) | undefined,
): string {
  const api = pathApi(platform);
  const absolute = api.resolve(path);
  const probe = realpath ?? (platform === process.platform ? realpathSync.native : undefined);
  if (probe === undefined) return absolute;
  try {
    return api.resolve(probe(absolute));
  } catch {
    return absolute;
  }
}

/** Canonical absolute form used by both path analysis and the sandbox profile. */
export function canonicalRoot(path: string, options: WritableRootOptions = {}): string {
  const platform = options.platform ?? process.platform;
  return canonicalize(path, platform, options.realpath);
}

function containsDirectory(root: string, candidate: string, platform: NodeJS.Platform): boolean {
  const api = pathApi(platform);
  const relation = api.relative(pathKey(root, platform), pathKey(candidate, platform));
  return (
    relation === "" ||
    (!api.isAbsolute(relation) && relation !== ".." && !relation.startsWith(`..${api.sep}`))
  );
}

function uniqueRoots(roots: readonly string[], platform: NodeJS.Platform): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const root of roots) {
    const key = pathKey(root, platform);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(root);
  }
  return unique;
}

function configuredTempRoots(platform: NodeJS.Platform): readonly string[] {
  return platform === "win32" ? [tmpdir()] : [tmpdir(), "/tmp"];
}

function invalidRoot(label: string, path: string): WritableRootResolution {
  return {
    kind: "invalid",
    code: SANDBOX_ROOT_INVALID,
    detail: `${label} must be a non-empty absolute path: ${JSON.stringify(path)}`,
  };
}

/** Resolve the exact write roots one command's analysis and wrapper must share. */
export function resolveWriteRoots(
  cwd: string,
  trustedFolders: readonly string[],
  options: WritableRootOptions = {},
): WritableRootResolution {
  const platform = options.platform ?? process.platform;
  const api = pathApi(platform);
  if (cwd.trim() === "" || !api.isAbsolute(cwd)) return invalidRoot("workspace root", cwd);

  const rawTempRoots = options.tempRoots ?? configuredTempRoots(platform);
  for (const tempRoot of rawTempRoots) {
    if (tempRoot.trim() === "" || !api.isAbsolute(tempRoot)) {
      return invalidRoot("temporary root", tempRoot);
    }
  }
  for (const trustedFolder of trustedFolders) {
    if (trustedFolder.trim() === "" || !api.isAbsolute(trustedFolder)) {
      return invalidRoot("trusted folder", trustedFolder);
    }
  }

  const workspaceRoot = canonicalize(cwd, platform, options.realpath);
  const tempRoots = uniqueRoots(
    rawTempRoots.map((root) => canonicalize(root, platform, options.realpath)),
    platform,
  );
  for (const tempRoot of tempRoots) {
    if (
      containsDirectory(workspaceRoot, tempRoot, platform) ||
      containsDirectory(tempRoot, workspaceRoot, platform)
    ) {
      return {
        kind: "invalid",
        code: SANDBOX_ROOT_OVERLAP,
        detail:
          `workspace root ${JSON.stringify(workspaceRoot)} and temporary root ` +
          `${JSON.stringify(tempRoot)} must be disjoint`,
      };
    }
  }

  const trustedRoots = trustedFolders.map((root) => canonicalize(root, platform, options.realpath));
  return {
    kind: "ready",
    roots: uniqueRoots([workspaceRoot, ...tempRoots, ...trustedRoots], platform),
  };
}

/** Canonical writable roots, throwing before a caller can build an unsafe profile. */
export function defaultWriteRoots(
  cwd: string,
  trustedFolders: readonly string[],
  options: WritableRootOptions = {},
): string[] {
  const resolution = resolveWriteRoots(cwd, trustedFolders, options);
  if (resolution.kind === "invalid") {
    throw new Error(`sypi-sandbox: ${resolution.code}: ${resolution.detail}`);
  }
  return [...resolution.roots];
}
