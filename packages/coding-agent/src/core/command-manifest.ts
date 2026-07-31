import { APP_NAME } from "../config.ts";

export type CommandOutputMode = "text" | "json" | "rpc" | "interactive";

type CommandDispatch =
	| { kind: "passthrough" }
	| { kind: "legacy"; prefix: readonly string[] }
	| { kind: "delegate"; handler: "server" | "session"; prefix: readonly string[] };

interface CliCommandMetadata {
	path: readonly [string, ...string[]];
	usage: string;
	outputModes: readonly CommandOutputMode[];
	dispatch?: CommandDispatch;
}

interface SlashCommandMetadata {
	name: string;
	argumentHint?: string;
}

export interface CommandDefinition {
	id: string;
	description: string;
	cli?: CliCommandMetadata;
	slash?: SlashCommandMetadata;
}

export const COMMAND_MANIFEST: readonly CommandDefinition[] = [
	{
		id: "run",
		description: "Run a non-interactive coding session",
		cli: {
			path: ["run"],
			usage:
				"run --prompt <text> [--cwd <path>] [--file <path>...] [--model <model>] [--tool <name>...] [--session <id>] [--output text|json]",
			outputModes: ["text", "json"],
			dispatch: { kind: "legacy", prefix: [] },
		},
	},
	{
		id: "setup",
		description: "Run or replay interactive setup",
		cli: {
			path: ["setup"],
			usage: "setup",
			outputModes: ["interactive"],
			dispatch: { kind: "legacy", prefix: ["--setup"] },
		},
	},
	{
		id: "models",
		description: "List available models",
		cli: {
			path: ["models"],
			usage: "models [search] [--provider <provider>] [--mode text|json]",
			outputModes: ["text", "json"],
			dispatch: { kind: "legacy", prefix: ["--list-models"] },
		},
	},
	{
		id: "models.list",
		description: "List available models",
		cli: {
			path: ["models", "list"],
			usage: "models list [search] [--provider <provider>] [--mode text|json]",
			outputModes: ["text", "json"],
			dispatch: { kind: "legacy", prefix: ["--list-models"] },
		},
	},
	{
		id: "models.select",
		description: "Select model",
		slash: { name: "model", argumentHint: "<provider/model>" },
	},
	{
		id: "models.scope",
		description: "Enable or disable models for model cycling",
		slash: { name: "scoped-models" },
	},
	{
		id: "auth",
		description: "Inspect or update provider authentication",
		cli: {
			path: ["auth"],
			usage: "auth <command>",
			outputModes: ["text", "json"],
			dispatch: { kind: "passthrough" },
		},
	},
	{
		id: "auth.print-api-key",
		description: "Print a configured provider API key",
		cli: {
			path: ["auth", "print-api-key"],
			usage: "auth print-api-key --model <model> [--provider <provider>]",
			outputModes: ["text"],
			dispatch: { kind: "passthrough" },
		},
	},
	{
		id: "auth.print-bearer-token",
		description: "Print a configured OAuth bearer token",
		cli: {
			path: ["auth", "print-bearer-token"],
			usage:
				"auth print-bearer-token --model <model> [--provider <provider>] [--min-expiry <duration>]",
			outputModes: ["text"],
			dispatch: { kind: "passthrough" },
		},
	},
	{
		id: "auth.login",
		description: "Configure provider authentication",
		cli: {
			path: ["auth", "login"],
			usage: "auth login <provider> --api-key <key> [--mode text|json]",
			outputModes: ["text", "json"],
			dispatch: { kind: "passthrough" },
		},
		slash: { name: "login", argumentHint: "<provider>" },
	},
	{
		id: "auth.list",
		description: "List stored provider authentication",
		cli: {
			path: ["auth", "list"],
			usage: "auth list [--mode text|json]",
			outputModes: ["text", "json"],
			dispatch: { kind: "passthrough" },
		},
	},
	{
		id: "auth.logout",
		description: "Remove provider authentication",
		cli: {
			path: ["auth", "logout"],
			usage: "auth logout <provider> [--mode text|json]",
			outputModes: ["text", "json"],
			dispatch: { kind: "passthrough" },
		},
		slash: { name: "logout" },
	},
	{
		id: "session",
		description: "Inspect the current session",
		cli: {
			path: ["session"],
			usage: "session <command>",
			outputModes: ["interactive", "text", "json"],
		},
		slash: { name: "session" },
	},
	{
		id: "session.continue",
		description: "Continue the previous session",
		cli: {
			path: ["session", "continue"],
			usage: "session continue [messages...]",
			outputModes: ["interactive", "text", "json", "rpc"],
			dispatch: { kind: "legacy", prefix: ["--continue"] },
		},
	},
	{
		id: "session.resume",
		description: "Resume a different session",
		cli: {
			path: ["session", "resume"],
			usage: "session resume [messages...]",
			outputModes: ["interactive", "text", "json", "rpc"],
			dispatch: { kind: "legacy", prefix: ["--resume"] },
		},
		slash: { name: "resume" },
	},
	{
		id: "session.export",
		description: "Export a session",
		cli: {
			path: ["session", "export"],
			usage: "session export <session> [output.html] [--mode text|json]",
			outputModes: ["text", "json"],
			dispatch: { kind: "delegate", handler: "session", prefix: ["session", "export"] },
		},
		slash: { name: "export", argumentHint: "[path]" },
	},
	{
		id: "session.import",
		description: "Import and resume a session from a JSONL file",
		cli: {
			path: ["session", "import"],
			usage: "session import <session.jsonl> [--session-dir <path>] [--mode text|json]",
			outputModes: ["text", "json"],
			dispatch: { kind: "delegate", handler: "session", prefix: ["session", "import"] },
		},
		slash: { name: "import", argumentHint: "<path>" },
	},
	{
		id: "session.list",
		description: "List saved sessions",
		cli: {
			path: ["session", "list"],
			usage: "session list [--all] [--session-dir <path>] [--mode text|json]",
			outputModes: ["text", "json"],
			dispatch: { kind: "delegate", handler: "session", prefix: ["session", "list"] },
		},
	},
	{
		id: "session.show",
		description: "Show saved session details",
		cli: {
			path: ["session", "show"],
			usage: "session show <session> [--session-dir <path>] [--mode text|json]",
			outputModes: ["text", "json"],
			dispatch: { kind: "delegate", handler: "session", prefix: ["session", "show"] },
		},
	},
	{
		id: "session.delete",
		description: "Delete a saved session",
		cli: {
			path: ["session", "delete"],
			usage: "session delete <session> [--yes] [--session-dir <path>] [--mode text|json]",
			outputModes: ["text", "json"],
			dispatch: { kind: "delegate", handler: "session", prefix: ["session", "delete"] },
		},
	},
	{
		id: "session.name",
		description: "Set session display name",
		slash: { name: "name", argumentHint: "<name>" },
	},
	{
		id: "session.fork",
		description: "Create a new fork from a previous user message",
		slash: { name: "fork" },
	},
	{
		id: "session.clone",
		description: "Duplicate the current session at the current position",
		slash: { name: "clone" },
	},
	{
		id: "session.tree",
		description: "Navigate the session tree",
		slash: { name: "tree" },
	},
	{
		id: "session.new",
		description: "Start a new session",
		slash: { name: "new" },
	},
	{
		id: "config",
		description: "Configure optional resources and session settings",
		cli: {
			path: ["config"],
			usage: "config [-l] [--approve|--no-approve]",
			outputModes: ["interactive"],
			dispatch: { kind: "passthrough" },
		},
		slash: { name: "settings" },
	},
	{
		id: "resource",
		description: "Manage optional resource packages",
		cli: {
			path: ["resource"],
			usage: "resource <command>",
			outputModes: ["interactive", "text"],
		},
	},
	{
		id: "resource.install",
		description: "Install an optional resource package",
		cli: {
			path: ["resource", "install"],
			usage: "resource install <source> [-l] --accept-requirements [--approve|--no-approve]",
			outputModes: ["text"],
			dispatch: { kind: "legacy", prefix: ["install"] },
		},
	},
	{
		id: "resource.remove",
		description: "Remove an optional resource package",
		cli: {
			path: ["resource", "remove"],
			usage: "resource remove <source> [-l] [--approve|--no-approve]",
			outputModes: ["text"],
			dispatch: { kind: "legacy", prefix: ["remove"] },
		},
	},
	{
		id: "resource.uninstall",
		description: "Alias for resource remove",
		cli: {
			path: ["resource", "uninstall"],
			usage: "resource uninstall <source> [-l] [--approve|--no-approve]",
			outputModes: ["text"],
			dispatch: { kind: "legacy", prefix: ["uninstall"] },
		},
	},
	{
		id: "resource.update",
		description: "Update optional resources or model catalogs",
		cli: {
			path: ["resource", "update"],
			usage: "resource update [source] [--models] [--approve|--no-approve]",
			outputModes: ["text"],
			dispatch: { kind: "legacy", prefix: ["update"] },
		},
	},
	{
		id: "resource.list",
		description: "List configured optional resource packages",
		cli: {
			path: ["resource", "list"],
			usage: "resource list [-l] [--approve|--no-approve]",
			outputModes: ["text"],
			dispatch: { kind: "legacy", prefix: ["list"] },
		},
	},
	{
		id: "resource.config",
		description: "Configure optional resource packages",
		cli: {
			path: ["resource", "config"],
			usage: "resource config [-l] [--approve|--no-approve]",
			outputModes: ["interactive"],
			dispatch: { kind: "legacy", prefix: ["config"] },
		},
	},
	{
		id: "server",
		description: "Manage optional background coding sessions",
		cli: {
			path: ["server"],
			usage: "server <command>",
			outputModes: ["json", "rpc"],
		},
	},
	{
		id: "server.start",
		description: "Start a background coding session",
		cli: {
			path: ["server", "start"],
			usage: "server start [--cwd <path>] [--label <label>]",
			outputModes: ["json"],
			dispatch: { kind: "delegate", handler: "server", prefix: ["start"] },
		},
	},
	{
		id: "server.attach",
		description: "Attach an RPC stream to a background session",
		cli: {
			path: ["server", "attach"],
			usage: "server attach <instance-id>",
			outputModes: ["rpc"],
			dispatch: { kind: "delegate", handler: "server", prefix: ["attach"] },
		},
	},
	{
		id: "server.status",
		description: "Show background session status",
		cli: {
			path: ["server", "status"],
			usage: "server status <instance-id>",
			outputModes: ["json"],
			dispatch: { kind: "delegate", handler: "server", prefix: ["status"] },
		},
	},
	{
		id: "server.stop",
		description: "Stop a background coding session",
		cli: {
			path: ["server", "stop"],
			usage: "server stop <instance-id>",
			outputModes: ["json"],
			dispatch: { kind: "delegate", handler: "server", prefix: ["stop"] },
		},
	},
	{ id: "interactive.copy", description: "Copy last agent message to clipboard", slash: { name: "copy" } },
	{ id: "interactive.hotkeys", description: "Show all keyboard shortcuts", slash: { name: "hotkeys" } },
	{ id: "interactive.trust", description: "Save project trust decision", slash: { name: "trust" } },
	{ id: "interactive.compact", description: "Compact the session context", slash: { name: "compact" } },
	{
		id: "interactive.reload",
		description: "Reload keybindings, extensions, skills, prompts, themes, and context files",
		slash: { name: "reload" },
	},
	{ id: "interactive.quit", description: `Quit ${APP_NAME}`, slash: { name: "quit" } },
] as const;

