import { APP_NAME } from "../config.ts";

export type CommandOutputMode = "text" | "json" | "rpc" | "interactive";

type CommandDispatch =
  | { kind: "passthrough" }
  | { kind: "legacy"; prefix: readonly string[] }
  | { kind: "delegate"; handler: "server" | "session" | "mcp"; prefix: readonly string[] };

interface CliCommandMetadata {
  path: readonly [string, ...string[]];
  usage: string;
  outputModes: readonly CommandOutputMode[];
  dispatch?: CommandDispatch;
}

interface SlashCommandAliasMetadata {
  name: string;
  /** Route only the bare spelling; arguments continue to the legacy fast path. */
  bare?: boolean;
  /** Optional Settings route appended after the canonical command. */
  route?: string;
}

interface SlashCommandMetadata {
  name: string;
  aliases?: readonly (string | SlashCommandAliasMetadata)[];
  argumentHint?: string;
  hiddenFromAutocomplete?: boolean;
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
    description: "run a coding task",
    cli: {
      path: ["run"],
      usage:
        "run --prompt <text> [--cwd <path>] [--file <path>...] [--model <model>] [--tool <name>...] [--session-id <id>] [--mode text|json]",
      outputModes: ["text", "json"],
      dispatch: { kind: "legacy", prefix: [] },
    },
  },
  {
    id: "setup",
    description: `set up ${APP_NAME}`,
    cli: {
      path: ["setup"],
      usage: "setup",
      outputModes: ["interactive"],
      dispatch: { kind: "legacy", prefix: ["--setup"] },
    },
  },
  {
    id: "models",
    description: "find a model",
    cli: {
      path: ["models"],
      usage: "models [search] [--provider <provider>] [--mode text|json]",
      outputModes: ["text", "json"],
      dispatch: { kind: "legacy", prefix: ["--list-models"] },
    },
  },
  {
    id: "models.list",
    description: "list models",
    cli: {
      path: ["models", "list"],
      usage: "models list [search] [--provider <provider>] [--mode text|json]",
      outputModes: ["text", "json"],
      dispatch: { kind: "legacy", prefix: ["--list-models"] },
    },
  },
  {
    id: "models.select",
    description: "choose a model",
    slash: { name: "model", aliases: ["models"], argumentHint: "<provider/model>" },
  },
  {
    id: "auth",
    description: "manage sign-ins",
    cli: {
      path: ["auth"],
      usage: "auth <command>",
      outputModes: ["text", "json"],
      dispatch: { kind: "passthrough" },
    },
  },
  {
    id: "auth.print-api-key",
    description: "show API key",
    cli: {
      path: ["auth", "print-api-key"],
      usage: "auth print-api-key --model <model> [--provider <provider>]",
      outputModes: ["text"],
      dispatch: { kind: "passthrough" },
    },
  },
  {
    id: "auth.print-bearer-token",
    description: "show sign-in token",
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
    description: "sign in",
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
    description: "list sign-ins",
    cli: {
      path: ["auth", "list"],
      usage: "auth list [--mode text|json]",
      outputModes: ["text", "json"],
      dispatch: { kind: "passthrough" },
    },
  },
  {
    id: "auth.logout",
    description: "sign out",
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
    description: "manage sessions",
    cli: {
      path: ["session"],
      usage: "session <command>",
      outputModes: ["interactive", "text", "json"],
    },
    slash: { name: "session" },
  },
  {
    id: "session.continue",
    description: "continue last session",
    cli: {
      path: ["session", "continue"],
      usage: "session continue [messages...]",
      outputModes: ["interactive", "text", "json", "rpc"],
      dispatch: { kind: "legacy", prefix: ["--continue"] },
    },
  },
  {
    id: "session.resume",
    description: "open another session",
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
    description: "save a session file",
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
    description: "open a session file",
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
    description: "list sessions",
    cli: {
      path: ["session", "list"],
      usage: "session list [--all] [--session-dir <path>] [--mode text|json]",
      outputModes: ["text", "json"],
      dispatch: { kind: "delegate", handler: "session", prefix: ["session", "list"] },
    },
  },
  {
    id: "session.show",
    description: "show session details",
    cli: {
      path: ["session", "show"],
      usage: "session show <session> [--session-dir <path>] [--mode text|json]",
      outputModes: ["text", "json"],
      dispatch: { kind: "delegate", handler: "session", prefix: ["session", "show"] },
    },
  },
  {
    id: "session.delete",
    description: "delete a session",
    cli: {
      path: ["session", "delete"],
      usage: "session delete <session> [--yes] [--session-dir <path>] [--mode text|json]",
      outputModes: ["text", "json"],
      dispatch: { kind: "delegate", handler: "session", prefix: ["session", "delete"] },
    },
  },
  {
    id: "session.name",
    description: "name this session",
    slash: { name: "name", argumentHint: "<name>" },
  },
  {
    id: "session.fork",
    description: "start from an earlier message",
    slash: { name: "fork", aliases: ["clone"] },
  },
  {
    id: "session.tree",
    description: "browse session branches",
    slash: { name: "tree" },
  },
  {
    id: "session.new",
    description: "start a new session",
    slash: { name: "new" },
  },
  {
    id: "config",
    description: "change settings",
    cli: {
      path: ["config"],
      usage: "config [-l] [--approve|--no-approve]",
      outputModes: ["interactive"],
      dispatch: { kind: "passthrough" },
    },
    // Compatibility routes preserve muscle memory without spending palette rows.
    slash: {
      name: "settings",
      aliases: [
        { name: "config", bare: true },
        { name: "profile", bare: true, route: "profiles" },
        { name: "theme", bare: true, route: "appearance/theme" },
        { name: "presentation", bare: true, route: "appearance/presentation" },
        { name: "provider", bare: true, route: "models" },
      ],
    },
  },
  {
    id: "release-notes",
    description: "show release notes",
    slash: { name: "changelog" },
  },
  {
    id: "presentation",
    description: "choose terminal presentation",
    cli: {
      path: ["presentation"],
      usage: "presentation",
      outputModes: ["interactive"],
      dispatch: { kind: "legacy", prefix: ["--presentation"] },
    },
  },
  {
    id: "resource",
    description: "manage add-ons",
    cli: {
      path: ["resource"],
      usage: "resource <command>",
      outputModes: ["interactive", "text"],
    },
  },
  {
    id: "resource.install",
    description: "add an add-on",
    cli: {
      path: ["resource", "install"],
      usage: "resource install <source> [-l] --accept-requirements [--approve|--no-approve]",
      outputModes: ["text"],
      dispatch: { kind: "legacy", prefix: ["install"] },
    },
  },
  {
    id: "resource.remove",
    description: "remove an add-on",
    cli: {
      path: ["resource", "remove"],
      usage: "resource remove <source> [-l] [--approve|--no-approve]",
      outputModes: ["text"],
      dispatch: { kind: "legacy", prefix: ["remove"] },
    },
  },
  {
    id: "resource.uninstall",
    description: "remove an add-on",
    cli: {
      path: ["resource", "uninstall"],
      usage: "resource uninstall <source> [-l] [--approve|--no-approve]",
      outputModes: ["text"],
      dispatch: { kind: "legacy", prefix: ["uninstall"] },
    },
  },
  {
    id: "resource.update",
    description: "update add-ons",
    cli: {
      path: ["resource", "update"],
      usage: "resource update [source] [--models] [--approve|--no-approve]",
      outputModes: ["text"],
      dispatch: { kind: "legacy", prefix: ["update"] },
    },
  },
  {
    id: "resource.list",
    description: "list add-ons",
    cli: {
      path: ["resource", "list"],
      usage: "resource list [-l] [--approve|--no-approve]",
      outputModes: ["text"],
      dispatch: { kind: "legacy", prefix: ["list"] },
    },
  },
  {
    id: "resource.config",
    description: "change add-on settings",
    cli: {
      path: ["resource", "config"],
      usage: "resource config [-l] [--approve|--no-approve]",
      outputModes: ["interactive"],
      dispatch: { kind: "legacy", prefix: ["config"] },
    },
  },
  {
    id: "server",
    description: "manage background sessions",
    cli: {
      path: ["server"],
      usage: "server <command>",
      outputModes: ["json", "rpc"],
    },
  },
  {
    id: "server.start",
    description: "start background session",
    cli: {
      path: ["server", "start"],
      usage: "server start [--cwd <path>] [--label <label>]",
      outputModes: ["json"],
      dispatch: { kind: "delegate", handler: "server", prefix: ["start"] },
    },
  },
  {
    id: "server.attach",
    description: "connect to background session",
    cli: {
      path: ["server", "attach"],
      usage: "server attach <instance-id>",
      outputModes: ["rpc"],
      dispatch: { kind: "delegate", handler: "server", prefix: ["attach"] },
    },
  },
  {
    id: "server.status",
    description: "show background session",
    cli: {
      path: ["server", "status"],
      usage: "server status <instance-id>",
      outputModes: ["json"],
      dispatch: { kind: "delegate", handler: "server", prefix: ["status"] },
    },
  },
  {
    id: "server.stop",
    description: "stop background session",
    cli: {
      path: ["server", "stop"],
      usage: "server stop <instance-id>",
      outputModes: ["json"],
      dispatch: { kind: "delegate", handler: "server", prefix: ["stop"] },
    },
  },
  {
    id: "mcp-serve",
    description: `serve ${APP_NAME} via stdio MCP`,
    cli: {
      path: ["mcp-serve"],
      usage: "mcp-serve [--cwd <path>]",
      outputModes: ["rpc"],
      dispatch: { kind: "delegate", handler: "mcp", prefix: [] },
    },
  },
  {
    id: "review",
    description: "review a branch diff",
    slash: { name: "review", argumentHint: "[<base> against <compare>] [ticket:<KEY>]" },
  },
  {
    id: "effort",
    description: "set the thinking level",
    slash: { name: "effort", argumentHint: "[<level>]" },
  },
  {
    id: "interactive.trust",
    description: "choose project trust",
    slash: { name: "trust" },
  },
  { id: "interactive.compact", description: "shorten this chat", slash: { name: "compact" } },
  {
    id: "interactive.reload",
    description: "reload app additions",
    slash: { name: "reload" },
  },
  {
    id: "interactive.debug",
    description: "write debug log",
    slash: { name: "debug", hiddenFromAutocomplete: true },
  },
  {
    id: "interactive.exit",
    description: `exit ${APP_NAME}`,
    slash: { name: "exit", aliases: ["quit"] },
  },
] as const;

