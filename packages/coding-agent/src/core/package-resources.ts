import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import ignore from "ignore";
import { minimatch } from "minimatch";
import { parseSypiPackageManifest, type SypiPackageManifest } from "./package-manifest.ts";

export interface PackageFilter {
  autoload?: boolean;
  extensions?: string[];
  skills?: string[];
  prompts?: string[];
  themes?: string[];
}

export type ResourceType = "extensions" | "skills" | "prompts" | "themes";

export const RESOURCE_TYPES: ResourceType[] = ["extensions", "skills", "prompts", "themes"];

const FILE_PATTERNS: Record<ResourceType, RegExp> = {
  extensions: /\.(ts|js)$/,
  skills: /\.md$/,
  prompts: /\.md$/,
  themes: /\.json$/,
};

const IGNORE_FILE_NAMES = [".gitignore", ".ignore", ".fdignore"];

type IgnoreMatcher = ReturnType<typeof ignore>;

function toPosixPath(p: string): string {
  return p.split(sep).join("/");
}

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

function prefixIgnorePattern(line: string, prefix: string): string | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("#") && !trimmed.startsWith("\\#")) return null;

  let pattern = line;
  let negated = false;

  if (pattern.startsWith("!")) {
    negated = true;
    pattern = pattern.slice(1);
  } else if (pattern.startsWith("\\!")) {
    pattern = pattern.slice(1);
  }

  if (pattern.startsWith("/")) {
    pattern = pattern.slice(1);
  }

  const prefixed = prefix ? `${prefix}${pattern}` : pattern;
  return negated ? `!${prefixed}` : prefixed;
}

/** A `onWarning` receiver for an ignore file that exists but could not be read. */
export type IgnoreFileWarning = (message: string) => void;

function addIgnoreRules(
  ig: IgnoreMatcher,
  dir: string,
  rootDir: string,
  onWarning?: IgnoreFileWarning,
): void {
  const relativeDir = relative(rootDir, dir);
  const prefix = relativeDir ? `${toPosixPath(relativeDir)}/` : "";

  for (const filename of IGNORE_FILE_NAMES) {
    const ignorePath = join(dir, filename);
    if (!existsSync(ignorePath)) continue;
    try {
      const content = readFileSync(ignorePath, "utf-8");
      const patterns = content
        .split(/\r?\n/)
        .map((line) => prefixIgnorePattern(line, prefix))
        .filter((line): line is string => Boolean(line));
      if (patterns.length > 0) {
        ig.add(patterns);
      }
    } catch (error) {
      // Its patterns are unknown, so what it would have excluded can't be
      // verified — fail closed on the whole directory instead of scanning it
      // as if no rules applied.
      const message = error instanceof Error ? error.message : String(error);
      onWarning?.(`package-resources: unreadable ignore file ${ignorePath}: ${message}`);
      ig.add(`${prefix}**`);
    }
  }
}

function isPattern(s: string): boolean {
  return (
    s.startsWith("!") ||
    s.startsWith("+") ||
    s.startsWith("-") ||
    s.includes("*") ||
    s.includes("?")
  );
}

export function isOverridePattern(s: string): boolean {
  return s.startsWith("!") || s.startsWith("+") || s.startsWith("-");
}

export function hasGlobPattern(s: string): boolean {
  return s.includes("*") || s.includes("?");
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

function collectFiles(
  dir: string,
  filePattern: RegExp,
  skipNodeModules = true,
  ignoreMatcher?: IgnoreMatcher,
  rootDir?: string,
  onWarning?: IgnoreFileWarning,
): string[] {
  const files: string[] = [];
  if (!existsSync(dir)) return files;

  const root = rootDir ?? dir;
  const ig = ignoreMatcher ?? ignore();
  addIgnoreRules(ig, dir, root, onWarning);

  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (skipNodeModules && entry.name === "node_modules") continue;

      const fullPath = join(dir, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();

      if (entry.isSymbolicLink()) {
        try {
          const stats = statSync(fullPath);
          isDir = stats.isDirectory();
          isFile = stats.isFile();
        } catch {
          continue;
        }
      }

      const relPath = toPosixPath(relative(root, fullPath));
      const ignorePath = isDir ? `${relPath}/` : relPath;
      if (ig.ignores(ignorePath)) continue;

      if (isDir) {
        files.push(...collectFiles(fullPath, filePattern, skipNodeModules, ig, root, onWarning));
      } else if (isFile && filePattern.test(entry.name)) {
        files.push(fullPath);
      }
    }
  } catch {
    // Ignore errors
  }

  return files;
}

