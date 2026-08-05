/**
 * CLI argument parsing and help display
 */

import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import chalk from "chalk";
import { APP_NAME, CONFIG_DIR_NAME, ENV_AGENT_DIR, ENV_SESSION_DIR } from "../config.ts";
import { formatRootCommandHelp } from "../core/command-manifest.ts";
import type { ExtensionFlag } from "../core/extensions/types.ts";

export type Mode = "text" | "json" | "rpc";

export interface Args {
  provider?: string;
  model?: string;
  profile?: string;
  apiKey?: string;
  systemPrompt?: string;
  appendSystemPrompt?: string[];
  thinking?: ThinkingLevel;
  continue?: boolean;
  resume?: boolean;
  /** Run or replay interactive setup before starting a session. */
  setup?: boolean;
  help?: boolean;
  version?: boolean;
  thirdPartyNotices?: boolean;
  mode?: Mode;
  name?: string;
  noSession?: boolean;
  session?: string;
  sessionId?: string;
  fork?: string;
  sessionDir?: string;
  tools?: string[];
  excludeTools?: string[];
  noTools?: boolean;
  noBuiltinTools?: boolean;
  extensions?: string[];
  noExtensions?: boolean;
  print?: boolean;
  export?: string;
  noSkills?: boolean;
  skills?: string[];
  promptTemplates?: string[];
  noPromptTemplates?: boolean;
  themes?: string[];
  noThemes?: boolean;
  noContextFiles?: boolean;
  listModels?: string | true;
  offline?: boolean;
  verbose?: boolean;
  projectTrustOverride?: boolean;
  messages: string[];
  fileArgs: string[];
  /** Unknown flags (potentially extension flags) - map of flag name to value */
  unknownFlags: Map<string, boolean | string>;
  diagnostics: Array<{ type: "warning" | "error"; message: string }>;
}

const VALID_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

const REQUIRED_VALUE_OPTIONS = [
  "--provider",
  "--model",
  "--profile",
  "--api-key",
  "--system-prompt",
  "--append-system-prompt",
  "--mode",
  "--name",
  "--session",
  "--session-id",
  "--fork",
  "--session-dir",
  "--models",
  "--tools",
  "--exclude-tools",
  "--thinking",
  "--export",
  "--extension",
  "--skill",
  "--prompt-template",
  "--theme",
] as const;

type RequiredValueOption = (typeof REQUIRED_VALUE_OPTIONS)[number];

const OPTION_VALUE_REQUIRED: ReadonlySet<string> = new Set(REQUIRED_VALUE_OPTIONS);

const KNOWN_OPTION_TOKENS = new Set([
  ...OPTION_VALUE_REQUIRED,
  "--help",
  "-h",
  "--version",
  "-v",
  "--third-party-notices",
  "--continue",
  "-c",
  "--resume",
  "-r",
  "--setup",
  "-n",
  "--no-session",
  "--no-tools",
  "-nt",
  "--no-builtin-tools",
  "-nbt",
  "-t",
  "-xt",
  "--print",
  "-p",
  "-e",
  "--no-extensions",
  "-ne",
  "--no-skills",
  "-ns",
  "--no-prompt-templates",
  "-np",
  "--no-themes",
  "--no-context-files",
  "-nc",
  "--list-models",
  "--verbose",
  "--approve",
  "-a",
  "--no-approve",
  "-na",
  "--offline",
]);

class NormalizedArguments extends Array<string> {
  readonly inlineValueIndexes = new Set<number>();
}

function normalizeLongOptionAssignments(args: readonly string[]): NormalizedArguments {
  const normalized = new NormalizedArguments();
  let positionalOnly = false;
  for (const arg of args) {
    if (positionalOnly) {
      normalized.push(arg);
      continue;
    }
    if (arg === "--") {
      positionalOnly = true;
      normalized.push(arg);
      continue;
    }
    const equalsIndex = arg.indexOf("=");
    const option = equalsIndex > 2 ? arg.slice(0, equalsIndex) : undefined;
    if (option !== undefined && OPTION_VALUE_REQUIRED.has(option)) {
      normalized.push(option);
      normalized.inlineValueIndexes.add(normalized.length);
      normalized.push(arg.slice(equalsIndex + 1));
      continue;
    }
    normalized.push(arg);
  }
  return normalized;
}

