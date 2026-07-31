import { describe, expect, it } from "vitest";
import {
  BRANCH_PROTECTION_POLICIES,
  verifyBranchProtection,
} from "../tooling/release/branch-protection.ts";

function protection(overrides: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    required_status_checks: { strict: true, contexts: ["green gate"] },
    required_pull_request_reviews: { required_approving_review_count: 0 },
    enforce_admins: { enabled: true },
    ...overrides,
  };
}

describe("branch protection policy", () => {
  it("declares the same green-gate merge policy for dev and master", () => {
    expect(BRANCH_PROTECTION_POLICIES).toEqual([
      {
        branch: "dev",
        requiredCheck: "green gate",
        requireUpToDate: true,
        requirePullRequest: true,
        enforceForAdministrators: true,
      },
      {
        branch: "master",
        requiredCheck: "green gate",
        requireUpToDate: true,
        requirePullRequest: true,
        enforceForAdministrators: true,
      },
    ]);
  });

  it.each(["dev", "master"])("accepts protected %s evidence", (branch) => {
    expect(() => verifyBranchProtection(branch, protection())).not.toThrow();
  });

  it.each([
    [
      "missing gate",
      protection({ required_status_checks: { strict: true, contexts: [] } }),
      "must require green gate",
    ],
    [
      "stale head allowed",
      protection({ required_status_checks: { strict: false, contexts: ["green gate"] } }),
      "up-to-date",
    ],
    [
      "pull requests optional",
      protection({ required_pull_request_reviews: null }),
      "must require pull requests",
    ],
    [
      "pull request rule absent",
      protection({ required_pull_request_reviews: undefined }),
      "must require pull requests",
    ],
    ["administrator bypass", protection({ enforce_admins: { enabled: false } }), "administrators"],
  ])("refuses %s", (_name, response, message) => {
    expect(() => verifyBranchProtection("dev", response)).toThrow(message);
  });

  it("refuses an untracked branch", () => {
    expect(() => verifyBranchProtection("release", protection())).toThrow(
      "unsupported branch release",
    );
  });
});