export interface BuiltinCommandMetadata {
  name: string;
  description: string;
  argumentHint?: string;
}

const BUILTIN_SLASH_ORDER = [
  "settings",
  "model",
  "export",
  "import",
  "name",
  "session",
  "fork",
  "tree",
  "trust",
  "login",
  "logout",
  "new",
  "compact",
  "resume",
  "reload",
  "exit",
] as const;

export interface BuiltinCommandAlias {
  name: string;
  canonicalName: string;
  bare?: boolean;
  route?: string;
}

export function getBuiltinSlashCommandAliases(): readonly BuiltinCommandAlias[] {
  const canonicalNames = new Set<string>();
  for (const command of COMMAND_MANIFEST) {
    if (command.slash === undefined) continue;
    if (canonicalNames.has(command.slash.name)) {
      throw new Error(`Duplicate built-in slash command: /${command.slash.name}`);
    }
    canonicalNames.add(command.slash.name);
  }

  const aliasNames = new Set<string>();
  const aliases: BuiltinCommandAlias[] = [];
  for (const command of COMMAND_MANIFEST) {
    if (command.slash === undefined) continue;
    for (const entry of command.slash.aliases ?? []) {
      const alias = typeof entry === "string" ? { name: entry } : entry;
      if (canonicalNames.has(alias.name)) {
        throw new Error(`Built-in slash alias /${alias.name} conflicts with a canonical command`);
      }
      if (aliasNames.has(alias.name)) {
        throw new Error(`Duplicate built-in slash alias: /${alias.name}`);
      }
      aliasNames.add(alias.name);
      aliases.push({
        name: alias.name,
        canonicalName: command.slash.name,
        ...(alias.bare === true ? { bare: true } : {}),
        ...(alias.route === undefined ? {} : { route: alias.route }),
      });
    }
  }
  return aliases;
}