export interface BuiltinCommandMetadata {
	name: string;
	description: string;
	argumentHint?: string;
}

const BUILTIN_SLASH_ORDER = [
	"settings",
	"model",
	"scoped-models",
	"export",
	"import",
	"copy",
	"name",
	"session",
	"hotkeys",
	"fork",
	"clone",
	"tree",
	"trust",
	"login",
	"logout",
	"new",
	"compact",
	"resume",
	"reload",
	"quit",
] as const;

export function getBuiltinSlashCommands(): readonly BuiltinCommandMetadata[] {
	const commands = COMMAND_MANIFEST.flatMap((command) => {
		if (command.slash === undefined) return [];
		return [
			{
				name: command.slash.name,
				description: command.description,
				...(command.slash.argumentHint === undefined ? {} : { argumentHint: command.slash.argumentHint }),
			},
		];
	});
	const order: ReadonlyMap<string, number> = new Map(BUILTIN_SLASH_ORDER.map((name, index) => [name, index]));
	return commands.sort(
		(left, right) =>
			(order.get(left.name) ?? Number.POSITIVE_INFINITY) - (order.get(right.name) ?? Number.POSITIVE_INFINITY),
	);
}

function commandAtPath(path: readonly string[]): CommandDefinition | undefined {
	return COMMAND_MANIFEST.find(
		(command) => command.cli !== undefined && command.cli.path.length === path.length && command.cli.path.every((part, index) => part === path[index]),
	);
}

