export interface BranchProtectionPolicy {
  readonly branch: "dev" | "master";
  readonly requiredCheck: "green gate";
  readonly requireUpToDate: true;
  readonly requirePullRequest: true;
  readonly enforceForAdministrators: true;
}

export const BRANCH_PROTECTION_POLICIES: readonly BranchProtectionPolicy[] = [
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
];

type ObjectRecord = Readonly<Record<string, unknown>>;

function object(value: unknown): ObjectRecord | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as ObjectRecord)
    : undefined;
}

function boolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function strings(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value
    : undefined;
}

function policyFor(branch: string): BranchProtectionPolicy {
  const policy = BRANCH_PROTECTION_POLICIES.find((candidate) => candidate.branch === branch);
  if (policy === undefined) throw new Error(`branch protection: unsupported branch ${branch}`);
  return policy;
}

function administratorEnforcement(value: unknown): boolean | undefined {
  const record = object(value);
  return record === undefined ? undefined : boolean(record["enabled"]);
}

export function verifyBranchProtection(branch: string, response: unknown): void {
  const policy = policyFor(branch);
  const protection = object(response);
  if (protection === undefined)
    throw new Error(`branch protection: ${branch} returned invalid policy`);

  const checks = object(protection["required_status_checks"]);
  const contexts = checks === undefined ? undefined : strings(checks["contexts"]);
  if (contexts?.includes(policy.requiredCheck) !== true) {
    throw new Error(`branch protection: ${branch} must require ${policy.requiredCheck}`);
  }
  if (boolean(checks?.["strict"]) !== policy.requireUpToDate) {
    throw new Error(
      `branch protection: ${branch} must require an up-to-date ${policy.requiredCheck}`,
    );
  }
  if (object(protection["required_pull_request_reviews"]) === undefined) {
    throw new Error(`branch protection: ${branch} must require pull requests`);
  }
  if (administratorEnforcement(protection["enforce_admins"]) !== policy.enforceForAdministrators) {
    throw new Error(`branch protection: ${branch} must enforce policy for administrators`);
  }
}