export function getBuiltinSlashCommands(): readonly BuiltinCommandMetadata[] {
  const commands = COMMAND_MANIFEST.flatMap((command) => {
    if (command.slash === undefined || command.slash.hiddenFromAutocomplete === true) return [];
    return [
      {
        name: command.slash.name,
        description: command.description,
        ...(command.slash.argumentHint === undefined
          ? {}
          : { argumentHint: command.slash.argumentHint }),
      },
    ];
  });
  const order: ReadonlyMap<string, number> = new Map(
    BUILTIN_SLASH_ORDER.map((name, index) => [name, index]),
  );
  return commands.toSorted(
    (left, right) =>
      (order.get(left.name) ?? Number.POSITIVE_INFINITY) -
      (order.get(right.name) ?? Number.POSITIVE_INFINITY),
  );
}

/** Built-in slash names accepted by the command guard, including hidden commands. */
export function getBuiltinSlashCommandNames(): readonly string[] {
  return COMMAND_MANIFEST.flatMap((command) =>
    command.slash === undefined ? [] : [command.slash.name],
  );
}

function commandAtPath(path: readonly string[]): CommandDefinition | undefined {
  return COMMAND_MANIFEST.find(
    (command) =>
      command.cli !== undefined &&
      command.cli.path.length === path.length &&
      command.cli.path.every((part, index) => part === path[index]),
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
    subcommands: Array<{
      name: string;
      description: string;
      outputModes: readonly CommandOutputMode[];
    }>;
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

export function formatCommandHelp(
  path: readonly string[],
  format: "text" | "json" = "text",
): string | undefined {
  const help = getJsonCommandHelp(path);
  if (help === undefined) return undefined;
  if (format === "json") return JSON.stringify(help, null, 2);

  const children = childCommands(path);
  const commands =
    children.length === 0 ? "" : `\n\nCommands:\n${children.map(formatCommandLine).join("\n")}`;
  return `${APP_NAME} ${help.command.path} - ${help.command.description}\n\nUsage:\n  ${help.command.usage}${commands}\n\nOutput: ${help.command.outputModes.join(", ")}`;
}

export type CommandInvocation =
  | { kind: "passthrough"; args: string[] }
  | { kind: "delegate"; handler: "server" | "session" | "mcp"; args: string[] }
  | { kind: "help"; path: readonly string[]; format: "text" | "json" }
  | { kind: "error"; message: string };

function hasHelpFlag(args: readonly string[]): boolean {
  return args.includes("help") || args.includes("--help") || args.includes("-h");
}

function getHelpFormat(args: readonly string[]): "text" | "json" {
  return args.includes("--mode=json") ||
    args.some((arg, index) => arg === "--mode" && args[index + 1] === "json")
    ? "json"
    : "text";
}

export function resolveCommandInvocation(args: readonly string[]): CommandInvocation {
  const candidates = COMMAND_MANIFEST.filter(
    (command) =>
      command.cli !== undefined && command.cli.path.every((part, index) => args[index] === part),
  ).toSorted((left, right) => (right.cli?.path.length ?? 0) - (left.cli?.path.length ?? 0));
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
    return { kind: "error", message: `unknown command "${remaining[0]}" for "${path}"` };
  }
  return { kind: "passthrough", args: [...args] };
}
