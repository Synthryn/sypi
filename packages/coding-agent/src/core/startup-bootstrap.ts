import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { updateAtomicStateObject } from "./atomic-state.ts";
import {
  createScopedSettingsReader,
  readProfileStateWithWarning,
  setActiveProfile,
  type ProfileStateWarning,
} from "./profile.ts";
import { SettingsManager } from "./settings-manager.ts";

const DEFAULT_PROFILE = "trusted";

/**
 * The four bundled permission stances. Each document is deliberately lean:
 * a description and the ruleset pointer only. Model-cost preferences (effort,
 * budget, compaction, survey, …) belong in settings, not in a profile.
 */
const BUNDLED_PROFILE_SOURCES = {
  trusted:
    '{"description":"can run shell commands, edit any file, reach the network, and rewrite git history; anything unfamiliar asks before running","permissions":"trusted"}\n',
  focused:
    '{"description":"can run shell and build commands, edit the project, and stage local git changes; cannot use network tools, cannot rewrite git history, and cannot write to home configuration or system locations; anything unfamiliar asks before running","permissions":"focused"}\n',
  cautious:
    '{"description":"can read files, edit files, and run local build and test commands; network access, git history changes, and anything unfamiliar ask before running","permissions":"cautious"}\n',
  locked:
    '{"description":"can read files, edit the project, and run local build and test commands; refuses web browsing, network tools, git history changes, writes to home configuration or system locations, and anything unrecognized","permissions":"locked"}\n',
} as const satisfies Readonly<Record<string, string>>;

/**
 * The retired bundled profile documents, kept verbatim so the one-time
 * migration only ever rewrites or removes a file whose content is
 * byte-identical to what an older sypi wrote. A user-edited file never
 * matches, so it is always left untouched.
 */
const OLD_BUNDLED_PROFILE_SOURCES: Readonly<Record<string, string>> = {
  personal:
    '{"description":"your own machine - can run shell commands, edit any file, reach the network, and rewrite git history; only the safety floor refuses destructive commands","memory":{"autoCapture":true,"reSearch":true},"osc":{"hyperlinks":true,"marks":true},"permissions":"personal","settings":{"theme":"dark"},"statusline":{"contextMeter":true,"usageLimit":true}}\n',
  work: '{"approval":{"posture":"suggest"},"description":"someone else\\u0027s codebase - can run shell commands, edit files, and reach the network; cannot commit or rewrite git history, cannot run database commands","drift":{"detourThreshold":8},"memory":{"autoCapture":false,"dream":false,"reSearch":false},"osc":{"hyperlinks":true,"marks":true},"permissions":"work","sandbox":{"approval":"on-request","mode":"shadow"},"scope":{"maxFiles":3,"maxLines":80},"statusline":{"contextMeter":true,"egress":true},"verify":{"diagnosticsOnEdit":true}}\n',
  frontier:
    '{"budget":{"compactAtPressure":0.94},"compaction":{"autoCompact":true,"maxToolResultChars":24000,"segments":true,"threshold":0.85},"description":"a local power profile - can run local shell and build commands, edit any file, rewrite local git history, and browse the web; network shell commands (curl, ssh, git push) and anything unfamiliar ask before running","drift":{"detour":false},"effort":"high","memory":{"autoCapture":true,"dream":true,"reSearch":true},"permissions":"frontier","scope":{"maxFiles":12,"maxLines":600},"statusline":{"contextMeter":true,"tempo":true,"usageLimit":true},"survey":{"tokenCap":2000},"verify":{"doneGate":true,"receipt":true}}\n',
  economy:
    '{"budget":{"announceCache":"never","compactAtPressure":0.75},"compaction":{"autoCompact":true,"maxToolResultChars":4000,"threshold":0.7,"truncateToolResults":true},"description":"a locked-down minimal profile - can read files, edit the project, and run local build and test commands; refuses web browsing, network shell commands, git history changes, database tools, writes to dotfiles or system files, and anything unrecognized","drift":{"classifier":false,"detourThreshold":8},"effort":"low","memory":{"autoCapture":false,"dream":false},"outclean":{"prose":true},"permissions":"economy","plan":{"minSteps":5},"scope":{"maxFiles":2,"maxLines":60},"survey":{"tokenCap":300},"verify":{"diagnosticsOnEdit":true,"doneGate":true,"testOnNonzero":true}}\n',
};

/**
 * Retired bundled profile → the stance that replaces it. Values are typed to
 * the bundled sources' keys, so a lookup can never name a missing stance.
 * Every mapping is equal-or-stricter on what it permits, so an unedited seed
 * adopting its new stance can never widen what the bundle previously allowed.
 */
const LEGACY_PROFILE_MIGRATION: Readonly<Record<string, keyof typeof BUNDLED_PROFILE_SOURCES>> = {
  personal: "trusted",
  work: "focused",
  frontier: "cautious",
  economy: "locked",
};

/** What changed for the user when an unedited legacy seed adopts its stance. */
const LEGACY_PROFILE_CHANGES: Readonly<Record<string, string>> = {
  personal: "it now asks before unfamiliar actions instead of allowing them silently",
  work: "it now also refuses network tools and out-of-project writes",
  frontier: "it now asks before network access and git history changes",
  economy: "it now also refuses network tools",
};

export interface StartupBootstrap {
  readonly profileName: string;
  readonly settingsManager: SettingsManager;
  readonly profileStateWarning?: ProfileStateWarning;
  /** One-time migration/notice lines surfaced to the user on startup. */
  readonly notices: readonly string[];
}

export interface StartupBootstrapOptions {
  readonly profileName?: string;
  /**
   * Defer profile seeding to a later explicit {@link seedStartupProfiles}
   * call, so a pristine interactive launch never leaves state behind before
   * onboarding completes. Only meaningful without `profileName`.
   */
  readonly seed?: boolean;
}

