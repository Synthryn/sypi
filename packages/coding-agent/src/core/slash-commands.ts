import { APP_NAME } from "../config.ts";
import type { SourceInfo } from "./source-info.ts";

export type SlashCommandSource = "extension" | "prompt" | "skill";

export interface SlashCommandInfo {
	name: string;
	description?: string;
	source: SlashCommandSource;
	sourceInfo: SourceInfo;
}

export interface BuiltinSlashCommand {
	name: string;
	description: string;
	argumentHint?: string;
}

export const BUILTIN_SLASH_COMMANDS: ReadonlyArray<BuiltinSlashCommand> = [
	{ name: "settings", description: "Open settings menu" },
	{ name: "model", description: "Select model (opens selector UI)", argumentHint: "<provider/model>" },
	{ name: "scoped-models", description: "Enable/disable models for Ctrl+P cycling" },
	{ name: "export", description: "Export session (HTML default, or specify path: .html/.jsonl)" },
	{ name: "import", description: "Import and resume a session from a JSONL file" },
	{ name: "copy", description: "Copy last agent message to clipboard" },
	{ name: "name", description: "Set session display name" },
	{ name: "session", description: "Show session info and stats" },
	{ name: "changelog", description: "Show changelog entries" },
	{ name: "hotkeys", description: "Show all keyboard shortcuts" },
	{ name: "fork", description: "Create a new fork from a previous user message" },
	{ name: "clone", description: "Duplicate the current session at the current position" },
	{ name: "tree", description: "Navigate session tree (switch branches)" },
	{ name: "trust", description: "Save project trust decision for future sessions" },
	{ name: "login", description: "Configure provider authentication", argumentHint: "<provider>" },
	{ name: "logout", description: "Remove provider authentication" },
	{ name: "new", description: "Start a new session" },
	{ name: "compact", description: "Manually compact the session context" },
	{ name: "resume", description: "Resume a different session" },
	{ name: "reload", description: "Reload keybindings, extensions, skills, prompts, themes, and context files" },
	{ name: "quit", description: `Quit ${APP_NAME}` },
];

const HIDDEN_SLASH_COMMANDS = ["debug"] as const;

export interface UnknownSlashCommand {
	name: string;
	suggestion?: string;
}

function parseSlashCommand(raw: string): string | undefined {
	if (!raw.startsWith("/") || /[\r\n]/.test(raw)) return undefined;
	const match = /^\/([a-z0-9_:-]+)(?:\s[\s\S]*)?$/.exec(raw.trim());
	return match?.[1];
}

function levenshtein(a: string, b: string): number {
	const m = a.length;
	const n = b.length;
	if (m === 0) return n;
	if (n === 0) return m;
	let previous: number[] = [];
	for (let j = 0; j <= n; j++) previous.push(j);
	for (let i = 1; i <= m; i++) {
		const current: number[] = [i];
		for (let j = 1; j <= n; j++) {
			const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
			current.push(Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost));
		}
		previous = current;
	}
	return previous[n] ?? 0;
}

function suggestCommand(name: string, candidates: readonly string[]): string | undefined {
	let suggestion: string | undefined;
	let bestDistance = Number.POSITIVE_INFINITY;
	for (const candidate of candidates) {
		const distance = levenshtein(name, candidate);
		if (distance < bestDistance) {
			bestDistance = distance;
			suggestion = candidate;
		}
	}
	return bestDistance <= Math.max(2, Math.floor(name.length / 2)) ? suggestion : undefined;
}

export function findUnknownSlashCommand(
	raw: string,
	registeredCommandNames: readonly string[],
): UnknownSlashCommand | undefined {
	const name = parseSlashCommand(raw);
	if (name === undefined || name.startsWith("skill:")) return undefined;
	const builtinNames = BUILTIN_SLASH_COMMANDS.map((command) => command.name);
	const candidates = [...builtinNames, ...HIDDEN_SLASH_COMMANDS, ...registeredCommandNames];
	if (candidates.includes(name)) return undefined;
	const suggestion = suggestCommand(name, candidates);
	return suggestion === undefined ? { name } : { name, suggestion };
}
