/**
 * Resolve configuration values that may be shell commands, environment variables, or literals.
 * Used by auth-storage.ts and model-registry.ts.
 */

import { execSync, spawnSync } from "node:child_process";
import { getShellConfig } from "../utils/shell.ts";

// Cache for successful shell command results (persists for process lifetime).
// Failures throw and are never cached, so a broken command is retried and
// stays distinguishable from a genuinely absent value.
const commandResultCache = new Map<string, string | undefined>();
const ENV_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENV_VAR_NAME_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]*/;

/** A configured shell command could not run or exited non-zero. */
export class ConfigValueCommandError extends Error {
  override readonly name = "ConfigValueCommandError";
}

function commandFailure(
  command: string,
  status: number | null | undefined,
  stderr: string | null | undefined,
  error?: unknown,
): ConfigValueCommandError {
  const detail = stderr?.trim() || (error instanceof Error ? error.message : "");
  const exit = typeof status === "number" ? ` (exit ${status})` : "";
  return new ConfigValueCommandError(
    `Config value command failed${exit}: ${command}${detail ? `\n${detail}` : ""}`,
    ...(error === undefined ? [] : [{ cause: error }]),
  );
}

type TemplatePart = { type: "literal"; value: string } | { type: "env"; name: string };

type ConfigValueReference =
  | { type: "command"; config: string }
  | { type: "template"; parts: TemplatePart[] };

function appendLiteral(parts: TemplatePart[], value: string): void {
  if (!value) return;
  const previousPart = parts[parts.length - 1];
  if (previousPart?.type === "literal") {
    previousPart.value += value;
    return;
  }
  parts.push({ type: "literal", value });
}

function parseConfigValueTemplate(config: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let index = 0;

  while (index < config.length) {
    const dollarIndex = config.indexOf("$", index);
    if (dollarIndex < 0) {
      appendLiteral(parts, config.slice(index));
      break;
    }

    appendLiteral(parts, config.slice(index, dollarIndex));
    const nextChar = config[dollarIndex + 1];

    if (nextChar === "$" || nextChar === "!") {
      appendLiteral(parts, nextChar);
      index = dollarIndex + 2;
      continue;
    }

    if (nextChar === "{") {
      const endIndex = config.indexOf("}", dollarIndex + 2);
      if (endIndex < 0) {
        appendLiteral(parts, "$");
        index = dollarIndex + 1;
        continue;
      }

      const name = config.slice(dollarIndex + 2, endIndex);
      if (ENV_VAR_NAME_RE.test(name)) {
        parts.push({ type: "env", name });
      } else {
        appendLiteral(parts, config.slice(dollarIndex, endIndex + 1));
      }
      index = endIndex + 1;
      continue;
    }

    const match = config.slice(dollarIndex + 1).match(ENV_VAR_NAME_PREFIX_RE);
    if (match) {
      parts.push({ type: "env", name: match[0] });
      index = dollarIndex + 1 + match[0].length;
      continue;
    }

    appendLiteral(parts, "$");
    index = dollarIndex + 1;
  }

  return parts;
}

function parseConfigValueReference(config: string): ConfigValueReference {
  if (config.startsWith("!")) {
    return { type: "command", config };
  }

  return { type: "template", parts: parseConfigValueTemplate(config) };
}

function resolveEnvConfigValue(name: string, env?: Record<string, string>): string | undefined {
  return env?.[name] || process.env[name] || undefined;
}

function getTemplateEnvVarNames(parts: TemplatePart[]): string[] {
  const names: string[] = [];
  for (const part of parts) {
    if (part.type !== "env" || names.includes(part.name)) continue;
    names.push(part.name);
  }
  return names;
}

function resolveTemplate(parts: TemplatePart[], env?: Record<string, string>): string | undefined {
  let resolved = "";
  for (const part of parts) {
    if (part.type === "literal") {
      resolved += part.value;
      continue;
    }
    const envValue = resolveEnvConfigValue(part.name, env);
    if (envValue === undefined) return undefined;
    resolved += envValue;
  }
  return resolved;
}

export function getConfigValueEnvVarName(config: string): string | undefined {
  const reference = parseConfigValueReference(config);
  if (reference.type !== "template") return undefined;
  return reference.parts.length === 1 && reference.parts[0]?.type === "env"
    ? reference.parts[0].name
    : undefined;
}

export function getConfigValueEnvVarNames(config: string): string[] {
  const reference = parseConfigValueReference(config);
  return reference.type === "template" ? getTemplateEnvVarNames(reference.parts) : [];
}

export function getMissingConfigValueEnvVarNames(
  config: string,
  env?: Record<string, string>,
): string[] {
  return getConfigValueEnvVarNames(config).filter(
    (name) => resolveEnvConfigValue(name, env) === undefined,
  );
}

export function isCommandConfigValue(config: string): boolean {
  return parseConfigValueReference(config).type === "command";
}

export function isConfigValueConfigured(config: string, env?: Record<string, string>): boolean {
  return getMissingConfigValueEnvVarNames(config, env).length === 0;
}

