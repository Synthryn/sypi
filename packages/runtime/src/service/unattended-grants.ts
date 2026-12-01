import type { GrantEnforcement } from "./grants.ts";

/**
 * Grants as a pre-approved unattended run sees them: only the ones the person listed count, and
 * nothing is ever approved on the spot, because nobody is there to ask. Everything else about
 * authority (the epoch a revoke bumps, the claims that go stale with it) is the live service's.
 */
export function restrictGrants(base: GrantEnforcement, ids: ReadonlySet<string>): GrantEnforcement {
  return {
    ...base,
    unattended: true,
    match: (profileId, snapshot, operation) =>
      base.match(
        profileId,
        { ...snapshot, grants: snapshot.grants.filter((grant) => ids.has(grant.id)) },
        operation,
      ),
    approved: () => Promise.resolve(undefined),
  };
}

const runs = new Map<string, ReadonlySet<string>>();

/** Marks a run (by its execution run id) as pre-approved unattended until the returned release runs. */
export function registerUnattendedRun(runId: string, ids: ReadonlySet<string>): () => void {
  runs.set(runId, ids);
  return () => void runs.delete(runId);
}

/** The listed grants of a running pre-approved unattended run, for effects that carry only its run id. */
export function unattendedRunGrants(runId: string): ReadonlySet<string> | undefined {
  return runs.get(runId);
}