type SkillDiscoveryMode = "pi" | "agents";

function collectSkillEntries(
  dir: string,
  mode: SkillDiscoveryMode,
  ignoreMatcher?: IgnoreMatcher,
  rootDir?: string,
  onWarning?: IgnoreFileWarning,
): string[] {
  const entries: string[] = [];
  if (!existsSync(dir)) return entries;

  const root = rootDir ?? dir;
  const ig = ignoreMatcher ?? ignore();
  addIgnoreRules(ig, dir, root, onWarning);

  try {
    const dirEntries = readdirSync(dir, { withFileTypes: true });

    for (const entry of dirEntries) {
      if (entry.name !== "SKILL.md") {
        continue;
      }

      const fullPath = join(dir, entry.name);
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          isFile = statSync(fullPath).isFile();
        } catch {
          continue;
        }
      }

      const relPath = toPosixPath(relative(root, fullPath));
      if (isFile && !ig.ignores(relPath)) {
        entries.push(fullPath);
        return entries;
      }
    }

    for (const entry of dirEntries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.name === "node_modules") continue;

      const fullPath = join(dir, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();

      if (entry.isSymbolicLink()) {
        try {
          const stats = statSync(fullPath);
          isDir = stats.isDirectory();
          isFile = stats.isFile();
        } catch {
          continue;
        }
      }

      const relPath = toPosixPath(relative(root, fullPath));
      if (
        mode === "pi" &&
        dir === root &&
        isFile &&
        entry.name.endsWith(".md") &&
        !ig.ignores(relPath)
      ) {
        entries.push(fullPath);
        continue;
      }

      if (!isDir) continue;
      if (ig.ignores(`${relPath}/`)) continue;

      entries.push(...collectSkillEntries(fullPath, mode, ig, root, onWarning));
    }
  } catch {
    // Ignore errors
  }

  return entries;
}

export function collectAutoSkillEntries(
  dir: string,
  mode: SkillDiscoveryMode,
  onWarning?: IgnoreFileWarning,
): string[] {
  return collectSkillEntries(dir, mode, undefined, undefined, onWarning);
}

function findGitRepoRoot(startDir: string): string | null {
  let dir = resolve(startDir);
  while (true) {
    if (existsSync(join(dir, ".git"))) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

export function collectAncestorAgentsSkillDirs(startDir: string): string[] {
  const skillDirs: string[] = [];
  const resolvedStartDir = resolve(startDir);
  const gitRepoRoot = findGitRepoRoot(resolvedStartDir);

  let dir = resolvedStartDir;
  while (true) {
    skillDirs.push(join(dir, ".agents", "skills"));
    if (gitRepoRoot && dir === gitRepoRoot) {
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }

  return skillDirs;
}

export function collectAutoPromptEntries(dir: string, onWarning?: IgnoreFileWarning): string[] {
  const entries: string[] = [];
  if (!existsSync(dir)) return entries;

  const ig = ignore();
  addIgnoreRules(ig, dir, dir, onWarning);

  try {
    const dirEntries = readdirSync(dir, { withFileTypes: true });
    for (const entry of dirEntries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.name === "node_modules") continue;

      const fullPath = join(dir, entry.name);
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          isFile = statSync(fullPath).isFile();
        } catch {
          continue;
        }
      }

      const relPath = toPosixPath(relative(dir, fullPath));
      if (ig.ignores(relPath)) continue;

      if (isFile && entry.name.endsWith(".md")) {
        entries.push(fullPath);
      }
    }
  } catch {
    // Ignore errors
  }

  return entries;
}

