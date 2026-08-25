import { chmodSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { minimatch } from "minimatch";
import type { ResourceType } from "./package-resource-discovery.ts";
import type { SypiPackageManifest } from "./package-manifest.ts";

export {
  collectAncestorAgentsSkillDirs,
  collectAutoPromptEntries,
  collectAutoSkillEntries,
  collectAutoThemeEntries,
  collectResourceFiles,
} from "./package-resource-discovery.ts";
export type { IgnoreFileWarning, ResourceType } from "./package-resource-discovery.ts";

export interface PackageFilter {
  autoload?: boolean;
  extensions?: string[];
  skills?: string[];
  prompts?: string[];
  themes?: string[];
}

export const RESOURCE_TYPES: readonly ResourceType[] = [
  "extensions",
  "skills",
  "prompts",
  "themes",
];

export function getHomeDir(): string {
  return process.env["HOME"] || homedir();
}

function canonicalizeExistingPath(path: string): string {
  const resolvedPath = resolve(path);
  const missingSegments: string[] = [];
  let candidate = resolvedPath;
  for (;;) {
    try {
      return resolve(realpathSync(candidate), ...missingSegments.toReversed());
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? (error as { readonly code?: unknown }).code
          : undefined;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw error;
      try {
        if (lstatSync(candidate).isSymbolicLink()) {
          throw new Error(
            `Refusing to use path outside package install root through unresolved symlink: ${candidate}`,
            { cause: error },
          );
        }
      } catch (lstatError) {
        const lstatCode =
          typeof lstatError === "object" && lstatError !== null && "code" in lstatError
            ? (lstatError as { readonly code?: unknown }).code
            : undefined;
        if (lstatCode !== "ENOENT" && lstatCode !== "ENOTDIR") throw lstatError;
      }
      const parent = dirname(candidate);
      if (parent === candidate) return resolvedPath;
      missingSegments.push(basename(candidate));
      candidate = parent;
    }
  }
}

function isContainedPath(root: string, target: string): boolean {
  const pathFromRoot = relative(root, target);
  return (
    pathFromRoot === "" ||
    (pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot))
  );
}

export function assertManagedPath(root: string, target: string): void {
  const canonicalRoot = canonicalizeExistingPath(root);
  const canonicalTarget = canonicalizeExistingPath(target);
  if (!isContainedPath(canonicalRoot, canonicalTarget)) {
    throw new Error(`Refusing to use path outside package install root: ${target}`);
  }
}

export function getExtensionTempFolder(agentDir: string): string {
  const tempFolder = join(agentDir, "tmp", "extensions");
  assertManagedPath(agentDir, tempFolder);
  mkdirSync(tempFolder, { recursive: true, mode: 0o700 });
  chmodSync(tempFolder, 0o700);
  return tempFolder;
}

function toPosixPath(path: string): string {
  return path.split(sep).join("/");
}

export function isOverridePattern(s: string): boolean {
  return s.startsWith("!") || s.startsWith("+") || s.startsWith("-");
}

export function hasGlobPattern(s: string): boolean {
  return s.includes("*") || s.includes("?");
}

function isPattern(s: string): boolean {
  return isOverridePattern(s) || hasGlobPattern(s);
}

export function splitPatterns(entries: string[]): { plain: string[]; patterns: string[] } {
  const plain: string[] = [];
  const patterns: string[] = [];
  for (const entry of entries) {
    if (isPattern(entry)) {
      patterns.push(entry);
    } else {
      plain.push(entry);
    }
  }
  return { plain, patterns };
}

export function manifestEntries(
  manifest: SypiPackageManifest,
  resourceType: ResourceType,
): string[] | undefined {
  if (manifest.kind === "product") return undefined;
  if (manifest.kind === "extension") {
    switch (resourceType) {
      case "extensions":
        return manifest.extensions;
      case "skills":
        return manifest.skills;
      case "prompts":
        return manifest.prompts;
      case "themes":
        return manifest.themes;
    }
  }
  switch (resourceType) {
    case "extensions":
      return undefined;
    case "skills":
      return manifest.skills;
    case "prompts":
      return manifest.prompts;
    case "themes":
      return manifest.themes;
  }
}

function matchesAnyPattern(filePath: string, patterns: string[], baseDir: string): boolean {
  const rel = toPosixPath(relative(baseDir, filePath));
  const name = basename(filePath);
  const filePathPosix = toPosixPath(filePath);
  const parentDir = name === "SKILL.md" ? dirname(filePath) : undefined;

  return patterns.some((pattern) => {
    const normalizedPattern = toPosixPath(pattern);
    if (
      minimatch(rel, normalizedPattern) ||
      minimatch(name, normalizedPattern) ||
      minimatch(filePathPosix, normalizedPattern)
    ) {
      return true;
    }
    if (parentDir === undefined) return false;
    const parentRel = toPosixPath(relative(baseDir, parentDir));
    const parentName = basename(parentDir);
    const parentDirPosix = toPosixPath(parentDir);
    return (
      minimatch(parentRel, normalizedPattern) ||
      minimatch(parentName, normalizedPattern) ||
      minimatch(parentDirPosix, normalizedPattern)
    );
  });
}

