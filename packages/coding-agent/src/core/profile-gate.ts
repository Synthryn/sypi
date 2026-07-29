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

/**
 * One named block of the active profile, or undefined when the profile, the
 * block, or the file itself is absent or the wrong shape. Every reader inside
 * this package goes through here, so "which profile is active" is decided once.
 */
export function readProfileBlock(cwd: string, agentDir: string, key: string): Record<string, unknown> | undefined {
	const stateDir = join(agentDir, STATE_DIR);
	const name = activeProfileName(cwd, stateDir);
	const block = readJsonObject(join(stateDir, PROFILES_DIR, `${name}.json`))?.[key];
	if (typeof block !== "object" || block === null || Array.isArray(block)) return undefined;
	return block as Record<string, unknown>;
}

function readToggleGate(cwd: string, agentDir: string): ToggleGate | undefined {
	const gate = readProfileBlock(cwd, agentDir, "extensions");
	if (gate === undefined) return undefined;
	const enabled = stringArray(gate["enabled"]);
	const disabled = stringArray(gate["disabled"]);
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

/** A `Record<string, string>` coerced defensively; undefined when absent or the wrong shape. */
function stringRecord(value: unknown): Record<string, string> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	const entries = Object.entries(value as Record<string, unknown>).filter(
		([, target]) => typeof target === "string" && target !== "",
	);
	return entries.length > 0 ? (Object.fromEntries(entries) as Record<string, string>) : undefined;
}

/** The active profile's per-command visibility and naming rules. */
export interface CommandRules {
	/** Registered names dropped from every command surface. */
	readonly hidden: ReadonlySet<string>;
	/** Registered name -> the one name it is invoked by instead. */
	readonly rename: ReadonlyMap<string, string>;
	/** Extra name -> the command it resolves to. */
	readonly alias: ReadonlyMap<string, string>;
}

/** The command surface a rule applies to: what it registered as, what it answers to. */
export interface NamedCommand {
	readonly name: string;
	readonly invocationName: string;
}

/**
 * Read the active profile's `commands` block. Undefined when no rule applies,
 * so the common case adds no work to a command resolve. Fails open like the
 * extension gate: a malformed block hides nothing.
 */
export function readCommandRules(cwd: string, agentDir: string): CommandRules | undefined {
	const raw = readProfileBlock(cwd, agentDir, "commands");
	if (raw === undefined) return undefined;
	const hidden = stringArray(raw["hidden"]);
	const rename = stringRecord(raw["rename"]);
	const alias = stringRecord(raw["alias"]);
	if (hidden === undefined && rename === undefined && alias === undefined) return undefined;
	return {
		hidden: new Set(hidden ?? []),
		rename: new Map(Object.entries(rename ?? {})),
		alias: new Map(Object.entries(alias ?? {})),
	};
}

/**
 * Apply one profile's command rules to a resolved command list: hide, then
 * rename, then add aliases. Every step refuses a name already taken, so the
 * result never carries two commands answering to one invocation name — a rule
 * that would collide is dropped and the registered name stands.
 *
 * An alias resolves against invocation names first, then registered names, so
 * several equivalent commands sharing a registered name are reachable through
 * one alias (the first of them wins, deterministically).
 */
export function applyCommandRules<T extends NamedCommand>(commands: readonly T[], rules: CommandRules): T[] {
	const visible = commands.filter((command) => !rules.hidden.has(command.name));
	const taken = new Set(visible.map((command) => command.invocationName));
	const renamed = visible.map((command) => {
		const to = rules.rename.get(command.name);
		if (to === undefined || to === command.invocationName || taken.has(to)) return command;
		taken.delete(command.invocationName);
		taken.add(to);
		return { ...command, invocationName: to };
	});

	const byInvocation = new Map(renamed.map((command) => [command.invocationName, command]));
	const byName = new Map<string, T>();
	for (const command of renamed) if (!byName.has(command.name)) byName.set(command.name, command);

	const aliases: T[] = [];
	for (const [alias, target] of rules.alias) {
		if (taken.has(alias)) continue; // a real command owns this name
		const found = byInvocation.get(target) ?? byName.get(target);
		if (found === undefined) continue;
		taken.add(alias);
		aliases.push({ ...found, invocationName: alias });
	}
	return [...renamed, ...aliases];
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
