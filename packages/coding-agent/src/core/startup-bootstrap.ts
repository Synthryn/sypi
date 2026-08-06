import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { updateAtomicStateObject } from "./atomic-state.ts";
import {
  createScopedSettingsReader,
  readProfileStateWithWarning,
  setActiveProfile,
  type ProfileStateWarning,
} from "./profile.ts";
import { SettingsManager } from "./settings-manager.ts";

const DEFAULT_PROFILE = "personal";
const BUNDLED_PROFILE_SOURCES = {
  personal:
    '{"description":"your own machine - can run shell commands, edit any file, reach the network, and rewrite git history; only the safety floor refuses destructive commands","memory":{"autoCapture":true,"reSearch":true},"osc":{"hyperlinks":true,"marks":true},"permissions":"personal","settings":{"theme":"dark"},"statusline":{"contextMeter":true,"usageLimit":true}}\n',
  work: '{"approval":{"posture":"suggest"},"description":"someone else\\u0027s codebase - can run shell commands, edit files, and reach the network; cannot commit or rewrite git history, cannot run database commands","drift":{"detourThreshold":8},"memory":{"autoCapture":false,"dream":false,"reSearch":false},"osc":{"hyperlinks":true,"marks":true},"permissions":"work","sandbox":{"approval":"on-request","mode":"shadow"},"scope":{"maxFiles":3,"maxLines":80},"statusline":{"contextMeter":true,"egress":true},"verify":{"diagnosticsOnEdit":true}}\n',
  frontier:
    '{"budget":{"compactAtPressure":0.94},"compaction":{"autoCompact":true,"maxToolResultChars":24000,"segments":true,"threshold":0.85},"description":"a local power profile - can run local shell and build commands, edit any file, rewrite local git history, and browse the web; network shell commands (curl, ssh, git push) and anything unfamiliar ask before running","drift":{"detour":false},"effort":"high","memory":{"autoCapture":true,"dream":true,"reSearch":true},"permissions":"frontier","scope":{"maxFiles":12,"maxLines":600},"statusline":{"contextMeter":true,"tempo":true,"usageLimit":true},"survey":{"tokenCap":2000},"verify":{"doneGate":true,"receipt":true}}\n',
  economy:
    '{"budget":{"announceCache":"never","compactAtPressure":0.75},"compaction":{"autoCompact":true,"maxToolResultChars":4000,"threshold":0.7,"truncateToolResults":true},"description":"a locked-down minimal profile - can read files, edit the project, and run local build and test commands; refuses web browsing, network shell commands, git history changes, database tools, writes to dotfiles or system files, and anything unrecognized","drift":{"classifier":false,"detourThreshold":8},"effort":"low","memory":{"autoCapture":false,"dream":false},"outclean":{"prose":true},"permissions":"economy","plan":{"minSteps":5},"scope":{"maxFiles":2,"maxLines":60},"survey":{"tokenCap":300},"verify":{"diagnosticsOnEdit":true,"doneGate":true,"testOnNonzero":true}}\n',
} as const satisfies Readonly<Record<string, string>>;

export interface StartupBootstrap {
  readonly profileName: string;
  readonly settingsManager: SettingsManager;
  readonly profileStateWarning?: ProfileStateWarning;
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
  const scopedSettingsReader = createScopedSettingsReader({ cwd, agentDir, projectTrusted: false });
  return {
    profileName,
    settingsManager: SettingsManager.create(cwd, agentDir, {
      projectTrusted: false,
      scopedSettingsReader,
    }),
    ...(profileState.warning === undefined ? {} : { profileStateWarning: profileState.warning }),
  };
}

/**
 * Seed bundled profiles once onboarding has produced product state, so a
 * pristine interactive launch never leaves state behind before setup finishes.
 * Idempotent; preserves an existing active profile selection.
 */
export function seedStartupProfiles(agentDir: string): void {
  const profileState = readProfileStateWithWarning(agentDir);
  seedBundledProfiles(agentDir);
  const profileName = profileState.state.activeProfile ?? DEFAULT_PROFILE;
  if (profileName === DEFAULT_PROFILE) {
    seedDefaultProfile(agentDir, profileState.warning === undefined);
  }
}