function normalizeExactPattern(pattern: string): string {
  const normalized =
    pattern.startsWith("./") || pattern.startsWith(".\\") ? pattern.slice(2) : pattern;
  return toPosixPath(normalized);
}

function matchesAnyExactPattern(filePath: string, patterns: string[], baseDir: string): boolean {
  if (patterns.length === 0) return false;
  const rel = toPosixPath(relative(baseDir, filePath));
  const name = basename(filePath);
  const filePathPosix = toPosixPath(filePath);
  const parentDir = name === "SKILL.md" ? dirname(filePath) : undefined;

  return patterns.some((pattern) => {
    const normalized = normalizeExactPattern(pattern);
    if (normalized === rel || normalized === filePathPosix) {
      return true;
    }
    if (parentDir === undefined) return false;
    const parentRel = toPosixPath(relative(baseDir, parentDir));
    const parentDirPosix = toPosixPath(parentDir);
    return normalized === parentRel || normalized === parentDirPosix;
  });
}

function getOverridePatterns(entries: string[]): string[] {
  return entries.filter(isOverridePattern);
}

export function isEnabledByOverrides(
  filePath: string,
  patterns: string[],
  baseDir: string,
): boolean {
  const overrides = getOverridePatterns(patterns);
  const excludes = overrides
    .filter((pattern) => pattern.startsWith("!"))
    .map((pattern) => pattern.slice(1));
  const forceIncludes = overrides
    .filter((pattern) => pattern.startsWith("+"))
    .map((pattern) => pattern.slice(1));
  const forceExcludes = overrides
    .filter((pattern) => pattern.startsWith("-"))
    .map((pattern) => pattern.slice(1));

  let enabled = true;
  if (excludes.length > 0 && matchesAnyPattern(filePath, excludes, baseDir)) {
    enabled = false;
  }
  if (forceIncludes.length > 0 && matchesAnyExactPattern(filePath, forceIncludes, baseDir)) {
    enabled = true;
  }
  if (forceExcludes.length > 0 && matchesAnyExactPattern(filePath, forceExcludes, baseDir)) {
    enabled = false;
  }
  return enabled;
}

/**
 * Apply patterns to paths and return a Set of enabled paths. Pattern types:
 * - Plain patterns: include matching paths
 * - `!pattern`: exclude matching paths
 * - `+path`: force-include exact path (overrides exclusions)
 * - `-path`: force-exclude exact path (overrides force-includes)
 */
export function applyPatterns(
  allPaths: string[],
  patterns: string[],
  baseDir: string,
): Set<string> {
  const includes: string[] = [];
  const excludes: string[] = [];
  const forceIncludes: string[] = [];
  const forceExcludes: string[] = [];

  for (const p of patterns) {
    if (p.startsWith("+")) {
      forceIncludes.push(p.slice(1));
    } else if (p.startsWith("-")) {
      forceExcludes.push(p.slice(1));
    } else if (p.startsWith("!")) {
      excludes.push(p.slice(1));
    } else {
      includes.push(p);
    }
  }

  // Step 1: Apply includes (or all if no includes)
  let result: string[];
  if (includes.length === 0) {
    result = [...allPaths];
  } else {
    result = allPaths.filter((filePath) => matchesAnyPattern(filePath, includes, baseDir));
  }

  // Step 2: Apply excludes
  if (excludes.length > 0) {
    result = result.filter((filePath) => !matchesAnyPattern(filePath, excludes, baseDir));
  }

  // Step 3: Force-include (add back from allPaths, overriding exclusions)
  if (forceIncludes.length > 0) {
    for (const filePath of allPaths) {
      if (!result.includes(filePath) && matchesAnyExactPattern(filePath, forceIncludes, baseDir)) {
        result.push(filePath);
      }
    }
  }

  // Step 4: Force-exclude (remove even if included or force-included)
  if (forceExcludes.length > 0) {
    result = result.filter((filePath) => !matchesAnyExactPattern(filePath, forceExcludes, baseDir));
  }

  return new Set(result);
}

export function applyAutoloadDisabledPatterns(
  allPaths: string[],
  patterns: string[],
  baseDir: string,
): Map<string, boolean> {
  const result = new Map<string, boolean>();
  for (const pattern of patterns) {
    const target = pattern.slice(
      pattern.startsWith("+") || pattern.startsWith("-") || pattern.startsWith("!") ? 1 : 0,
    );
    const enabled = !pattern.startsWith("-") && !pattern.startsWith("!");
    const exact = pattern.startsWith("+") || pattern.startsWith("-");
    for (const filePath of allPaths) {
      if (
        exact
          ? matchesAnyExactPattern(filePath, [target], baseDir)
          : matchesAnyPattern(filePath, [target], baseDir)
      ) {
        result.set(filePath, enabled);
      }
    }
  }
  return result;
}
