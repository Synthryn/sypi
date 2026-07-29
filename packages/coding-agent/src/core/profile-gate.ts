/**
 * Profile-aware extension gate. Resolves the active profile's `extensions`
 * toggle once and answers for every candidate path, so a disabled extension
 * is filtered out of the resolved set before any module is imported.
 *
 * Fails open at every step: an absent, unreadable, or malformed profile means
 * every extension is enabled. A typo in a profile file must never silently
 * strip a user's tooling.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { CONFIG_DIR_NAME } from "../config.ts";

/** Global state root: `<agentDir>/sypi`. */
const STATE_DIR = "sypi";
const PROFILES_DIR = "profiles";
const STATE_FILE = "state.json";
/** Project pin naming the active profile, inside the user-created override dir. */
const PIN_FILE = "profile";
const DEFAULT_PROFILE = "personal";

/**
 * The one extension the gate never disables: it owns the profile editor, so
 * disabling it would leave the user no way to re-enable anything.
 */
const UNGATEABLE = "sypi-profile";

/** A profile's on/off list: `enabled` is a whitelist, else `disabled` subtracts. */
interface ToggleGate {
	enabled?: string[];
	disabled?: string[];
}

export interface ExtensionGate {
	/** Is the extension at `path` enabled under the active profile? */
	allows(path: string): boolean;
}

const OPEN_GATE: ExtensionGate = { allows: () => true };

function readJsonObject(path: string): Record<string, unknown> | undefined {
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
		if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		// absent, unreadable, or caught mid-write — treat as no data
	}
	return undefined;
}

/** Resolve the active profile name: project pin, then global state, then the default. */
function activeProfileName(cwd: string, stateDir: string): string {
	// The override dir is honored only when the user created it, matching how
	// every other project-local profile layer is trust-gated.
	const overrideDir = join(cwd, CONFIG_DIR_NAME, STATE_DIR);
	if (existsSync(overrideDir)) {
		try {
			const pinned = readFileSync(join(overrideDir, PIN_FILE), "utf-8").trim();
			if (pinned !== "") return pinned;
		} catch {
			// no pin, or unreadable — fall through to global state
		}
	}
	const active = readJsonObject(join(stateDir, STATE_FILE))?.["activeProfile"];
	return typeof active === "string" && active !== "" ? active : DEFAULT_PROFILE;
}

/** A gate list coerced defensively; undefined when absent or the wrong shape. */
function stringArray(value: unknown): string[] | undefined {
	return Array.isArray(value) && value.every((entry) => typeof entry === "string") ? value : undefined;
}

function readToggleGate(cwd: string, agentDir: string): ToggleGate | undefined {
	const stateDir = join(agentDir, STATE_DIR);
	const name = activeProfileName(cwd, stateDir);
	const profile = readJsonObject(join(stateDir, PROFILES_DIR, `${name}.json`));
	const gate = profile?.["extensions"];
	if (typeof gate !== "object" || gate === null || Array.isArray(gate)) return undefined;
	const enabled = stringArray((gate as Record<string, unknown>)["enabled"]);
	const disabled = stringArray((gate as Record<string, unknown>)["disabled"]);
	if (enabled === undefined && disabled === undefined) return undefined;
	return { ...(enabled !== undefined ? { enabled } : {}), ...(disabled !== undefined ? { disabled } : {}) };
}

/**
 * The name a profile gates an extension by. A directory extension is named for
 * its directory (`.../sypi-web/index.ts` -> `sypi-web`); a single-file one is
 * named for its file (`.../sypi-web.ts` -> `sypi-web`).
 */
export function extensionGateName(path: string): string {
	const file = basename(path);
	const stem = file.slice(0, file.length - extname(file).length);
	return stem === "index" ? basename(dirname(path)) : stem;
}

/**
 * Read the active profile's extension gate. Returns an open gate when no
 * profile applies, so the common case costs one `existsSync` and at most two
 * reads for the whole resolve rather than a read per extension.
 */
export function readExtensionGate(cwd: string, agentDir: string): ExtensionGate {
	const gate = readToggleGate(cwd, agentDir);
	if (gate === undefined) return OPEN_GATE;
	const enabled = gate.enabled === undefined ? undefined : new Set(gate.enabled);
	const disabled = gate.disabled === undefined ? undefined : new Set(gate.disabled);
	return {
		allows(path: string): boolean {
			const name = extensionGateName(path);
			if (name === UNGATEABLE) return true;
			if (enabled !== undefined) return enabled.has(name);
			if (disabled !== undefined) return !disabled.has(name);
			return true;
		},
	};
}
