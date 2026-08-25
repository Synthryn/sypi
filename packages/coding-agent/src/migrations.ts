/**
 * One-time migrations that run on startup.
 */

import chalk from "chalk";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_DIR_NAME, getAgentDir, getBinDir } from "./config.ts";
import { migrateEffortFromModels } from "./core/effort.ts";
import { migrateKeybindingsConfig } from "./core/keybindings.ts";

const EXTENSIONS_GUIDANCE_URL =
  "https://github.com/Synthryn/sypi/blob/master/site/docs/reference/authoring-extensions.md";

/** User-facing guidance after a legacy extension-directory warning. */
export function formatExtensionMigrationGuidance(): readonly string[] {
  return [
    "Move your extensions to the extensions/ directory.",
    `Extension guide: ${EXTENSIONS_GUIDANCE_URL}`,
  ];
}

/** A legacy-state migration must identify its source instead of silently skipping it. */
export class MigrationError extends Error {
  readonly code = "migration" as const;
  readonly path: string;

  constructor(path: string, message: string, cause?: unknown) {
    super(`sypi-migration: ${message}: ${path}`, cause === undefined ? undefined : { cause });
    this.name = "MigrationError";
    this.path = path;
  }
}

function isMissingError(error: unknown): boolean {
  return errorCode(error) === "ENOENT";
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = Reflect.get(error, "code");
  return typeof code === "string" ? code : undefined;
}

function asObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new MigrationError(path, "legacy state must be a JSON object");
  }
  return value as Record<string, unknown>;
}

/**
 * Migrate legacy oauth.json and settings.json apiKeys to auth.json.
 *
 * @returns Array of provider names that were migrated
 */
export function migrateAuthToAuthJson(): string[] {
  const agentDir = getAgentDir();
  const authPath = join(agentDir, "auth.json");
  const oauthPath = join(agentDir, "oauth.json");
  const settingsPath = join(agentDir, "settings.json");

  // Skip if auth.json already exists
  if (existsSync(authPath)) return [];

  const migrated: Record<string, unknown> = {};
  const providers: string[] = [];

  // Migrate oauth.json
  if (existsSync(oauthPath)) {
    try {
      const oauth = asObject(JSON.parse(readFileSync(oauthPath, "utf-8")), oauthPath);
      for (const [provider, cred] of Object.entries(oauth)) {
        if (typeof cred !== "object" || cred === null || Array.isArray(cred)) {
          throw new MigrationError(oauthPath, `oauth credential ${provider} is malformed`);
        }
        migrated[provider] = { type: "oauth", ...(cred as object) };
        providers.push(provider);
      }
      renameSync(oauthPath, `${oauthPath}.migrated`);
    } catch (error) {
      if (!isMissingError(error)) {
        if (error instanceof MigrationError) throw error;
        throw new MigrationError(oauthPath, "could not migrate legacy oauth state", error);
      }
    }
  }

  // Migrate settings.json apiKeys
  if (existsSync(settingsPath)) {
    try {
      const content = readFileSync(settingsPath, "utf-8");
      const settings = asObject(JSON.parse(content), settingsPath);
      if (settings.apiKeys !== undefined) {
        if (
          typeof settings.apiKeys !== "object" ||
          settings.apiKeys === null ||
          Array.isArray(settings.apiKeys)
        ) {
          throw new MigrationError(settingsPath, "settings apiKeys is malformed");
        }
        for (const [provider, key] of Object.entries(settings.apiKeys)) {
          if (!migrated[provider]) {
            if (typeof key !== "string")
              throw new MigrationError(settingsPath, `api key ${provider} is malformed`);
            migrated[provider] = { type: "api_key", key };
            providers.push(provider);
          }
        }
        delete settings.apiKeys;
        writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
      }
    } catch (error) {
      if (!isMissingError(error)) {
        if (error instanceof MigrationError) throw error;
        throw new MigrationError(settingsPath, "could not migrate legacy settings state", error);
      }
    }
  }

  if (Object.keys(migrated).length > 0) {
    mkdirSync(dirname(authPath), { recursive: true });
    writeFileSync(authPath, JSON.stringify(migrated, null, 2), { mode: 0o600 });
    try {
      const written = JSON.parse(readFileSync(authPath, "utf-8"));
      asObject(written, authPath);
    } catch (error) {
      if (error instanceof MigrationError) throw error;
      throw new MigrationError(authPath, "could not verify migrated auth state", error);
    }
  }

  return providers;
}

