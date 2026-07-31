import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { updateAtomicStateObject } from "./atomic-state.ts";
import {
	createScopedSettingsReader,
	readProfileStateWithWarning,
	type ProfileStateWarning,
} from "./profile.ts";
import { SettingsManager } from "./settings-manager.ts";

const DEFAULT_PROFILE = "personal";
const DEFAULT_PROFILE_SOURCE = '{"settings":{"theme":"dark"}}\n';

export interface StartupBootstrap {
	readonly profileName: string;
	readonly settingsManager: SettingsManager;
	readonly profileStateWarning?: ProfileStateWarning;
}

function isAlreadyPresent(error: unknown): boolean {
	return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}

/** Seed the one safe profile default before first-run surfaces read settings. */
function seedDefaultProfile(agentDir: string, writeState: boolean): void {
	const profileDirectory = join(agentDir, "profiles");
	mkdirSync(profileDirectory, { recursive: true });
	try {
		writeFileSync(join(profileDirectory, `${DEFAULT_PROFILE}.json`), DEFAULT_PROFILE_SOURCE, {
			encoding: "utf-8",
			flag: "wx",
			mode: 0o600,
		});
	} catch (error) {
		if (!isAlreadyPresent(error)) throw error;
	}
	if (writeState) {
		updateAtomicStateObject(join(agentDir, "state.json"), (state) => ({
			...(state ?? {}),
			activeProfile: typeof state?.["activeProfile"] === "string" ? state["activeProfile"] : DEFAULT_PROFILE,
		}));
	}
}

/**
 * Establish profile-scoped settings and its selected theme before any startup
 * TUI starts. Existing profile files and selected pointers are never replaced.
 */
export function bootstrapStartupSettings(cwd: string, agentDir: string): StartupBootstrap {
	const profileState = readProfileStateWithWarning(agentDir);
	const profileName = profileState.state.activeProfile ?? DEFAULT_PROFILE;
	if (profileName === DEFAULT_PROFILE) seedDefaultProfile(agentDir, profileState.warning === undefined);
	const scopedSettingsReader = createScopedSettingsReader({ cwd, agentDir, projectTrusted: false });
	return {
		profileName,
		settingsManager: SettingsManager.create(cwd, agentDir, { projectTrusted: false, scopedSettingsReader }),
		...(profileState.warning === undefined ? {} : { profileStateWarning: profileState.warning }),
	};
}
