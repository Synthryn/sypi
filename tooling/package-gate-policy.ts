import { readFileSync } from "node:fs";
import { join } from "node:path";

const EXCLUDED_PACKAGE = /^\s*"(packages\/[^"]+)",?\s*$/gm;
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
  const lintIgnores = sortedUnique(packageIgnores(lint));
  const formatIgnores = sortedUnique(packageIgnores(format));
  if (excluded.length === 0) throw new Error("package gate policy has no permanent exclusions");
  if (JSON.stringify(excluded) !== JSON.stringify(lintIgnores)) {
    throw new Error("package gate policy and .oxlintrc.json disagree");
  }
  if (JSON.stringify(excluded) !== JSON.stringify(formatIgnores)) {
    throw new Error("package gate policy and .oxfmtrc.json disagree");
  }
  return { excluded, covered: sortedUnique(policyRows(policy, "gate-covered")) };
}
