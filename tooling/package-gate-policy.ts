import { readFileSync } from "node:fs";
import { join } from "node:path";

const IGNORED_PACKAGE_PATH = /^\s*"(packages(?:\/[^"]+)?)",?\s*$/gm;
const POLICY_ROW = /^\| `(packages\/[\w/-]+)`\s*\|\s*(permanently excluded|gate-covered)\s*\|/gm;

/**
 * UPSTREAM.md forbids ignoring a package root: a blanket `packages`, a
 * `packages/<name>` subtree, or an extension package root under
 * `packages/extensions/<tier>/`. Deeper sub-paths are the commented
 * exceptions the policy allows, so they stay invisible to this check.
 */
function isPackageRoot(path: string): boolean {
  const depth = path.split("/").length;
  if (depth <= 2) return true;
  return path.startsWith("packages/extensions/") && depth === 4;
}

export interface PackageGatePolicy {
  readonly excluded: readonly string[];
  readonly covered: readonly string[];
}

function packageIgnores(config: string): string[] {
  return [...config.matchAll(IGNORED_PACKAGE_PATH)].flatMap((match) =>
    match[1] === undefined || !isPackageRoot(match[1]) ? [] : [match[1]],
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
  const excluded = sortedUnique(policyRows(policy, "permanently excluded"));
  const covered = sortedUnique(policyRows(policy, "gate-covered"));
  const lintIgnores = sortedUnique(packageIgnores(lint));
  const formatIgnores = sortedUnique(packageIgnores(format));
  if (excluded.length !== 0) {
    throw new Error("package gate policy still lists permanently excluded packages");
  }
  if (covered.length === 0) throw new Error("package gate policy lists no gate-covered packages");
  if (lintIgnores.length !== 0) {
    throw new Error(".oxlintrc.json names a package root as an ignore pattern");
  }
  if (formatIgnores.length !== 0) {
    throw new Error(".oxfmtrc.json names a package root as an ignore pattern");
  }
  return { excluded, covered };
}