function readRequiredValue(
  args: NormalizedArguments,
  index: number,
  option: string,
  diagnostics: Args["diagnostics"],
): string | undefined {
  const valueIndex = index + 1;
  const value = args[valueIndex];
  const isFollowingOption =
    !args.inlineValueIndexes.has(valueIndex) &&
    (value === "--" ||
      (value !== undefined && (value.startsWith("--") || KNOWN_OPTION_TOKENS.has(value))));
  if (value === undefined || value.length === 0 || isFollowingOption) {
    diagnostics.push({ type: "error", message: `${option} requires a value` });
    return undefined;
  }
  return value;
}

function canonicalRequiredValueOption(option: string): RequiredValueOption | undefined {
  switch (option) {
    case "-n":
      return "--name";
    case "-t":
      return "--tools";
    case "-xt":
      return "--exclude-tools";
    case "-e":
      return "--extension";
    default:
      return REQUIRED_VALUE_OPTIONS.find((known) => known === option);
  }
}

function applyRequiredValue(result: Args, option: RequiredValueOption, value: string): void {
  switch (option) {
    case "--provider":
      result.provider = value;
      break;
    case "--model":
      result.model = value;
      break;
    case "--profile":
      result.profile = value;
      break;
    case "--api-key":
      result.apiKey = value;
      break;
    case "--system-prompt":
      result.systemPrompt = value;
      break;
    case "--append-system-prompt":
      result.appendSystemPrompt = [...(result.appendSystemPrompt ?? []), value];
      break;
    case "--mode":
      if (value === "text" || value === "json" || value === "rpc") {
        result.mode = value;
      } else {
        result.diagnostics.push({
          type: "error",
          message: `--mode must be one of text, json, rpc; received "${value}"`,
        });
      }
      break;
    case "--name":
      result.name = value;
      break;
    case "--session":
      result.session = value;
      break;
    case "--session-id":
      result.sessionId = value;
      break;
    case "--fork":
      result.fork = value;
      break;
    case "--session-dir":
      result.sessionDir = value;
      break;
    case "--models":
      result.diagnostics.push({
        type: "error",
        message: "--models was removed; use --model <provider/model> to select a model",
      });
      break;
    case "--tools":
      result.tools = value
        .split(",")
        .map((entry) => entry.trim())
        .filter((name) => name.length > 0);
      break;
    case "--exclude-tools":
      result.excludeTools = value
        .split(",")
        .map((entry) => entry.trim())
        .filter((name) => name.length > 0);
      break;
    case "--thinking":
      if (isValidThinkingLevel(value)) {
        result.thinking = value;
      } else {
        result.diagnostics.push({
          type: "error",
          message: `--thinking must be one of ${VALID_THINKING_LEVELS.join(", ")}; received "${value}"`,
        });
      }
      break;
    case "--export":
      result.export = value;
      break;
    case "--extension":
      result.extensions = [...(result.extensions ?? []), value];
      break;
    case "--skill":
      result.skills = [...(result.skills ?? []), value];
      break;
    case "--prompt-template":
      result.promptTemplates = [...(result.promptTemplates ?? []), value];
      break;
    case "--theme":
      result.themes = [...(result.themes ?? []), value];
      break;
  }
}

function appendConflictingFlagDiagnostics(result: Args, seen: ReadonlySet<string>): void {
  const sessionFlags = ["--session", "--continue", "--resume", "--fork"].filter((flag) =>
    seen.has(flag),
  );
  if (sessionFlags.length > 1) {
    result.diagnostics.push({
      type: "error",
      message: `${sessionFlags.join(", ")} cannot be combined`,
    });
  }

  const sessionIdConflicts = ["--session", "--continue", "--resume"].filter((flag) =>
    seen.has(flag),
  );
  if (seen.has("--session-id") && sessionIdConflicts.length > 0) {
    result.diagnostics.push({
      type: "error",
      message: `--session-id cannot be combined with ${sessionIdConflicts.join(", ")}`,
    });
  }

  const noSessionConflicts = ["--session", "--continue", "--resume", "--fork"].filter((flag) =>
    seen.has(flag),
  );
  if (seen.has("--no-session") && noSessionConflicts.length > 0) {
    result.diagnostics.push({
      type: "error",
      message: `--no-session cannot be combined with ${noSessionConflicts.join(", ")}`,
    });
  }

  if (seen.has("--approve") && seen.has("--no-approve")) {
    result.diagnostics.push({
      type: "error",
      message: "--approve cannot be combined with --no-approve",
    });
  }
}

