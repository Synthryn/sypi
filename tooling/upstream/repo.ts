import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { repoRoot } from "./root.ts";

const UPSTREAM_BASELINE_PATH = "packages/UPSTREAM.md";
const UPSTREAM_REPOSITORY_RE = /^- Source repository: `([^/]+)\/([^`]+)`$/m;

export interface DerivedRepo {
  /** `owner/repo`, recorded in the maintained vendoring baseline. */
  readonly slug: string;
  /** Repo-relative baseline path that produced `slug`. */
  readonly baseline: string;
}

/**
 * Reads the source package named in the vendoring baseline. Package manifests
 * belong to this fork and may be rewritten without changing the true source.
 */
export function deriveSourceRepo(root: string = repoRoot()): DerivedRepo | undefined {
  const baselinePath = join(root, UPSTREAM_BASELINE_PATH);
  if (!existsSync(baselinePath)) return undefined;
  const match = UPSTREAM_REPOSITORY_RE.exec(readFileSync(baselinePath, "utf8"));
  const owner = match?.[1];
  const repo = match?.[2];
  if (owner === undefined || repo === undefined) return undefined;
  return { slug: `${owner}/${repo}`, baseline: UPSTREAM_BASELINE_PATH };
}
