/**
 * Internal host contract for extension-owned Settings routes. It deliberately
 * stays outside the public extension API while that API is versioned on its
 * own schedule.
 */
export type SettingsContributionCategory = "models" | "diagnostics" | "integrations";

const CONTRIBUTION_CATEGORIES: ReadonlySet<string> = new Set([
  "models",
  "diagnostics",
  "integrations",
]);

export interface SettingsContribution {
  /** Stable, host-reserved row id. Prefix prevents collisions with core rows. */
  readonly id: `extension-${string}`;
  readonly category: SettingsContributionCategory;
  readonly label: string;
  readonly description: string;
  readonly currentValue: string;
  /** Opens the owning extension route; row input is handled by Settings. */
  open(): void;
}

const CONTRIBUTION_ID = /^extension-[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/**
 * Reject malformed or colliding host registrations before Settings renders.
 * The registry is deliberately static: extensions do not receive this seam.
 */
export function validateSettingsContributions(
  contributions: readonly SettingsContribution[],
  reservedIds: ReadonlySet<string>,
): ReadonlyMap<string, SettingsContribution> {
  const registered = new Map<string, SettingsContribution>();
  for (const contribution of contributions) {
    if (!CONTRIBUTION_ID.test(contribution.id)) {
      throw new Error(
        `settings contribution id must use extension-<kebab-case>: ${contribution.id}`,
      );
    }
    if (reservedIds.has(contribution.id) || registered.has(contribution.id)) {
      throw new Error(`settings contribution id is already registered: ${contribution.id}`);
    }
    if (!CONTRIBUTION_CATEGORIES.has(contribution.category)) {
      throw new Error(`settings contribution has unknown category: ${contribution.category}`);
    }
    if (contribution.label.trim() === "" || contribution.description.trim() === "") {
      throw new Error(
        `settings contribution must have a label and description: ${contribution.id}`,
      );
    }
    registered.set(contribution.id, contribution);
  }
  return registered;
}