export function isValidThinkingLevel(level: string): level is ThinkingLevel {
  return VALID_THINKING_LEVELS.includes(level as ThinkingLevel);
}

/** A repeat may not overwrite a captured value; the earlier token would be silently lost. */
function setUnknownFlag(result: Args, name: string, value: boolean | string): void {
  if (typeof result.unknownFlags.get(name) === "string") {
    result.diagnostics.push({ type: "error", message: `--${name} can only be used once` });
    return;
  }
  result.unknownFlags.set(name, value);
}

/**
 * parseArgs cannot see extension flag registrations, so an unknown flag
 * captures the following token as a tentative value. Once registered flag
 * types are known, tokens captured by boolean flags are messages.
 */
export function restoreBooleanExtensionFlagTokens(
  result: Args,
  extensionFlags: Iterable<ExtensionFlag>,
): void {
  const booleanFlags = new Set<string>();
  for (const flag of extensionFlags) {
    if (flag.type === "boolean") booleanFlags.add(flag.name);
  }
  for (const [name, value] of result.unknownFlags) {
    if (typeof value === "string" && booleanFlags.has(name)) {
      result.messages.push(value);
      result.unknownFlags.set(name, true);
    }
  }
}

export function parseArgs(args: string[]): Args {
  const normalizedArgs = normalizeLongOptionAssignments(args);
  const result: Args = {
    messages: [],
    fileArgs: [],
    unknownFlags: new Map(),
    diagnostics: [],
  };
  const seen = new Set<string>();
  let positionalOnly = false;

  for (let i = 0; i < normalizedArgs.length; i++) {
    const arg = normalizedArgs[i];
    if (arg === undefined) continue;

    if (positionalOnly) {
      result.messages.push(arg);
      continue;
    }
    if (arg === "--") {
      positionalOnly = true;
      continue;
    }
    const requiredOption = canonicalRequiredValueOption(arg);
    if (requiredOption !== undefined) {
      seen.add(requiredOption);
      const value = readRequiredValue(normalizedArgs, i, requiredOption, result.diagnostics);
      if (value !== undefined) {
        applyRequiredValue(result, requiredOption, value);
        i++;
      }
      continue;
    }

    if (arg === "--help" || arg === "-h") {
      seen.add("--help");
      result.help = true;
    } else if (arg === "--version" || arg === "-v") {
      seen.add("--version");
      result.version = true;
    } else if (arg === "--third-party-notices") {
      seen.add("--third-party-notices");
      result.thirdPartyNotices = true;
    } else if (arg === "--continue" || arg === "-c") {
      seen.add("--continue");
      result.continue = true;
    } else if (arg === "--resume" || arg === "-r") {
      seen.add("--resume");
      result.resume = true;
    } else if (arg === "--setup") {
      seen.add("--setup");
      result.setup = true;
    } else if (arg === "--no-session") {
      seen.add("--no-session");
      result.noSession = true;
    } else if (arg === "--no-tools" || arg === "-nt") {
      seen.add("--no-tools");
      result.noTools = true;
    } else if (arg === "--no-builtin-tools" || arg === "-nbt") {
      seen.add("--no-builtin-tools");
      result.noBuiltinTools = true;
    } else if (arg === "--print" || arg === "-p") {
      seen.add("--print");
      result.print = true;
      const next = normalizedArgs[i + 1];
      if (
        next !== undefined &&
        !next.startsWith("@") &&
        (!next.startsWith("-") || next.startsWith("---"))
      ) {
        result.messages.push(next);
        i++;
      }
    } else if (arg === "--no-extensions" || arg === "-ne") {
      seen.add("--no-extensions");
      result.noExtensions = true;
    } else if (arg === "--no-skills" || arg === "-ns") {
      seen.add("--no-skills");
      result.noSkills = true;
    } else if (arg === "--no-prompt-templates" || arg === "-np") {
      seen.add("--no-prompt-templates");
      result.noPromptTemplates = true;
    } else if (arg === "--no-themes") {
      seen.add("--no-themes");
      result.noThemes = true;
    } else if (arg === "--no-context-files" || arg === "-nc") {
      seen.add("--no-context-files");
      result.noContextFiles = true;
    } else if (arg === "--list-models") {
      seen.add("--list-models");
      // Check if next arg is a search pattern (not a flag or file arg)
      const next = normalizedArgs[i + 1];
      if (next !== undefined && !next.startsWith("-") && !next.startsWith("@")) {
        result.listModels = next;
        i++;
      } else {
        result.listModels = true;
      }
    } else if (arg === "--verbose") {
      seen.add("--verbose");
      result.verbose = true;
    } else if (arg === "--approve" || arg === "-a") {
      seen.add("--approve");
      result.projectTrustOverride = true;
    } else if (arg === "--no-approve" || arg === "-na") {
      seen.add("--no-approve");
      result.projectTrustOverride = false;
    } else if (arg === "--offline") {
      seen.add("--offline");
      result.offline = true;
    } else if (arg.startsWith("@")) {
      result.fileArgs.push(arg.slice(1)); // Remove @ prefix
    } else if (arg.startsWith("--")) {
      const eqIndex = arg.indexOf("=");
      if (eqIndex !== -1) {
        setUnknownFlag(result, arg.slice(2, eqIndex), arg.slice(eqIndex + 1));
      } else {
        const flagName = arg.slice(2);
        const next = normalizedArgs[i + 1];
        if (next !== undefined && !next.startsWith("-") && !next.startsWith("@")) {
          setUnknownFlag(result, flagName, next);
          i++;
        } else {
          setUnknownFlag(result, flagName, true);
        }
      }
    } else if (arg.startsWith("-") && !arg.startsWith("--")) {
      result.diagnostics.push({ type: "error", message: `Unknown option: ${arg}` });
    } else if (!arg.startsWith("-")) {
      result.messages.push(arg);
    }
  }

  appendConflictingFlagDiagnostics(result, seen);

  return result;
}

