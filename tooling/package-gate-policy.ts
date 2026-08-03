import { readFileSync } from "node:fs";
import { join } from "node:path";

const EXCLUDED_PACKAGE = /^\s*"(packages\/[\w-]+)",?\s*$/gm;
const POLICY_ROW = /^\| `(packages\/[\w/-]+)`\s*\|\s*(permanently excluded|gate-covered)\s*\|/gm;

export interface PackageGatePolicy {
  readonly excluded: readonly string[];
  readonly covered: readonly string[];
}

function packageIgnores(config: string): string[] {
  return [...config.matchAll(EXCLUDED_PACKAGE)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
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
    throw new Error(".oxlintrc.json names a package subtree as an ignore pattern");
  }
  if (formatIgnores.length !== 0) {
    throw new Error(".oxfmtrc.json names a package subtree as an ignore pattern");
  }
  return { excluded, covered };
}