function isAlreadyPresent(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}

/** Seed the one safe profile default before first-run surfaces read settings. */
function seedDefaultProfile(agentDir: string, writeState: boolean): void {
  const profileDirectory = join(agentDir, "profiles");
  mkdirSync(profileDirectory, { recursive: true });
  try {
    writeFileSync(
      join(profileDirectory, `${DEFAULT_PROFILE}.json`),
      BUNDLED_PROFILE_SOURCES[DEFAULT_PROFILE],
      {
        encoding: "utf-8",
        flag: "wx",
        mode: 0o600,
      },
    );
  } catch (error) {
    if (!isAlreadyPresent(error)) throw error;
  }
  if (writeState) {
    updateAtomicStateObject(join(agentDir, "state.json"), (state) => ({
      ...state,
      activeProfile:
        typeof state?.["activeProfile"] === "string" ? state["activeProfile"] : DEFAULT_PROFILE,
    }));
  }
}

function seedBundledProfiles(agentDir: string): void {
  for (const [name, source] of Object.entries(BUNDLED_PROFILE_SOURCES)) {
    const profileDirectory = join(agentDir, "profiles");
    mkdirSync(profileDirectory, { recursive: true });
    try {
      writeFileSync(join(profileDirectory, `${name}.json`), source, {
        encoding: "utf-8",
        flag: "wx",
        mode: 0o600,
      });
    } catch (error) {
      if (!isAlreadyPresent(error)) throw error;
    }
  }
}

/**
 * Move an untouched legacy bundled profile to its new stance, once.
 *
 * A file byte-identical to a retired bundled document is provably the old
 * seed, so it adopts the mapped stance under the new name and the active
 * pointer follows and the migration is announced. Anything else, such as an edited
 * profile, a user-created file, an unreadable one) is left untouched and
 * reported: its ruleset file is still on disk, so its behavior is exactly
 * what it was. If the target stance file already exists, the legacy file is
 * kept instead of clobbering the newer one.
 */
function migrateLegacyProfiles(agentDir: string): string[] {
  const notices: string[] = [];
  const profileDirectory = join(agentDir, "profiles");
  for (const [oldName, newName] of Object.entries(LEGACY_PROFILE_MIGRATION)) {
    const oldPath = join(profileDirectory, `${oldName}.json`);
    if (!existsSync(oldPath)) continue;
    let body: string;
    try {
      body = readFileSync(oldPath, "utf8");
    } catch {
      body = "";
    }
    if (body !== OLD_BUNDLED_PROFILE_SOURCES[oldName]) {
      notices.push(
        `profile: kept ${oldName} as-is — a legacy profile you edited still works exactly as before; the bundled stances are now trusted, focused, cautious, and locked`,
      );
      continue;
    }
    const newPath = join(profileDirectory, `${newName}.json`);
    if (existsSync(newPath)) {
      notices.push(
        `profile: kept ${oldName} because the ${newName} stance file already exists; pick a bundled stance in /settings`,
      );
      continue;
    }
    writeFileSync(newPath, BUNDLED_PROFILE_SOURCES[newName], {
      encoding: "utf-8",
      flag: "wx",
      mode: 0o600,
    });
    unlinkSync(oldPath);
    updateAtomicStateObject(join(agentDir, "state.json"), (state) => ({
      ...state,
      activeProfile: state?.["activeProfile"] === oldName ? newName : state?.["activeProfile"],
    }));
    const change = LEGACY_PROFILE_CHANGES[oldName];
    notices.push(`profile: migrated ${oldName} to the ${newName} stance — ${change}`);
  }
  return notices;
}

/**
 * Establish profile-scoped settings and its selected theme before any startup
 * TUI starts. Existing profile files and selected pointers are never replaced.
 */
export function bootstrapStartupSettings(
  cwd: string,
  agentDir: string,
  options: StartupBootstrapOptions = {},
): StartupBootstrap {
  const profileState = readProfileStateWithWarning(agentDir);
  const deferSeeding = options.seed === false;
  if (!deferSeeding) {
    // The catalog is a core startup invariant, not conditional on which saved
    // profile happened to be selected before a bundled profile was introduced.
    seedBundledProfiles(agentDir);
    if (options.profileName !== undefined) setActiveProfile(agentDir, options.profileName);
  }
  const profileName = options.profileName ?? profileState.state.activeProfile ?? DEFAULT_PROFILE;
  if (profileName === DEFAULT_PROFILE && !deferSeeding) {
    seedDefaultProfile(
      agentDir,
      options.profileName === undefined && profileState.warning === undefined,
    );
  }
  const notices = deferSeeding ? [] : migrateLegacyProfiles(agentDir);
  const scopedSettingsReader = createScopedSettingsReader({ cwd, agentDir, projectTrusted: false });
  return {
    profileName,
    settingsManager: SettingsManager.create(cwd, agentDir, {
      projectTrusted: false,
      scopedSettingsReader,
    }),
    notices,
    ...(profileState.warning === undefined ? {} : { profileStateWarning: profileState.warning }),
  };
}

/**
 * Seed bundled profiles once onboarding has produced product state, so a
 * pristine interactive launch never leaves state behind before setup finishes.
 * Idempotent; preserves an existing active profile selection.
 */
export function seedStartupProfiles(agentDir: string): string[] {
  const profileState = readProfileStateWithWarning(agentDir);
  seedBundledProfiles(agentDir);
  const profileName = profileState.state.activeProfile ?? DEFAULT_PROFILE;
  if (profileName === DEFAULT_PROFILE) {
    seedDefaultProfile(agentDir, profileState.warning === undefined);
  }
  return migrateLegacyProfiles(agentDir);
}
