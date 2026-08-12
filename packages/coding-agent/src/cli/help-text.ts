/**
 * CLI help text
 */

import chalk from "chalk";
import { APP_NAME, CONFIG_DIR_NAME, ENV_AGENT_DIR, ENV_SESSION_DIR } from "../config.ts";
import { formatRootCommandHelp } from "../core/command-manifest.ts";
import type { ExtensionFlag } from "../core/extensions/types.ts";

type HelpRow = readonly [label: string, description: string];

const COMMON_OPTIONS: readonly HelpRow[] = [
  ["--model <pattern>", "Select a model"],
  ["--provider <name>", "Select a provider"],
  ["--profile <name>", "Select a profile"],
  ["--thinking <level>", "Set thinking level"],
  ["--continue, -c", "Continue the last session"],
  ["--resume, -r", "Choose a session to resume"],
  ["--session <path|id>", "Open a specific session"],
  ["--no-session", "Do not save the session"],
  ["--print, -p", "Print a response and exit"],
  ["--mode <mode>", "Output: text, json, or rpc"],
  ["--tools, -t <tools>", "Allow selected tools only"],
  ["--no-tools, -nt", "Disable all tools"],
  ["--help, -h", "Show this help"],
  ["--version, -v", "Show the version"],
];

const OTHER_OPTIONS: readonly HelpRow[] = [
  ["--api-key <key>", "Use a provider API key for this run"],
  ["--system-prompt <text>", "Set the system prompt"],
  ["--append-system-prompt <text>", "Append to the system prompt"],
  ["--session-id <id>", "Use an exact session ID"],
  ["--fork <path|id>", "Start from an earlier session"],
  ["--session-dir <dir>", "Change the session directory"],
  ["--name, -n <name>", "Set the session name"],
  ["--exclude-tools, -xt <tools>", "Disable selected tools"],
  ["--no-builtin-tools, -nbt", "Disable built-in tools"],
  ["--extension, -e <path>", "Load an extension"],
  ["--no-extensions, -ne", "Disable extension discovery"],
  ["--skill <path>", "Load a skill"],
  ["--no-skills, -ns", "Disable skill discovery"],
  ["--prompt-template <path>", "Load a prompt template"],
  ["--no-prompt-templates, -np", "Disable prompt template discovery"],
  ["--theme <path>", "Load a theme"],
  ["--no-themes", "Disable theme discovery"],
  ["--no-context-files, -nc", "Ignore AGENTS.md and CLAUDE.md"],
  ["--export <file>", "Export a session to HTML"],
  ["--list-models [search]", "List available models"],
  ["--setup", "Run setup before starting"],
  ["--verbose", "Show verbose startup output"],
  ["--approve, -a", "Trust project-local files"],
  ["--no-approve, -na", "Ignore project-local files"],
  ["--offline", "Disable startup network operations"],
  ["--third-party-notices", "Print carried third-party notices"],
  ["--", "Treat remaining arguments as messages"],
];

const ENVIRONMENT: readonly HelpRow[] = [
  [ENV_AGENT_DIR, `Config directory (default: ~/${CONFIG_DIR_NAME})`],
  [ENV_SESSION_DIR, "Session directory (overridden by --session-dir)"],
  ["SYPI_PACKAGE_DIR", "Override the package directory"],
  ["SYPI_OFFLINE", "Disable startup network operations"],
  ["SYPI_DEBUG", "Enable interactive debug settings"],
  ["SYPI_PROFILE", "Save an interactive performance profile"],
  ["SYPI_TELEMETRY", "Override provider attribution headers"],
];

function formatRows(rows: readonly HelpRow[]): string {
  return rows.map(([label, description]) => `  ${label.padEnd(32)}${description}`).join("\n");
}

function formatExtensionFlags(extensionFlags: readonly ExtensionFlag[]): string {
  if (extensionFlags.length === 0) return "";
  const rows: HelpRow[] = extensionFlags.map(
    (flag): HelpRow => [
      `--${flag.name}${flag.type === "string" ? " <value>" : ""}`,
      flag.description ?? `Registered by ${flag.extensionPath}`,
    ],
  );
  return `\n\n${chalk.bold("Extension options:")}\n${formatRows(rows)}`;
}

export function formatHelp(extensionFlags: readonly ExtensionFlag[] = []): string {
  return `${chalk.bold(`${APP_NAME} - AI coding agent for your terminal`)}

${chalk.bold("Usage:")}
  ${APP_NAME} [options] [@files...] [messages...]
  ${APP_NAME} help [command]
  ${APP_NAME} <command> --help

${chalk.bold("Start a session:")}
  ${APP_NAME}                    Open an interactive session
  ${APP_NAME} "Review this code"  Start with a prompt
  ${APP_NAME} @file.md "Summarize" Include a file
  ${APP_NAME} -p "List TODOs"     Print once and exit

${chalk.bold("Commands:")}
${formatRootCommandHelp()}
  help         show command help

${chalk.bold("Common options:")}
${formatRows(COMMON_OPTIONS)}

${chalk.bold("Other options:")}
${formatRows(OTHER_OPTIONS)}

${chalk.bold("Environment:")}
${formatRows(ENVIRONMENT)}
  credentials                      use "${APP_NAME} auth login" or provider env vars${formatExtensionFlags(extensionFlags)}

Run "${APP_NAME} help <command>" for command-specific options.`;
}

export function printHelp(extensionFlags?: readonly ExtensionFlag[]): void {
  process.stdout.write(`${formatHelp(extensionFlags)}\n`);
}