/**
 * Resolve a config value (API key, header value, etc.) to an actual value.
 * - If starts with "!", executes the rest as a shell command and uses stdout (cached)
 * - A command that cannot run or exits non-zero throws ConfigValueCommandError with its
 *   stderr; only a successful command with empty stdout resolves to undefined (absent)
 * - Interpolates "$ENV_VAR" or "${ENV_VAR}" references with the named environment variable
 * - In non-command values, "$$" escapes a literal "$" and "$!" escapes a literal "!"
 * - Otherwise treats the value as a literal
 */
export function resolveConfigValue(
  config: string,
  env?: Record<string, string>,
): string | undefined {
  const reference = parseConfigValueReference(config);
  if (reference.type === "command") {
    return executeCommand(reference.config);
  }
  return resolveTemplate(reference.parts, env);
}

function executeWithConfiguredShell(command: string): {
  executed: boolean;
  value: string | undefined;
} {
  try {
    const { shell, args, commandTransport } = getShellConfig();
    const commandFromStdin = commandTransport === "stdin";
    const result = spawnSync(shell, commandFromStdin ? args : [...args, command], {
      encoding: "utf-8",
      input: commandFromStdin ? command : undefined,
      timeout: 10000,
      stdio: [commandFromStdin ? "pipe" : "ignore", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
    });

    if (result.error) {
      const error = result.error as NodeJS.ErrnoException;
      if (error.code === "ENOENT") {
        return { executed: false, value: undefined };
      }
      throw commandFailure(command, result.status, result.stderr, error);
    }

    if (result.status !== 0) {
      throw commandFailure(command, result.status, result.stderr);
    }

    const value = (result.stdout ?? "").trim();
    return { executed: true, value: value || undefined };
  } catch (error) {
    if (error instanceof ConfigValueCommandError) throw error;
    return { executed: false, value: undefined };
  }
}

function executeWithDefaultShell(command: string): string | undefined {
  try {
    const output = execSync(command, {
      encoding: "utf-8",
      timeout: 10000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return output.trim() || undefined;
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { status?: number | null; stderr?: string };
    throw commandFailure(command, failure.status, failure.stderr, error);
  }
}

function executeCommandUncached(commandConfig: string): string | undefined {
  const command = commandConfig.slice(1);
  return process.platform === "win32"
    ? (() => {
        const configuredResult = executeWithConfiguredShell(command);
        return configuredResult.executed
          ? configuredResult.value
          : executeWithDefaultShell(command);
      })()
    : executeWithDefaultShell(command);
}

function executeCommand(commandConfig: string): string | undefined {
  if (commandResultCache.has(commandConfig)) {
    return commandResultCache.get(commandConfig);
  }

  const result = executeCommandUncached(commandConfig);
  commandResultCache.set(commandConfig, result);
  return result;
}

/**
 * Resolve all header values using the same resolution logic as API keys.
 */
export function resolveConfigValueUncached(
  config: string,
  env?: Record<string, string>,
): string | undefined {
  const reference = parseConfigValueReference(config);
  if (reference.type === "command") {
    return executeCommandUncached(reference.config);
  }
  return resolveTemplate(reference.parts, env);
}

export function resolveConfigValueOrThrow(
  config: string,
  description: string,
  env?: Record<string, string>,
): string {
  let resolvedValue: string | undefined;
  try {
    resolvedValue = resolveConfigValueUncached(config, env);
  } catch (error) {
    if (error instanceof ConfigValueCommandError) {
      throw new Error(`Failed to resolve ${description}: ${error.message}`, { cause: error });
    }
    throw error;
  }
  if (resolvedValue !== undefined) {
    return resolvedValue;
  }

  const reference = parseConfigValueReference(config);
  if (reference.type === "command") {
    throw new Error(
      `Failed to resolve ${description} from shell command: ${reference.config.slice(1)}`,
    );
  }

  if (reference.type === "template") {
    const missingEnvVars = getMissingConfigValueEnvVarNames(config, env);
    if (missingEnvVars.length === 1) {
      throw new Error(
        `Failed to resolve ${description} from environment variable: ${missingEnvVars[0]}`,
      );
    }
    if (missingEnvVars.length > 1) {
      throw new Error(
        `Failed to resolve ${description} from environment variables: ${missingEnvVars.join(", ")}`,
      );
    }
  }

  throw new Error(`Failed to resolve ${description}`);
}

/**
 * Resolve all header values using the same resolution logic as API keys.
 */
export function resolveHeaders(
  headers: Record<string, string> | undefined,
  env?: Record<string, string>,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const resolved: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    const resolvedValue = resolveConfigValue(value, env);
    if (resolvedValue) {
      resolved[key] = resolvedValue;
    }
  }
  return Object.keys(resolved).length > 0 ? resolved : undefined;
}

export function resolveHeadersOrThrow(
  headers: Record<string, string> | undefined,
  description: string,
  env?: Record<string, string>,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const resolved: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    resolved[key] = resolveConfigValueOrThrow(value, `${description} header "${key}"`, env);
  }
  return Object.keys(resolved).length > 0 ? resolved : undefined;
}

/** Clear the config value command cache. Exported for testing. */
export function clearConfigValueCache(): void {
  commandResultCache.clear();
}