function childCommands(path: readonly string[]): CommandDefinition[] {
	return COMMAND_MANIFEST.filter(
		(command) =>
			command.cli !== undefined &&
			command.cli.path.length === path.length + 1 &&
			path.every((part, index) => command.cli?.path[index] === part),
	);
}

function formatCommandLine(command: CommandDefinition): string {
	if (command.cli === undefined) return "";
	const suffix = command.cli.path.at(-1) ?? "";
	return `  ${suffix.padEnd(12)} ${command.description}`;
}

export function formatRootCommandHelp(): string {
	return COMMAND_MANIFEST.filter((command) => command.cli?.path.length === 1)
		.map(formatCommandLine)
		.join("\n");
}

type JsonCommandHelp = {
	schemaVersion: 1;
	command: {
		path: string;
		description: string;
		usage: string;
		outputModes: readonly CommandOutputMode[];
		subcommands: Array<{ name: string; description: string; outputModes: readonly CommandOutputMode[] }>;
	};
};

export function getJsonCommandHelp(path: readonly string[]): JsonCommandHelp | undefined {
	const command = commandAtPath(path);
	if (command?.cli === undefined) return undefined;
	return {
		schemaVersion: 1,
		command: {
			path: command.cli.path.join(" "),
			description: command.description,
			usage: `${APP_NAME} ${command.cli.usage}`,
			outputModes: command.cli.outputModes,
			subcommands: childCommands(path).flatMap((child) =>
				child.cli === undefined
					? []
					: [
							{
								name: child.cli.path.at(-1) ?? "",
								description: child.description,
								outputModes: child.cli.outputModes,
							},
						],
			),
		},
	};
}