/**
 * Migrate sessions found directly under the state root into proper
 * session directories.
 *
 * Sessions stored directly under the current state root (instead of
 * sessions/<encoded-cwd>/) are moved to the correct location based on
 * the cwd in their session header.
 */
export function migrateSessionsFromAgentRoot(): void {
  const agentDir = getAgentDir();

  // Find all .jsonl files directly in agentDir (not in subdirectories)
  let files: string[];
  try {
    files = readdirSync(agentDir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((f) => join(agentDir, f));
  } catch {
    return;
  }

  if (files.length === 0) return;

  for (const file of files) {
    try {
      // Read first line to get session header
      const content = readFileSync(file, "utf8");
      const firstLine = content.split("\n")[0];
      if (!firstLine?.trim()) continue;

      const header = JSON.parse(firstLine);
      if (header.type !== "session" || !header.cwd) continue;

      const cwd: string = header.cwd;

      // Compute the correct session directory (same encoding as session-manager.ts)
      const safePath = `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
      const correctDir = join(agentDir, "sessions", safePath);

      // Create directory if needed
      if (!existsSync(correctDir)) {
        mkdirSync(correctDir, { recursive: true });
      }

      // Move the file
      const fileName = file.split("/").pop() || file.split("\\").pop() || "";
      const newPath = join(correctDir, fileName);

      if (existsSync(newPath)) continue; // Skip if target exists

      renameSync(file, newPath);
    } catch {
      // Skip files that can't be migrated
    }
  }
}

/**
 * Migrate commands/ to prompts/ if needed.
 * Works for both regular directories and symlinks.
 */
function migrateCommandsToPrompts(baseDir: string, label: string): boolean {
  const commandsDir = join(baseDir, "commands");
  const promptsDir = join(baseDir, "prompts");

  if (existsSync(commandsDir) && !existsSync(promptsDir)) {
    try {
      renameSync(commandsDir, promptsDir);
      process.stdout.write(`${chalk.green(`Migrated ${label} commands/ → prompts/`)}\n`);
      return true;
    } catch (err) {
      process.stderr.write(
        `${chalk.bold(
          `Warning: Could not migrate ${label} commands/ to prompts/: ${err instanceof Error ? err.message : String(err)}`,
        )}\n`,
      );
    }
  }
  return false;
}

function migrateKeybindingsConfigFile(): void {
  const configPath = join(getAgentDir(), "keybindings.json");
  if (!existsSync(configPath)) return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(configPath, "utf-8"));
  } catch (error) {
    if (isMissingError(error)) return;
    throw new MigrationError(configPath, "could not read legacy keybindings state", error);
  }

  const config = asObject(parsed, configPath);
  let migratedConfig: Record<string, unknown>;
  let migrated: boolean;
  try {
    const result = migrateKeybindingsConfig(config);
    migratedConfig = asObject(result.config, configPath);
    migrated = result.migrated;
  } catch (error) {
    if (error instanceof MigrationError) throw error;
    throw new MigrationError(configPath, "could not migrate legacy keybindings state", error);
  }
  if (!migrated) return;

  try {
    writeFileSync(configPath, `${JSON.stringify(migratedConfig, null, 2)}\n`, "utf-8");
    asObject(JSON.parse(readFileSync(configPath, "utf-8")), configPath);
  } catch (error) {
    if (error instanceof MigrationError) throw error;
    throw new MigrationError(configPath, "could not verify migrated keybindings state", error);
  }
}

/**
 * Move fd/rg binaries from tools/ to bin/ if they exist.
 */
function migrateToolsToBin(): void {
  const agentDir = getAgentDir();
  const toolsDir = join(agentDir, "tools");
  const binDir = getBinDir();

  if (!existsSync(toolsDir)) return;

  const binaries = ["fd", "rg", "fd.exe", "rg.exe"];
  let movedAny = false;

  for (const bin of binaries) {
    const oldPath = join(toolsDir, bin);
    const newPath = join(binDir, bin);

    if (existsSync(oldPath)) {
      try {
        if (!existsSync(binDir)) {
          mkdirSync(binDir, { recursive: true });
        }
        if (!existsSync(newPath)) {
          renameSync(oldPath, newPath);
          if (!existsSync(newPath) || existsSync(oldPath)) {
            throw new Error("destination verification failed");
          }
          movedAny = true;
        } else {
          // Target exists, so remove only the legacy duplicate and verify it is gone.
          rmSync(oldPath, { force: true });
          if (existsSync(oldPath)) throw new Error("legacy duplicate could not be removed");
        }
      } catch (error) {
        throw new MigrationError(oldPath, "could not migrate managed binary", error);
      }
    }
  }

  if (movedAny) {
    process.stdout.write(`${chalk.green(`Migrated managed binaries tools/ → bin/`)}\n`);
  }
}

/**
 * Check for deprecated hooks/ and tools/ directories.
 * Note: tools/ may contain fd/rg binaries extracted by pi, so only warn if it has other files.
 */
function checkDeprecatedExtensionDirs(baseDir: string, label: string): string[] {
  const hooksDir = join(baseDir, "hooks");
  const toolsDir = join(baseDir, "tools");
  const warnings: string[] = [];

  if (existsSync(hooksDir)) {
    warnings.push(`${label} hooks/ directory found. Hooks have been renamed to extensions.`);
  }

  if (existsSync(toolsDir)) {
    // Check if tools/ contains anything other than fd/rg (which are auto-extracted binaries)
    try {
      const entries = readdirSync(toolsDir);
      const customTools = entries.filter((e) => {
        const lower = e.toLowerCase();
        return (
          lower !== "fd" &&
          lower !== "rg" &&
          lower !== "fd.exe" &&
          lower !== "rg.exe" &&
          !e.startsWith(".") // Ignore .DS_Store and other hidden files
        );
      });
      if (customTools.length > 0) {
        warnings.push(
          `${label} tools/ directory contains custom tools. Custom tools have been merged into extensions.`,
        );
      }
    } catch {
      // Ignore read errors
    }
  }

  return warnings;
}

/**
 * Run extension system migrations (commands→prompts) and collect warnings about deprecated directories.
 */
function migrateExtensionSystem(cwd: string): string[] {
  const agentDir = getAgentDir();
  const projectDir = join(cwd, CONFIG_DIR_NAME);

  // Migrate commands/ to prompts/
  migrateCommandsToPrompts(agentDir, "Global");
  migrateCommandsToPrompts(projectDir, "Project");

  // Check for deprecated directories
  const warnings = [
    ...checkDeprecatedExtensionDirs(agentDir, "Global"),
    ...checkDeprecatedExtensionDirs(projectDir, "Project"),
  ];

  return warnings;
}

/**
 * Print deprecation warnings and wait for keypress.
 */
export async function showDeprecationWarnings(warnings: string[]): Promise<void> {
  if (warnings.length === 0) return;

  for (const warning of warnings) {
    process.stderr.write(`${chalk.bold(`Warning: ${warning}`)}\n`);
  }
  for (const guidance of formatExtensionMigrationGuidance()) {
    process.stderr.write(`${chalk.bold(`\n${guidance}`)}\n`);
  }
  process.stderr.write(`${chalk.dim(`\nPress any key to continue...`)}\n`);

  await new Promise<void>((resolve) => {
    process.stdin.setRawMode?.(true);
    process.stdin.resume();
    process.stdin.once("data", () => {
      process.stdin.setRawMode?.(false);
      process.stdin.pause();
      resolve();
    });
  });
  process.stderr.write("\n");
}

/**
 * Run all migrations. Called once on startup.
 *
 * @returns Object with migration results and deprecation warnings
 */
export function runMigrations(cwd: string): {
  migratedAuthProviders: string[];
  deprecationWarnings: string[];
} {
  const migratedAuthProviders = migrateAuthToAuthJson();
  migrateSessionsFromAgentRoot();
  migrateToolsToBin();
  migrateKeybindingsConfigFile();
  migrateEffortFromModels(getAgentDir());
  const deprecationWarnings = migrateExtensionSystem(cwd);
  return { migratedAuthProviders, deprecationWarnings };
}