export function collectAutoThemeEntries(dir: string, onWarning?: IgnoreFileWarning): string[] {
  const entries: string[] = [];
  if (!existsSync(dir)) return entries;

  const ig = ignore();
  addIgnoreRules(ig, dir, dir, onWarning);

  try {
    const dirEntries = readdirSync(dir, { withFileTypes: true });
    for (const entry of dirEntries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.name === "node_modules") continue;

      const fullPath = join(dir, entry.name);
      let isFile = entry.isFile();
      if (entry.isSymbolicLink()) {
        try {
          isFile = statSync(fullPath).isFile();
        } catch {
          continue;
        }
      }

      const relPath = toPosixPath(relative(dir, fullPath));
      if (ig.ignores(relPath)) continue;

      if (isFile && entry.name.endsWith(".json")) {
        entries.push(fullPath);
      }
    }
  } catch {
    // Ignore errors
  }

  return entries;
}

function readSypiManifestFile(packageJsonPath: string): SypiPackageManifest | null {
  try {
    const parsed = parseSypiPackageManifest(readFileSync(packageJsonPath, "utf-8"));
    return parsed.status === "valid" ? parsed.manifest : null;
  } catch {
    return null;
  }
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

function resolveExtensionEntries(dir: string): string[] | null {
  const packageJsonPath = join(dir, "package.json");
  if (existsSync(packageJsonPath)) {
    const manifest = readSypiManifestFile(packageJsonPath);
    const extensions = manifest?.kind === "extension" ? manifest.extensions : undefined;
    if (extensions !== undefined) {
      const entries: string[] = [];
      for (const extPath of extensions) {
        const resolvedExtPath = resolve(dir, extPath);
        if (existsSync(resolvedExtPath)) {
          entries.push(resolvedExtPath);
        }
      }
      if (entries.length > 0) {
        return entries;
      }
    }
  }

  const indexTs = join(dir, "index.ts");
  const indexJs = join(dir, "index.js");
  if (existsSync(indexTs)) {
    return [indexTs];
  }
  if (existsSync(indexJs)) {
    return [indexJs];
  }

  return null;
}

function collectAutoExtensionEntries(dir: string, onWarning?: IgnoreFileWarning): string[] {
  const entries: string[] = [];
  if (!existsSync(dir)) return entries;

  // First check if this directory itself has explicit extension entries (package.json or index)
  const rootEntries = resolveExtensionEntries(dir);
  if (rootEntries) {
    return rootEntries;
  }

  // Otherwise, discover extensions from directory contents
  const ig = ignore();
  addIgnoreRules(ig, dir, dir, onWarning);

  try {
    const dirEntries = readdirSync(dir, { withFileTypes: true });
    for (const entry of dirEntries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.name === "node_modules") continue;

      const fullPath = join(dir, entry.name);
      let isDir = entry.isDirectory();
      let isFile = entry.isFile();

      if (entry.isSymbolicLink()) {
        try {
          const stats = statSync(fullPath);
          isDir = stats.isDirectory();
          isFile = stats.isFile();
        } catch {
          continue;
        }
      }

      const relPath = toPosixPath(relative(dir, fullPath));
      const ignorePath = isDir ? `${relPath}/` : relPath;
      if (ig.ignores(ignorePath)) continue;

      if (isFile && (entry.name.endsWith(".ts") || entry.name.endsWith(".js"))) {
        entries.push(fullPath);
      } else if (isDir) {
        const resolvedEntries = resolveExtensionEntries(fullPath);
        if (resolvedEntries) {
          entries.push(...resolvedEntries);
        }
      }
    }
  } catch {
    // Ignore errors
  }

  return entries;
}

/**
 * Collect resource files from a directory based on resource type.
 * Extensions use smart discovery (index.ts in subdirs), others use recursive collection.
 */
export function collectResourceFiles(
  dir: string,
  resourceType: ResourceType,
  onWarning?: IgnoreFileWarning,
): string[] {
  if (resourceType === "skills") {
    return collectSkillEntries(dir, "pi", undefined, undefined, onWarning);
  }
  if (resourceType === "extensions") {
    return collectAutoExtensionEntries(dir, onWarning);
  }
  return collectFiles(dir, FILE_PATTERNS[resourceType], true, undefined, undefined, onWarning);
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
  return entries.filter(
    (pattern) => pattern.startsWith("!") || pattern.startsWith("+") || pattern.startsWith("-"),
  );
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