export function printHelp(extensionFlags?: ExtensionFlag[]): void {
  const extensionFlagsText =
    extensionFlags && extensionFlags.length > 0
      ? `\n${chalk.bold("Extension CLI Flags:")}\n${extensionFlags
          .map((flag) => {
            const value = flag.type === "string" ? " <value>" : "";
            const description = flag.description ?? `Registered by ${flag.extensionPath}`;
            return `  --${flag.name}${value}`.padEnd(30) + description;
          })
          .join("\n")}\n`
      : "";
  process.stdout
    .write(`${chalk.bold(APP_NAME)} - AI coding assistant with read, bash, edit, write tools

${chalk.bold("Usage:")}
  ${APP_NAME} [options] [@files...] [messages...]

${chalk.bold("Commands:")}
${formatRootCommandHelp()}
  ${APP_NAME} <command> --help          Show contextual command help

${chalk.bold("Options:")}
  --provider <name>              Provider name (default: google)
  --model <pattern>              Model pattern or ID (supports "provider/id" and optional ":<thinking>")
  --profile <name>               Select a bundled or saved profile before startup
  --api-key <key>                API key (defaults to env vars)
  --system-prompt <text>         System prompt (default: coding assistant prompt)
  --append-system-prompt <text>  Append text or file contents to the system prompt (can be used multiple times)
  --mode <mode>                  Output mode: text (default), json, or rpc
  --print, -p                    Non-interactive mode: process prompt and exit
  --continue, -c                 Continue previous session
  --resume, -r                   Select a session to resume
  --setup                        Run setup; completed setup asks before replaying choices
  --session <path|id>            Use specific session file or partial UUID
  --session-id <id>              Use exact project session ID, creating it if missing
  --fork <path|id>               Fork specific session file or partial UUID into a new session
  --session-dir <dir>            Directory for session storage and lookup
  --no-session                   Don't save session (ephemeral)
  --name, -n <name>              Set session display name
  --no-tools, -nt                Disable all tools by default (built-in and extension)
  --no-builtin-tools, -nbt       Disable built-in tools by default but keep extension/custom tools enabled
  --tools, -t <tools>            Comma-separated allowlist of tool names to enable
                                 Applies to built-in, extension, and custom tools
  --exclude-tools, -xt <tools>   Comma-separated denylist of tool names to disable
                                 Applies to built-in, extension, and custom tools
  --thinking <level>             Set thinking level: off, minimal, low, medium, high, xhigh, max
  --extension, -e <path>         Load an extension file (can be used multiple times)
  --no-extensions, -ne           Disable extension discovery (explicit -e paths still work)
  --skill <path>                 Load a skill file or directory (can be used multiple times)
  --no-skills, -ns               Disable skills discovery and loading
  --prompt-template <path>       Load a prompt template file or directory (can be used multiple times)
  --no-prompt-templates, -np     Disable prompt template discovery and loading
  --theme <path>                 Load a theme file or directory (can be used multiple times)
  --no-themes                    Disable theme discovery and loading
  --no-context-files, -nc        Disable AGENTS.md and CLAUDE.md discovery and loading
  --export <file>                Export session file to HTML and exit
  --list-models [search]         List available models (with optional fuzzy search)
  --verbose                      Force verbose startup (overrides quietStartup setting)
  --approve, -a                  Trust project-local files for this run
  --no-approve, -na              Ignore project-local files for this run
  --offline                      Disable startup network operations (same as SYPI_OFFLINE=1)
  --third-party-notices           Print third-party notices carried by this distribution
  --help, -h                     Show this help
  --version, -v                  Show version number
  --                             Treat every remaining argument as a literal message

Extensions can register additional flags (e.g., --plan from plan-mode extension).${extensionFlagsText}

${chalk.bold("Examples:")}
  # Print a provider API key for an external client
  ${APP_NAME} auth print-api-key --provider openai --model gpt-5.5

  # Print an OAuth bearer token for an external client (refreshes if expired)
  ${APP_NAME} auth print-bearer-token --provider openai-codex --model gpt-5.5

  # Interactive mode
  ${APP_NAME}

  # Interactive mode with initial prompt
  ${APP_NAME} "List all .ts files in src/"

  # Include files in initial message
  ${APP_NAME} @prompt.md @image.png "What color is the sky?"

  # Non-interactive mode (process and exit)
  ${APP_NAME} -p "List all .ts files in src/"

  # Multiple messages (interactive)
  ${APP_NAME} "Read package.json" "What dependencies do we have?"

  # Continue previous session
  ${APP_NAME} --continue "What did we discuss?"

  # Start a named session
  ${APP_NAME} --name "Refactor auth module"

  # Use different model
  ${APP_NAME} --provider openai --model gpt-4o-mini "Help me refactor this code"

  # Use model with provider prefix (no --provider needed)
  ${APP_NAME} --model openai/gpt-4o "Help me refactor this code"

  # Use model with thinking level shorthand
  ${APP_NAME} --model sonnet:high "Solve this complex problem"

  # Start with a specific thinking level
  ${APP_NAME} --thinking high "Solve this complex problem"

  # Read-only mode (no file modifications possible)
  ${APP_NAME} --tools read,grep,find,ls -p "Review the code in src/"

  # Disable one tool while keeping the rest available
  ${APP_NAME} --exclude-tools ask_question

  # Export a session file to HTML
  ${APP_NAME} --export ~/${CONFIG_DIR_NAME}/agent/sessions/--path--/session.jsonl
  ${APP_NAME} --export session.jsonl output.html

${chalk.bold("Environment Variables:")}
  ANTHROPIC_AUTH_TOKEN             - Anthropic bearer auth token
  ANTHROPIC_API_KEY                - Anthropic Claude API key
  ANT_LING_API_KEY                 - Ant Ling API key
  OPENAI_API_KEY                   - OpenAI GPT API key
  AZURE_OPENAI_API_KEY             - Azure OpenAI API key
  AZURE_OPENAI_BASE_URL            - Azure OpenAI/Cognitive Services base URL (e.g. https://{resource}.openai.azure.com)
  AZURE_OPENAI_RESOURCE_NAME       - Azure OpenAI resource name (alternative to base URL)
  AZURE_OPENAI_API_VERSION         - Azure OpenAI API version (default: v1)
  AZURE_OPENAI_DEPLOYMENT_NAME_MAP - Azure OpenAI model=deployment map (comma-separated)
  DEEPSEEK_API_KEY                 - DeepSeek API key
  NVIDIA_API_KEY                   - NVIDIA NIM API key
  GEMINI_API_KEY                   - Google Gemini API key
  GROQ_API_KEY                     - Groq API key
  CEREBRAS_API_KEY                 - Cerebras API key
  XAI_API_KEY                      - xAI Grok API key
  FIREWORKS_API_KEY                - Fireworks API key
  TOGETHER_API_KEY                 - Together AI API key
  OPENROUTER_API_KEY               - OpenRouter API key
  AI_GATEWAY_API_KEY               - Vercel AI Gateway API key
  ZAI_API_KEY                      - ZAI Coding Plan API key (Global)
  ZAI_CODING_CN_API_KEY            - ZAI Coding Plan API key (China)
  MISTRAL_API_KEY                  - Mistral API key
  MINIMAX_API_KEY                  - MiniMax API key
  MOONSHOT_API_KEY                 - Moonshot AI API key
  OPENCODE_API_KEY                 - OpenCode Zen/OpenCode Go API key
  KIMI_API_KEY                     - Kimi For Coding API key
  CLOUDFLARE_API_KEY               - Cloudflare API token (Workers AI and AI Gateway)
  CLOUDFLARE_ACCOUNT_ID            - Cloudflare account id (required for both)
  CLOUDFLARE_GATEWAY_ID            - Cloudflare AI Gateway slug (required for AI Gateway)
  QWEN_TOKEN_PLAN_API_KEY          - Qwen Token Plan API key (international region)
  QWEN_TOKEN_PLAN_CN_API_KEY       - Qwen Token Plan API key (China region)
  XIAOMI_API_KEY                   - Xiaomi MiMo API key (api.xiaomimimo.com billing)
  XIAOMI_TOKEN_PLAN_CN_API_KEY     - Xiaomi MiMo Token Plan API key (China region)
  XIAOMI_TOKEN_PLAN_AMS_API_KEY    - Xiaomi MiMo Token Plan API key (Amsterdam region)
  XIAOMI_TOKEN_PLAN_SGP_API_KEY    - Xiaomi MiMo Token Plan API key (Singapore region)
  AWS_PROFILE                      - AWS profile for Amazon Bedrock
  AWS_ACCESS_KEY_ID                - AWS access key for Amazon Bedrock
  AWS_SECRET_ACCESS_KEY            - AWS secret key for Amazon Bedrock
  AWS_BEARER_TOKEN_BEDROCK         - Bedrock API key (bearer token)
  AWS_REGION                       - AWS region for Amazon Bedrock (e.g., us-east-1)
  ${ENV_AGENT_DIR.padEnd(32)} - Config directory (default: ~/${CONFIG_DIR_NAME}/agent)
  ${ENV_SESSION_DIR.padEnd(32)} - Session storage directory (overridden by --session-dir)
  SYPI_PACKAGE_DIR                 - Override package directory (for Nix/Guix store paths)
  SYPI_OFFLINE                     - Disable startup network operations when set to 1/true/yes
  SYPI_TELEMETRY                   - Override provider attribution headers when set to 1/true/yes or 0/false/no
${chalk.bold("Built-in Tool Names:")}
  read   - Read file contents
  bash   - Execute bash commands
  edit   - Edit files with find/replace
  write  - Write files (creates/overwrites)
  grep   - Search file contents (read-only, off by default)
  find   - Find files by glob pattern (read-only, off by default)
  ls     - List directory contents (read-only, off by default)
`);
}
