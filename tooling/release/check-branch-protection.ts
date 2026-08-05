/**
 * check-branch-protection — verifies dev and master carry the settings
 * BRANCH_PROTECTION_POLICIES declares, read straight from the GitHub API.
 * Requires `gh` authenticated with repository administration read access;
 * this is a release preflight, not a local gate, because that scope is
 * narrower than the default checkout token PRs and pushes run with.
 *
 *   GH_TOKEN=<token> tsx tooling/release/check-branch-protection.ts <owner/repo>
 */
import { execFileSync } from "node:child_process";
import { BRANCH_PROTECTION_POLICIES, verifyBranchProtection } from "./branch-protection.ts";

function fetchProtection(repo: string, branch: string): unknown {
  const raw = execFileSync("gh", ["api", `repos/${repo}/branches/${branch}/protection`], {
    encoding: "utf8",
  });
  return JSON.parse(raw) as unknown;
}

function main(): void {
  const repo = process.argv[2];
  if (repo === undefined || process.argv.length !== 3) {
    console.error("usage: check-branch-protection.ts <owner/repo>");
    process.exitCode = 1;
    return;
  }
  try {
    for (const policy of BRANCH_PROTECTION_POLICIES) {
      verifyBranchProtection(policy.branch, fetchProtection(repo, policy.branch));
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`check-branch-protection: ${message}`);
    process.exitCode = 1;
    return;
  }
  console.log("check-branch-protection: ok");
}

if (process.argv[1]?.endsWith("check-branch-protection.ts")) main();
