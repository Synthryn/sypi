/** Roles whose local-server failure was already announced in this process. */
const announced = new Set<string>();

export const resetLocalRoleNotices = (): void => announced.clear();

/**
 * A local-only role's job failed: say so once per role. The job is skipped (title stays the
 * default, no effort judgement, no suggestion); no remote model stands in unless the user set a
 * fallback chain for that role.
 */
export function noteLocalRoleFailure(
  localRoles: readonly string[],
  role: string,
  outcome: { readonly status: string; readonly reason?: string },
  show: (text: string) => void,
): void {
  if (outcome.status !== "failed" || !localRoles.includes(role) || announced.has(role)) return;
  announced.add(role);
  const why = outcome.reason ? ` (${outcome.reason})` : "";
  show(
    `The ${role} role is set to a local server and it did not answer${why}. Its jobs are skipped; no remote model is used in its place.`,
  );
}