export function formatCommandHelp(path: readonly string[], format: "text" | "json" = "text"): string | undefined {
	const help = getJsonCommandHelp(path);
	if (help === undefined) return undefined;
	if (format === "json") return JSON.stringify(help, null, 2);

	const children = childCommands(path);
	const commands = children.length === 0 ? "" : `\n\nCommands:\n${children.map(formatCommandLine).join("\n")}`;
	return `${APP_NAME} ${help.command.path} - ${help.command.description}\n\nUsage:\n  ${help.command.usage}${commands}\n\nOutput: ${help.command.outputModes.join(", ")}`;
}

export type CommandInvocation =
	| { kind: "passthrough"; args: string[] }
	| { kind: "delegate"; handler: "server" | "session"; args: string[] }
	| { kind: "help"; path: readonly string[]; format: "text" | "json" }
	| { kind: "error"; message: string };

function hasHelpFlag(args: readonly string[]): boolean {
	return args.includes("help") || args.includes("--help") || args.includes("-h");
}

function getHelpFormat(args: readonly string[]): "text" | "json" {
	return args.includes("--mode=json") || args.some((arg, index) => arg === "--mode" && args[index + 1] === "json")
		? "json"
		: "text";
}

export function resolveCommandInvocation(args: readonly string[]): CommandInvocation {
	const candidates = COMMAND_MANIFEST.filter(
		(command) => command.cli !== undefined && command.cli.path.every((part, index) => args[index] === part),
	).sort((left, right) => (right.cli?.path.length ?? 0) - (left.cli?.path.length ?? 0));
	const command = candidates[0];
	if (command?.cli === undefined) return { kind: "passthrough", args: [...args] };

	const remaining = args.slice(command.cli.path.length);
	if (hasHelpFlag(remaining) || (command.cli.dispatch === undefined && remaining.length === 0)) {
		return { kind: "help", path: command.cli.path, format: getHelpFormat(remaining) };
	}
	if (command.cli.dispatch?.kind === "legacy") {
		return { kind: "passthrough", args: [...command.cli.dispatch.prefix, ...remaining] };
	}
	if (command.cli.dispatch?.kind === "delegate") {
		return {
			kind: "delegate",
			handler: command.cli.dispatch.handler,
			args: [...command.cli.dispatch.prefix, ...remaining],
		};
	}
	if (command.cli.dispatch === undefined && remaining.length > 0) {
		const path = command.cli.path.join(" ");
		return { kind: "error", message: `Unknown command "${remaining[0]}" for "${path}"` };
	}
	return { kind: "passthrough", args: [...args] };
}
