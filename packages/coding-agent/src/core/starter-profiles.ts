/**
 * Built-in profile stances exposed to startup, documentation, and profile UI.
 * `source` is generated in the exact compact form written by the original
 * bootstrap seeds, so existing byte-identical migration checks remain valid.
 */
export interface BundledStarterProfile {
  readonly name: string;
  readonly description: string;
  readonly permissions: string;
  readonly source: string;
}

function bundledStarterProfile<Name extends string>(
  name: Name,
  description: string,
): Readonly<{
  readonly name: Name;
  readonly description: string;
  readonly permissions: Name;
  readonly source: string;
}> {
  return Object.freeze({
    name,
    description,
    permissions: name,
    source: `${JSON.stringify({ description, permissions: name })}\n`,
  });
}

export const BUNDLED_STARTER_PROFILES = Object.freeze({
  trusted: bundledStarterProfile(
    "trusted",
    "can run shell commands, edit any file, reach the network, and rewrite git history; anything unfamiliar asks before running",
  ),
  focused: bundledStarterProfile(
    "focused",
    "can run shell and build commands, edit the project, and stage local git changes; cannot use network tools, cannot rewrite git history, and cannot write to home configuration or system locations; anything unfamiliar asks before running",
  ),
  cautious: bundledStarterProfile(
    "cautious",
    "can read files, edit files, and run local build and test commands; network access, git history changes, and anything unfamiliar ask before running",
  ),
  locked: bundledStarterProfile(
    "locked",
    "can read files, edit the project, and run local build and test commands; refuses web browsing, network tools, git history changes, writes to home configuration or system locations, and anything unrecognized",
  ),
} as const satisfies Readonly<Record<string, BundledStarterProfile>>);

export type BundledStarterProfileName = keyof typeof BUNDLED_STARTER_PROFILES;

/** Stable display order for first-run, documentation, and profile-selection UI. */
export const BUNDLED_STARTER_PROFILE_NAMES = Object.freeze(
  Object.keys(BUNDLED_STARTER_PROFILES) as BundledStarterProfileName[],
);

/** Safe profile selected when there is no valid active-profile pointer. */
export const DEFAULT_STARTER_PROFILE: BundledStarterProfileName = "trusted";
