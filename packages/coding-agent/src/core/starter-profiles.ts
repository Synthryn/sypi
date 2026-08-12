/**
 * Built-in profile stances exposed to startup, documentation, and profile UI.
 * `source` is generated in the exact compact form written by the original
 * bootstrap seeds, so existing byte-identical migration checks remain valid.
 */
export interface BundledStarterProfile {
  readonly name: string;
  /** Familiar label shown in profile pickers; `name` remains the stable id. */
  readonly displayName: string;
  readonly description: string;
  readonly permissions: string;
  readonly source: string;
}

function bundledStarterProfile<Name extends string>(
  name: Name,
  displayName: string,
  description: string,
): Readonly<{
  readonly name: Name;
  readonly displayName: string;
  readonly description: string;
  readonly permissions: Name;
  readonly source: string;
}> {
  return Object.freeze({
    name,
    displayName,
    description,
    permissions: name,
    source: `${JSON.stringify({ description, permissions: name })}\n`,
  });
}

export const BUNDLED_STARTER_PROFILES = Object.freeze({
  trusted: bundledStarterProfile(
    "trusted",
    "Personal",
    "broad personal access: shell, edits, network, and git history changes; unfamiliar actions ask",
  ),
  focused: bundledStarterProfile(
    "focused",
    "Work",
    "work-safe local access: project edits, builds, and staged changes; network, history rewrites, and home/system writes are blocked",
  ),
  cautious: bundledStarterProfile(
    "cautious",
    "Research",
    "research and review: read, edit, build, and test locally; network, history changes, and unfamiliar actions ask",
  ),
  locked: bundledStarterProfile(
    "locked",
    "Locked down",
    "strict local-only access: project edits and builds/tests; network, history changes, home/system writes, and unknown actions are refused",
  ),
} as const satisfies Readonly<Record<string, BundledStarterProfile>>);

export type BundledStarterProfileName = keyof typeof BUNDLED_STARTER_PROFILES;

/** Stable display order for first-run, documentation, and profile-selection UI. */
export const BUNDLED_STARTER_PROFILE_NAMES = Object.freeze(
  Object.keys(BUNDLED_STARTER_PROFILES) as BundledStarterProfileName[],
);

/** Return a familiar UI label while preserving the stable profile id. */
export function starterProfileDisplayName(name: string): string {
  return (
    Object.values(BUNDLED_STARTER_PROFILES).find((profile) => profile.name === name)?.displayName ??
    name
  );
}

/** Safe profile selected when there is no valid active-profile pointer. */
export const DEFAULT_STARTER_PROFILE: BundledStarterProfileName = "trusted";
