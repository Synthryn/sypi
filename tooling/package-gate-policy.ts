import { readFileSync } from "node:fs";
import { join } from "node:path";

const IGNORED_PACKAGE_PATH = /^\s*"(packages(?:\/[^"]+)?)",?\s*$/gm;
const POLICY_ROW = /^\| `(packages\/[\w/-]+)`\s*\|\s*(permanently excluded|gate-covered)\s*\|/gm;

/** One path segment against one workspace-glob segment; `*` matches either way. */
function segmentsMatch(pathSegment: string, globSegment: string): boolean {
  return pathSegment === globSegment || pathSegment === "*" || globSegment === "*";
}

/**
 * UPSTREAM.md forbids ignoring a package root: a blanket `packages`, a
 * `packages/<name>` subtree, or anything the workspace globs derive. This includes a
 * workspace package root (`packages/storage/sqlite-node`,
 * `packages/extensions/<tier>/<name>`) and every intermediate directory
 * above one (an extensions tier, the examples tree), whose ignore would
 * blanket the roots below it. Deeper sub-paths are the commented exceptions
 * the policy allows, so they stay invisible to this check.
 */
function isPackageRoot(path: string, workspaceGlobs: readonly string[]): boolean {
  const segments = path.split("/");
  if (segments.length <= 2) return true;
  return workspaceGlobs.some((glob) => {
    const globSegments = glob.split("/");
    return (
      segments.length <= globSegments.length &&
      segments.every((segment, index) => segmentsMatch(segment, globSegments[index] ?? ""))
    );
  });
}

function readWorkspaceGlobs(root: string): string[] {
  const parsed: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const workspaces =
    typeof parsed === "object" && parsed !== null && "workspaces" in parsed
      ? (parsed as { workspaces?: unknown }).workspaces
      : undefined;
  const globs = Array.isArray(workspaces)
    ? workspaces.filter((value): value is string => typeof value === "string")
    : [];
  if (globs.length === 0) {
    throw new Error("package.json declares no workspaces to derive package roots from");
  }
  return globs;
}

export interface PackageGatePolicy {
  readonly covered: readonly string[];
}

function packageIgnores(config: string, workspaceGlobs: readonly string[]): string[] {
  return [...config.matchAll(IGNORED_PACKAGE_PATH)].flatMap((match) =>
    match[1] === undefined || !isPackageRoot(match[1], workspaceGlobs) ? [] : [match[1]],
  );
}

function policyRows(markdown: string, decision: string): string[] {
  return [...markdown.matchAll(POLICY_ROW)]
    .filter((match) => match[2] === decision)
    .flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].toSorted((left, right) => left.localeCompare(right));
}

export function readPackageGatePolicy(root: string): PackageGatePolicy {
  const policy = readFileSync(join(root, "packages", "UPSTREAM.md"), "utf8");
  const lint = readFileSync(join(root, ".oxlintrc.json"), "utf8");
  const format = readFileSync(join(root, ".oxfmtrc.json"), "utf8");
  const workspaceGlobs = readWorkspaceGlobs(root);
  const excluded = sortedUnique(policyRows(policy, "permanently excluded"));
  const covered = sortedUnique(policyRows(policy, "gate-covered"));
  const lintIgnores = sortedUnique(packageIgnores(lint, workspaceGlobs));
  const formatIgnores = sortedUnique(packageIgnores(format, workspaceGlobs));
  if (excluded.length !== 0) {
    throw new Error(
      "package gate policy still lists permanently excluded packages" +
        " — remove the exclusions from packages/UPSTREAM.md once every package is gate-covered",
    );
  }
  if (covered.length === 0) {
    throw new Error(
      "package gate policy lists no gate-covered packages" +
        " — record every package as gate-covered in packages/UPSTREAM.md",
    );
  }
  if (lintIgnores.length !== 0) {
    throw new Error(
      ".oxlintrc.json names a package root as an ignore pattern" +
        " — remove the package-root ignore so the lint gate covers the package",
    );
  }
  if (formatIgnores.length !== 0) {
    throw new Error(
      ".oxfmtrc.json names a package root as an ignore pattern" +
        " — remove the package-root ignore so the format gate covers the package",
    );
  }
  return { covered };
}
