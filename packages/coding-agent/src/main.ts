/**
 * Main entry point for the coding agent CLI.
 *
 * This file handles CLI argument parsing and translates them into
 * createAgentSession() options. The SDK does the heavy lifting.
 */

import { existsSync, openSync } from "node:fs";
import { createInterface } from "node:readline";
import { ReadStream as TtyReadStream } from "node:tty";
import chalk from "chalk";
import { type Args, type Mode, parseArgs, restoreBooleanExtensionFlagTokens } from "./cli/args.ts";
import { runAuthCommand } from "./cli/auth.ts";
import {
  type CredentialPrintCommand,
  CredentialPrintError,
  parseCredentialPrintCommand,
  resolveCredentialForPrint,
  validateCredentialPrintArgs,
} from "./cli/credential-print.ts";
import { processFileArguments } from "./cli/file-processor.ts";
import { printHelp } from "./cli/help-text.ts";
import { buildInitialMessage, type InitialMessageResult } from "./cli/initial-message.ts";
import { listModels } from "./cli/list-models.ts";
import { runMcpServeCommand } from "./cli/mcp-serve.ts";
import { formatInteractivePipedStdin, readInteractivePipedStdin } from "./cli/piped-stdin.ts";
import { createProjectTrustContext } from "./cli/project-trust.ts";
import { resolveRunCommand } from "./cli/run-command.ts";
import { runServerCommand, type SpawnServerCommand } from "./cli/server-command.ts";
import { runSessionCommand } from "./cli/session-commands.ts";
import { selectSession } from "./cli/session-picker.ts";
import {
  resolveFirstTimeSetupLaunch,
  shouldRunFirstTimeSetup,
  showFirstTimeSetup,
  showStartupSelector,
} from "./cli/startup-ui.ts";
import { APP_NAME, ENV_SESSION_DIR, expandTildePath, getAgentDir, VERSION } from "./config.ts";
import {
  type CreateAgentSessionRuntimeFactory,
  createAgentSessionRuntime,
} from "./core/agent-session-runtime.ts";
import { createDefaultSubagentToolAdapter } from "./core/subagent-default-adapter.ts";
import {
  type AgentSessionRuntimeDiagnostic,
  createAgentSessionFromServices,
  createAgentSessionServices,
} from "./core/agent-session-services.ts";
import { formatNoModelsAvailableMessage } from "./core/auth-guidance.ts";
import { formatCommandHelp, resolveCommandInvocation } from "./core/command-manifest.ts";
import type {
  NativeSelectionStatusProvider,
  ToolResolutionStatusProvider,
} from "./core/footer-data-provider.ts";
import { nativeSelectionStatuses } from "./core/native-selection-status.ts";
import { exportFromFile } from "./core/export-html/index.ts";
import type { InlineExtension, LoadExtensionsResult } from "./core/extensions/types.ts";
import { applyHttpProxySettings, configureHttpDispatcher } from "./core/http-dispatcher.ts";
import { resolveCliModel } from "./core/model-resolver.ts";
import { ModelRuntime } from "./core/model-runtime.ts";
import { restoreStdout, takeOverStdout } from "./core/output-guard.ts";
import { EffortPreferences } from "./core/effort.ts";
import { extensionGateName } from "./core/profile.ts";
import { readThirdPartyNotices } from "./core/third-party-notices.ts";
import { type AppMode, resolveProjectTrusted } from "./core/project-trust.ts";
import type { CreateAgentSessionOptions } from "./core/sdk.ts";
import {
  formatMissingSessionCwdPrompt,
  getMissingSessionCwdIssue,
  MissingSessionCwdError,
  type SessionCwdIssue,
} from "./core/session-cwd.ts";
import { assertValidSessionId, SessionManager } from "./core/session-manager.ts";
import { resolveBundledCorePackageSources } from "./core/package-manager.ts";
import { SettingsManager, type PackageSource } from "./core/settings-manager.ts";
import { bootstrapStartupSettings, seedStartupProfiles } from "./core/startup-bootstrap.ts";
import { createTelemetryWiring, type TelemetryWiring } from "./core/telemetry-wiring.ts";
import { printTimings, resetTimings, time } from "./core/timings.ts";
import { hasTrustRequiringProjectResources, ProjectTrustStore } from "./core/trust-manager.ts";
import { runMigrations, showDeprecationWarnings } from "./migrations.ts";
import { InteractiveMode, runPrintMode, runRpcMode } from "./modes/index.ts";
import { initTheme, stopThemeWatcher } from "./modes/interactive/theme/theme.ts";
import {
  handleConfigCommand,
  handlePackageCommand,
  handlePresentationCommand,
} from "./package-manager-cli.ts";
import { isLocalPath, normalizePath, resolvePath } from "./utils/paths.ts";
import { toolResolutionReports } from "./utils/tools-manager.ts";

const EXTENSION_LOAD_FAILURE_HINT = `Hint: Start without extensions using "${APP_NAME} -ne".`;

/**
 * Read all content from piped stdin.
 * Returns undefined if stdin is a TTY (interactive terminal).
 */
async function readPipedStdin(): Promise<string | undefined> {
  // If stdin is a TTY, we're running interactively - don't read stdin
  if (process.stdin.isTTY) {
    return undefined;
  }

  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => {
      resolve(data.trim() || undefined);
    });
    process.stdin.resume();
  });
}

/**
 * Whether a non-TTY stdin should be treated as "seed an interactive session"
 * rather than "this invocation is not interactive". Only the implicit
 * downgrade is in scope: an explicit --print, an explicit --mode, and the
 * metadata-only commands all answer false, as does a stdout that is not a
 * terminal, since interactive is impossible without one.
 */
export function shouldHandOffPipedStdin(
  parsed: Args,
  stdinIsTTY: boolean,
  stdoutIsTTY: boolean,
): boolean {
  if (parsed.print || parsed.mode !== undefined) return false;
  if (isPlainRuntimeMetadataCommand(parsed)) return false;
  return stdoutIsTTY && !stdinIsTTY;
}

/**
 * Point `process.stdin` at the controlling terminal after piped content has
 * been consumed, so a piped-in message can hand off to a real interactive
 * session instead of forcing print mode. The TUI reads `process.stdin`
 * directly, so replacing the property is what makes the handoff reach it.
 *
 * Returns false when there is no controlling terminal to reopen — a cron job,
 * a CI step, a daemon — which is exactly when staying in print mode is right.
 *
 * Windows is deliberately excluded: it has no `/dev/tty`, and while `CONIN$`
 * is the analog, Node cannot open it as a `tty.ReadStream`. Piped stdin there
 * keeps the existing print-mode behaviour rather than pretending to hand off.
 */
function reopenControllingTerminalAsStdin(): boolean {
  if (process.platform === "win32") {
    return false;
  }
  try {
    const stdin = new TtyReadStream(openSync("/dev/tty", "r"));
    Object.defineProperty(process, "stdin", { configurable: true, get: () => stdin });
    return true;
  } catch {
    return false;
  }
}

function collectSettingsDiagnostics(
  settingsManager: SettingsManager,
  context: string,
): AgentSessionRuntimeDiagnostic[] {
  return settingsManager.drainErrors().map(({ scope, error }) => ({
    type: "warning",
    message: `(${context}, ${scope} settings) ${error.message}`,
  }));
}

function reportDiagnostics(diagnostics: readonly AgentSessionRuntimeDiagnostic[]): void {
  for (const diagnostic of diagnostics) {
    const color =
      diagnostic.type === "error"
        ? chalk.red
        : diagnostic.type === "warning"
          ? chalk.yellow
          : chalk.dim;
    const prefix =
      diagnostic.type === "error" ? "Error: " : diagnostic.type === "warning" ? "Warning: " : "";
    process.stderr.write(`${color(`${prefix}${diagnostic.message}`)}\n`);
  }
}

function reportCliDiagnostics(parsed: Args): boolean {
  for (const diagnostic of parsed.diagnostics) {
    const color = diagnostic.type === "error" ? chalk.red : chalk.yellow;
    process.stderr.write(
      `${color(`${diagnostic.type === "error" ? "Error" : "Warning"}: ${diagnostic.message}`)}\n`,
    );
  }
  return parsed.diagnostics.some((diagnostic) => diagnostic.type === "error");
}

const DEFERRED_ROOT_COMMANDS = new Set([
  "install",
  "remove",
  "uninstall",
  "update",
  "list",
  "config",
  "auth",
]);

function isDeferredRootCommand(args: readonly string[]): boolean {
  const command = args[0];
  return command !== undefined && DEFERRED_ROOT_COMMANDS.has(command);
}

function isTruthyEnvFlag(value: string | undefined): boolean {
  if (!value) return false;
  return value === "1" || value.toLowerCase() === "true" || value.toLowerCase() === "yes";
}

function resolveAppMode(parsed: Args, stdinIsTTY: boolean, stdoutIsTTY: boolean): AppMode {
  if (parsed.mode === "rpc") {
    return "rpc";
  }
  if (parsed.mode === "json") {
    return "json";
  }
  if (parsed.print || !stdinIsTTY || !stdoutIsTTY) {
    return "print";
  }
  return "interactive";
}

function toPrintOutputMode(appMode: AppMode): Exclude<Mode, "rpc"> {
  return appMode === "json" ? "json" : "text";
}

function isPlainRuntimeMetadataCommand(parsed: Args): boolean {
  return !parsed.print && (parsed.help === true || parsed.listModels !== undefined);
}

function isStandaloneMetadataCommand(parsed: Args): boolean {
  return (
    parsed.messages.length === 0 &&
    (parsed.version === true || parsed.thirdPartyNotices === true || parsed.help === true)
  );
}

async function runCredentialPrintCommand(args: string[]): Promise<boolean> {
  let command: CredentialPrintCommand | undefined;
  try {
    command = parseCredentialPrintCommand(args);
  } catch (error) {
    const message =
      error instanceof CredentialPrintError ? error.message : "Failed to parse auth command";
    process.stderr.write(`${chalk.red(`Error: ${message}`)}\n`);
    process.exitCode = 1;
    return true;
  }
  if (!command) return false;

  const parsed = parseArgs(command.args);
  if (parsed.diagnostics.length > 0) {
    for (const diagnostic of parsed.diagnostics) {
      process.stderr.write(`${chalk.red(`Error: ${diagnostic.message}`)}\n`);
    }
    process.exitCode = 1;
    return true;
  }

  try {
    validateCredentialPrintArgs(parsed);
    const modelRuntime = await ModelRuntime.create({ allowModelNetwork: false });
    const credential = await resolveCredentialForPrint(
      parsed,
      modelRuntime,
      command.kind,
      command.minExpiryMs,
    );
    process.stdout.write(`${credential}\n`);
  } catch (error) {
    const message =
      error instanceof CredentialPrintError ? error.message : "Failed to resolve credential";
    process.stderr.write(`${chalk.red(`Error: ${message}`)}\n`);
    process.exitCode = 1;
  }
  return true;
}

async function prepareInitialMessage(
  parsed: Args,
  autoResizeImages: boolean,
  stdinContent?: string,
): Promise<InitialMessageResult> {
  if (parsed.fileArgs.length === 0) {
    return buildInitialMessage({
      parsed,
      ...(stdinContent === undefined ? {} : { stdinContent }),
    });
  }

  const { text, images } = await processFileArguments(parsed.fileArgs, { autoResizeImages });
  return buildInitialMessage({
    parsed,
    fileText: text,
    fileImages: images,
    ...(stdinContent === undefined ? {} : { stdinContent }),
  });
}

/** Result from resolving a session argument */
type ResolvedSession =
  | { type: "path"; path: string } // Direct file path
  | { type: "local"; path: string } // Found in current project
  | { type: "global"; path: string; cwd: string } // Found in different project
  | { type: "not_found"; arg: string }; // Not found anywhere

/**
 * Resolve a session argument to a file path.
 * If it looks like a path, use as-is. Otherwise try to match as session ID prefix.
 */
async function findLocalSessionByExactId(
  sessionId: string,
  cwd: string,
  sessionDir?: string,
): Promise<{ type: "local"; path: string } | undefined> {
  const localSessions = await SessionManager.list(cwd, sessionDir);
  const localMatch = localSessions.find((s) => s.id === sessionId);
  return localMatch ? { type: "local", path: localMatch.path } : undefined;
}

async function resolveSessionPath(
  sessionArg: string,
  cwd: string,
  sessionDir?: string,
): Promise<ResolvedSession> {
  // If it looks like a file path, resolve it before handing it to the session manager.
  if (sessionArg.includes("/") || sessionArg.includes("\\") || sessionArg.endsWith(".jsonl")) {
    return { type: "path", path: resolvePath(sessionArg, cwd) };
  }

  // Try to match as session ID in current project first
  const localSessions = await SessionManager.list(cwd, sessionDir);
  const localMatch =
    localSessions.find((s) => s.id === sessionArg) ??
    localSessions.find((s) => s.id.startsWith(sessionArg));

  if (localMatch) {
    return { type: "local", path: localMatch.path };
  }

  // Try global search across all projects
  const allSessions = await SessionManager.listAll(sessionDir);
  const globalMatch =
    allSessions.find((s) => s.id === sessionArg) ??
    allSessions.find((s) => s.id.startsWith(sessionArg));

  if (globalMatch) {
    return { type: "global", path: globalMatch.path, cwd: globalMatch.cwd };
  }

  // Not found anywhere
  return { type: "not_found", arg: sessionArg };
}

/** Prompt user for yes/no confirmation */
async function promptConfirm(message: string): Promise<boolean> {
  return new Promise((resolve) => {
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    rl.question(`${message} [y/N] `, (answer) => {
      rl.close();
      resolve(answer.toLowerCase() === "y" || answer.toLowerCase() === "yes");
    });
  });
}

function validateForkFlags(parsed: Args): void {
  if (!parsed.fork) return;

  const conflictingFlags = [
    parsed.session ? "--session" : undefined,
    parsed.continue ? "--continue" : undefined,
    parsed.resume ? "--resume" : undefined,
    parsed.noSession ? "--no-session" : undefined,
  ].filter((flag): flag is string => flag !== undefined);

  if (conflictingFlags.length > 0) {
    process.stderr.write(
      `${chalk.red(`Error: --fork cannot be combined with ${conflictingFlags.join(", ")}`)}\n`,
    );
    process.exit(1);
  }
}

function validateSessionIdFlags(parsed: Args): void {
  if (parsed.sessionId === undefined) return;

  const conflictingFlags = [
    parsed.session ? "--session" : undefined,
    parsed.continue ? "--continue" : undefined,
    parsed.resume ? "--resume" : undefined,
  ].filter((flag): flag is string => flag !== undefined);

  if (conflictingFlags.length > 0) {
    process.stderr.write(
      `${chalk.red(`Error: --session-id cannot be combined with ${conflictingFlags.join(", ")}`)}\n`,
    );
    process.exit(1);
  }

  try {
    assertValidSessionId(parsed.sessionId);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${chalk.red(`Error: ${message}`)}\n`);
    process.exit(1);
  }
}

function openSessionOrExit(path: string, sessionDir?: string): SessionManager {
  try {
    return SessionManager.open(path, sessionDir);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${chalk.red(`Error: ${message}`)}\n`);
    process.exit(1);
  }
}

function forkSessionOrExit(
  sourcePath: string,
  cwd: string,
  sessionDir?: string,
  sessionId?: string,
): SessionManager {
  try {
    return SessionManager.forkFrom(
      sourcePath,
      cwd,
      sessionDir,
      sessionId === undefined ? undefined : { id: sessionId },
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${chalk.red(`Error: ${message}`)}\n`);
    process.exit(1);
  }
}

async function createSessionManager(
  parsed: Args,
  cwd: string,
  sessionDir: string | undefined,
  settingsManager: SettingsManager,
): Promise<SessionManager> {
  if (parsed.noSession || parsed.help || parsed.listModels !== undefined) {
    return SessionManager.inMemory(
      cwd,
      parsed.sessionId !== undefined ? { id: parsed.sessionId } : undefined,
    );
  }

  if (parsed.fork) {
    if (parsed.sessionId) {
      const existingTarget = await findLocalSessionByExactId(parsed.sessionId, cwd, sessionDir);
      if (existingTarget) {
        process.stderr.write(
          `${chalk.red(`Session already exists with id '${parsed.sessionId}'`)}\n`,
        );
        process.exit(1);
      }
    }

    const resolved = await resolveSessionPath(parsed.fork, cwd, sessionDir);

    switch (resolved.type) {
      case "path":
      case "local":
      case "global":
        return forkSessionOrExit(resolved.path, cwd, sessionDir, parsed.sessionId);

      case "not_found":
        process.stderr.write(`${chalk.red(`No session found matching '${resolved.arg}'`)}\n`);
        process.exit(1);
    }
  }

  if (parsed.session) {
    const resolved = await resolveSessionPath(parsed.session, cwd, sessionDir);

    switch (resolved.type) {
      case "path":
      case "local":
        return openSessionOrExit(resolved.path, sessionDir);

      case "global": {
        process.stdout.write(
          `${chalk.yellow(`Session found in different project: ${resolved.cwd}`)}\n`,
        );
        const shouldFork = await promptConfirm("Fork this session into current directory?");
        if (!shouldFork) {
          process.stdout.write(`${chalk.dim("Aborted.")}\n`);
          process.exit(0);
        }
        return forkSessionOrExit(resolved.path, cwd, sessionDir);
      }

      case "not_found":
        process.stderr.write(`${chalk.red(`No session found matching '${resolved.arg}'`)}\n`);
        process.exit(1);
    }
  }

  if (parsed.resume) {
    try {
      const selectedPath = await selectSession(
        (onProgress) => SessionManager.list(cwd, sessionDir, onProgress),
        (onProgress) => SessionManager.listAll(sessionDir, onProgress),
        settingsManager,
      );
      if (!selectedPath) {
        process.stdout.write(`${chalk.dim("No session selected")}\n`);
        process.exit(0);
      }
      return SessionManager.open(selectedPath, sessionDir);
    } finally {
      stopThemeWatcher();
    }
  }

  if (parsed.continue) {
    return SessionManager.continueRecent(cwd, sessionDir);
  }

  if (parsed.sessionId) {
    const existingSession = await findLocalSessionByExactId(parsed.sessionId, cwd, sessionDir);
    if (existingSession) {
      return SessionManager.open(existingSession.path, sessionDir);
    }
    process.stderr.write(
      `${chalk.yellow(`Warning: No project session found with id '${parsed.sessionId}'; creating a new session with that id.`)}\n`,
    );
  }

  return SessionManager.create(
    cwd,
    sessionDir,
    parsed.sessionId === undefined ? undefined : { id: parsed.sessionId },
  );
}

function buildSessionOptions(
  parsed: Args,
  modelRuntime: ModelRuntime,
): {
  options: CreateAgentSessionOptions;
  cliThinkingFromModel: boolean;
  diagnostics: AgentSessionRuntimeDiagnostic[];
} {
  const options: CreateAgentSessionOptions = {};
  const diagnostics: AgentSessionRuntimeDiagnostic[] = [];
  let cliThinkingFromModel = false;

  // Model from CLI
  // - supports --provider <name> --model <pattern>
  // - supports --model <provider>/<pattern>
  if (parsed.model) {
    const resolved = resolveCliModel({
      cliModel: parsed.model,
      modelRuntime,
      ...(parsed.provider === undefined ? {} : { cliProvider: parsed.provider }),
      ...(parsed.thinking === undefined ? {} : { cliThinking: parsed.thinking }),
    });
    if (resolved.warning) {
      diagnostics.push({ type: "warning", message: resolved.warning });
    }
    if (resolved.error) {
      diagnostics.push({ type: "error", message: resolved.error });
    }
    if (resolved.model) {
      options.model = resolved.model;
      // Allow "--model <pattern>:<thinking>" as a shorthand.
      // Explicit --thinking still takes precedence (applied later).
      if (!parsed.thinking && resolved.thinkingLevel) {
        options.thinkingLevel = resolved.thinkingLevel;
        cliThinkingFromModel = true;
      }
    }
  }

  // Thinking level from CLI
  if (parsed.thinking) {
    options.thinkingLevel = parsed.thinking;
  }

  // API key from CLI - set as a non-persistent runtime override
  // (handled by caller before createAgentSession)

  // Tools
  if (parsed.noTools) {
    options.noTools = "all";
  } else if (parsed.noBuiltinTools) {
    options.noTools = "builtin";
  }
  if (parsed.tools) {
    options.tools = [...parsed.tools];
  }
  if (parsed.excludeTools) {
    options.excludeTools = [...parsed.excludeTools];
  }

  return { options, cliThinkingFromModel, diagnostics };
}

function resolveCliPaths(cwd: string, paths: string[] | undefined): string[] | undefined {
  return paths?.map((value) => (isLocalPath(value) ? resolvePath(value, cwd) : value));
}

async function promptForMissingSessionCwd(
  issue: SessionCwdIssue,
  settingsManager: SettingsManager,
): Promise<string | undefined> {
  return showStartupSelector(settingsManager, formatMissingSessionCwdPrompt(issue), [
    { label: "Continue", value: issue.fallbackCwd },
    { label: "Cancel", value: undefined },
  ]);
}

export interface MainOptions {
  extensionFactories?: InlineExtension[];
  /**
   * Bundled core extensions (local package sources, never npm-installed).
   * Defaults to the deployment's bundled kit when not provided.
   */
  bundledCoreSources?: PackageSource[];
  getNativeSelectionStatuses?: NativeSelectionStatusProvider;
  getToolResolutionStatuses?: ToolResolutionStatusProvider;
  spawnServerCommand?: SpawnServerCommand;
}

export async function main(args: string[], options?: MainOptions): Promise<void> {
  resetTimings();
  const runCommand = resolveRunCommand(args);
  if (runCommand.kind === "error") {
    process.stderr.write(`${chalk.red(`Error: ${runCommand.message}`)}\n`);
    process.exitCode = 2;
    return;
  }
  if (runCommand.kind === "success") {
    if (runCommand.command.cwd !== undefined) {
      try {
        process.chdir(runCommand.command.cwd);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Unable to change working directory";
        process.stderr.write(`${chalk.red(`Error: ${message}`)}\n`);
        process.exitCode = 2;
        return;
      }
    }
    args = runCommand.command.args;
  }
  const invocation = resolveCommandInvocation(args);
  if (invocation.kind === "help") {
    const help = formatCommandHelp(invocation.path, invocation.format);
    if (help !== undefined) process.stdout.write(`${help}\n`);
    return;
  }
  if (invocation.kind === "error") {
    process.stderr.write(`${chalk.red(`Error: ${invocation.message}`)}\n`);
    process.exitCode = 2;
    return;
  }
  if (invocation.kind === "delegate") {
    if (invocation.handler === "session") {
      // Match startup session lookup precedence: --session-dir > env > settings.
      const settingsSessionDir = SettingsManager.create(process.cwd(), getAgentDir(), {
        projectTrusted: false,
      }).getSessionDir();
      const result = await runSessionCommand(invocation.args, {
        cwd: process.cwd(),
        ...(settingsSessionDir === undefined ? {} : { settingsSessionDir }),
      });
      process.exitCode = result.exitCode ?? 0;
      return;
    }
    if (invocation.handler === "mcp") {
      try {
        const exitCode = await runMcpServeCommand(invocation.args);
        process.exitCode = exitCode;
      } catch (error) {
        const message = error instanceof Error ? error.message : "mcp-serve failed";
        process.stderr.write(`${chalk.red(`Error: ${message}`)}\n`);
        process.exitCode = 1;
      }
      return;
    }
    try {
      const exitCode = await runServerCommand(invocation.args, options?.spawnServerCommand);
      process.exitCode = exitCode ?? 2;
    } catch (error) {
      const message = error instanceof Error ? error.message : "server command failed";
      process.stderr.write(`${chalk.red(`Error: ${message}`)}\n`);
      process.exitCode = 1;
    }
    return;
  }
  args = invocation.args;
  const parsed = parseArgs(args);

  // Metadata is always safe to inspect. In particular, it must not trust or
  // load project resources merely because the invocation also has --approve.
  if (isStandaloneMetadataCommand(parsed)) {
    if (parsed.version) {
      process.stdout.write(`${VERSION}\n`);
      return;
    }
    if (parsed.thirdPartyNotices) {
      process.stdout.write(await readThirdPartyNotices());
      return;
    }
    printHelp();
    return;
  }

  if (
    !isDeferredRootCommand(args) &&
    parsed.diagnostics.some((diagnostic) => diagnostic.type === "error")
  ) {
    reportCliDiagnostics(parsed);
    process.exitCode = 2;
    return;
  }

  const offlineMode = parsed.offline || isTruthyEnvFlag(process.env["SYPI_OFFLINE"]);
  if (offlineMode) {
    process.env["SYPI_OFFLINE"] = "1";
  }

  const extensionFactories = options?.extensionFactories ?? [];

  const cwd = process.cwd();
  const agentDir = getAgentDir();
  // Bundled core extensions ship with every deployment; they are local sources
  // and are never npm-installed. Resolved once here so the whole session uses
  // the same kit directory (a binary materializes it on first run).
  const bundledCoreSources =
    options?.bundledCoreSources ?? (await resolveBundledCorePackageSources(agentDir));
  const bootstrapSettingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
  applyHttpProxySettings(bootstrapSettingsManager.getGlobalSettings().httpProxy);
  configureHttpDispatcher();

  if (await handlePackageCommand(args, { extensionFactories })) {
    const exitCode = process.exitCode ?? 0;
    process.exit(exitCode);
    return;
  }

  if (await handleConfigCommand(args, { extensionFactories })) {
    return;
  }

  if (await handlePresentationCommand(args, { extensionFactories })) {
    return;
  }

  if (await runAuthCommand(args)) {
    return;
  }

  if (await runCredentialPrintCommand(args)) {
    return;
  }

  if (parsed.diagnostics.length > 0) {
    if (reportCliDiagnostics(parsed)) {
      process.exitCode = 2;
      return;
    }
  }
  time("parseArgs");

  if (parsed.version) {
    process.stdout.write(`${VERSION}\n`);
    process.exit(0);
  }

  if (parsed.thirdPartyNotices) {
    process.stdout.write(await readThirdPartyNotices());
    process.exit(0);
  }

  if (parsed.export) {
    let result: string;
    try {
      const outputPath = parsed.messages.length > 0 ? parsed.messages[0] : undefined;
      result = await exportFromFile(parsed.export, outputPath);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Failed to export session";
      process.stderr.write(`${chalk.red(`Error: ${message}`)}\n`);
      process.exit(1);
    }
    process.stdout.write(`Exported to: ${result}\n`);
    process.exit(0);
  }

  // Piped stdin used to force print mode outright, so there was no way to seed
  // a session from a pipe and then keep working in it. Consume the pipe here
  // and hand stdin back to the terminal, which lets resolveAppMode below see a
  // TTY and choose interactive on its own. Explicit --print and the rpc/json
  // modes never reach this, so only the implicit downgrade changes.
  let pipedStdin: string | undefined;
  let pipedStdinConsumed = false;
  if (
    shouldHandOffPipedStdin(parsed, Boolean(process.stdin.isTTY), Boolean(process.stdout.isTTY))
  ) {
    const piped = await readInteractivePipedStdin(process.stdin);
    pipedStdin = piped && formatInteractivePipedStdin(piped);
    pipedStdinConsumed = true;
    if (pipedStdin !== undefined) {
      reopenControllingTerminalAsStdin();
    }
  }

  let appMode = resolveAppMode(parsed, process.stdin.isTTY, process.stdout.isTTY);
  const shouldTakeOverStdout = appMode !== "interactive" && !isPlainRuntimeMetadataCommand(parsed);
  if (shouldTakeOverStdout) {
    takeOverStdout();
  }

  if (parsed.mode === "rpc" && parsed.fileArgs.length > 0) {
    process.stderr.write(`${chalk.red("Error: @file arguments are not supported in RPC mode")}\n`);
    process.exit(1);
  }

  validateForkFlags(parsed);
  validateSessionIdFlags(parsed);

  // Run migrations (pass cwd for project-local migrations)
  const { migratedAuthProviders: migratedProviders, deprecationWarnings } = runMigrations(cwd);
  time("runMigrations");

  // First-time setup runs before runtime services so accepted settings apply everywhere.
  const onboardingLaunch = resolveFirstTimeSetupLaunch({
    resume:
      parsed.resume || parsed.continue || parsed.session !== undefined || parsed.fork !== undefined,
    ...(parsed.setup === undefined ? {} : { replaySetup: parsed.setup }),
  });

  // A pristine interactive launch defers profile seeding until onboarding
  // completes, so a clean HOME never leaves state behind before setup.
  const deferProfileSeed =
    parsed.profile === undefined &&
    !existsSync(agentDir) &&
    appMode === "interactive" &&
    !parsed.help &&
    parsed.listModels === undefined &&
    onboardingLaunch !== "resume";

  const startupBootstrap = bootstrapStartupSettings(
    cwd,
    agentDir,
    parsed.profile === undefined
      ? deferProfileSeed
        ? { seed: false }
        : {}
      : { profileName: parsed.profile },
  );
  const startupSettingsManager = startupBootstrap.settingsManager;
  const startupWarning = startupBootstrap.profileStateWarning?.message;
  if (startupWarning !== undefined) process.stderr.write(`${startupWarning}\n`);
  for (const notice of startupBootstrap.notices) process.stderr.write(`${notice}\n`);
  reportDiagnostics(collectSettingsDiagnostics(startupSettingsManager, "startup session lookup"));

  if (
    appMode === "interactive" &&
    !parsed.help &&
    parsed.listModels === undefined &&
    shouldRunFirstTimeSetup(startupSettingsManager, onboardingLaunch)
  ) {
    const firstRunExit = await showFirstTimeSetup(startupSettingsManager, {
      launch: onboardingLaunch,
    });
    time("firstTimeSetup");
    if (firstRunExit === "exit") process.exit(0);
  }

  // Onboarding (or pre-existing state) has now produced the product root:
  // seed bundled profiles so the running session and later launches see them.
  if (deferProfileSeed && existsSync(agentDir)) seedStartupProfiles(agentDir);

  // Decide the final runtime cwd before creating cwd-bound runtime services.
  // --session and --resume may select a session from another project, so project-local
  // settings, resources, provider registrations, and models must be resolved only after
  // the target session cwd is known. The startup-cwd settings manager is used only for
  // sessionDir lookup during session selection.
  const envSessionDir = process.env[ENV_SESSION_DIR];
  const sessionDir =
    (parsed.sessionDir ? normalizePath(parsed.sessionDir) : undefined) ??
    (envSessionDir ? expandTildePath(envSessionDir) : undefined) ??
    startupSettingsManager.getSessionDir();
  let sessionManager = await createSessionManager(parsed, cwd, sessionDir, startupSettingsManager);
  const missingSessionCwdIssue = getMissingSessionCwdIssue(sessionManager, cwd);
  if (missingSessionCwdIssue) {
    if (appMode === "interactive") {
      const selectedCwd = await promptForMissingSessionCwd(
        missingSessionCwdIssue,
        startupSettingsManager,
      );
      if (!selectedCwd) {
        process.exit(0);
      }
      const sessionFile = missingSessionCwdIssue.sessionFile;
      if (sessionFile === undefined) {
        process.exit(1);
      }
      sessionManager = SessionManager.open(sessionFile, sessionDir, selectedCwd);
    } else {
      process.stderr.write(
        `${chalk.red(new MissingSessionCwdError(missingSessionCwdIssue).message)}\n`,
      );
      process.exit(1);
    }
  }
  if (parsed.name !== undefined) {
    const name = parsed.name.trim();
    if (!name) {
      process.stderr.write(`${chalk.red("Error: --name requires a non-empty value")}\n`);
      process.exit(1);
    }
    sessionManager.appendSessionInfo(name);
  }
  time("createSessionManager");

  const trustStore = new ProjectTrustStore(agentDir);
  const sessionCwd = sessionManager.getCwd();
  const autoTrustOnReloadCwd =
    parsed.projectTrustOverride === undefined && !hasTrustRequiringProjectResources(sessionCwd)
      ? sessionCwd
      : undefined;
  const trustPromptMode: AppMode =
    parsed.help || parsed.listModels !== undefined ? "print" : appMode;
  const projectTrustByCwd = new Map<string, boolean>();

  const resolvedExtensionPaths = resolveCliPaths(cwd, parsed.extensions);
  const resolvedSkillPaths = resolveCliPaths(cwd, parsed.skills);
  const resolvedPromptTemplatePaths = resolveCliPaths(cwd, parsed.promptTemplates);
  const resolvedThemePaths = resolveCliPaths(cwd, parsed.themes);
  let telemetryWiring: TelemetryWiring | undefined;
  const createRuntime: CreateAgentSessionRuntimeFactory = async ({
    cwd: runtimeCwd,
    agentDir: runtimeAgentDir,
    sessionManager: runtimeSessionManager,
    sessionStartEvent,
    projectTrustContext,
  }) => {
    const isInitialRuntime = sessionStartEvent === undefined;
    const projectTrustDiagnostics: AgentSessionRuntimeDiagnostic[] = [];
    const cachedProjectTrust = projectTrustByCwd.get(runtimeCwd);
    const hasTrustRequiringResources = hasTrustRequiringProjectResources(runtimeCwd);
    const shouldResolveProjectTrust =
      parsed.projectTrustOverride === undefined &&
      cachedProjectTrust === undefined &&
      hasTrustRequiringResources;
    const projectTrusted = shouldResolveProjectTrust
      ? false
      : (cachedProjectTrust ??
        parsed.projectTrustOverride ??
        (!hasTrustRequiringResources || trustStore.get(runtimeCwd) === true));
    const runtimeSettingsManager = SettingsManager.create(runtimeCwd, runtimeAgentDir, {
      projectTrusted,
    });
    const resourceLoaderReloadOptions = shouldResolveProjectTrust
      ? {
          resolveProjectTrust: async ({
            extensionsResult,
          }: {
            extensionsResult: LoadExtensionsResult;
          }) => {
            const trusted = await resolveProjectTrusted({
              cwd: runtimeCwd,
              trustStore,
              defaultProjectTrust: startupSettingsManager.getDefaultProjectTrust(),
              extensionsResult,
              projectTrustContext:
                projectTrustContext ??
                createProjectTrustContext({
                  cwd: runtimeCwd,
                  mode: isInitialRuntime ? trustPromptMode : appMode,
                  settingsManager: startupSettingsManager,
                  hasUI: isInitialRuntime && trustPromptMode === "interactive",
                }),
              onExtensionError: (message) =>
                projectTrustDiagnostics.push({ type: "warning", message }),
              ...(parsed.projectTrustOverride === undefined
                ? {}
                : { trustOverride: parsed.projectTrustOverride }),
            });
            projectTrustByCwd.set(runtimeCwd, trusted);
            return trusted;
          },
        }
      : undefined;
    const services = await createAgentSessionServices({
      cwd: runtimeCwd,
      agentDir: runtimeAgentDir,
      settingsManager: runtimeSettingsManager,
      extensionFlagValues: parsed.unknownFlags,
      ...(resourceLoaderReloadOptions === undefined ? {} : { resourceLoaderReloadOptions }),
      resourceLoaderOptions: {
        extensionFactories,
        bundledCoreSources,
        ...(resolvedExtensionPaths === undefined
          ? {}
          : { additionalExtensionPaths: resolvedExtensionPaths }),
        ...(resolvedSkillPaths === undefined ? {} : { additionalSkillPaths: resolvedSkillPaths }),
        ...(resolvedPromptTemplatePaths === undefined
          ? {}
          : { additionalPromptTemplatePaths: resolvedPromptTemplatePaths }),
        ...(resolvedThemePaths === undefined ? {} : { additionalThemePaths: resolvedThemePaths }),
        ...(parsed.noExtensions === undefined ? {} : { noExtensions: parsed.noExtensions }),
        ...(parsed.noSkills === undefined ? {} : { noSkills: parsed.noSkills }),
        ...(parsed.noPromptTemplates === undefined
          ? {}
          : { noPromptTemplates: parsed.noPromptTemplates }),
        ...(parsed.noThemes === undefined ? {} : { noThemes: parsed.noThemes }),
        ...(parsed.noContextFiles === undefined ? {} : { noContextFiles: parsed.noContextFiles }),
        ...(parsed.systemPrompt === undefined ? {} : { systemPrompt: parsed.systemPrompt }),
        ...(parsed.appendSystemPrompt === undefined
          ? {}
          : { appendSystemPrompt: parsed.appendSystemPrompt }),
      },
    });
    const { settingsManager, modelRuntime, resourceLoader } = services;
    telemetryWiring ??= createTelemetryWiring({
      consent: () => settingsManager.getEnableAnalytics(),
      version: VERSION,
    });
    const diagnostics: AgentSessionRuntimeDiagnostic[] = [
      ...projectTrustDiagnostics,
      ...services.diagnostics,
      ...collectSettingsDiagnostics(settingsManager, "runtime creation"),
      ...resourceLoader.getExtensions().errors.map(({ path, error }) => ({
        type: "error" as const,
        message: `Failed to load extension "${path}": ${error}`,
      })),
    ];

    const {
      options: sessionOptions,
      cliThinkingFromModel,
      diagnostics: sessionOptionDiagnostics,
    } = buildSessionOptions(parsed, modelRuntime);
    diagnostics.push(...sessionOptionDiagnostics);
    const hasExistingSession = runtimeSessionManager.buildSessionContext().messages.length > 0;
    if (!hasExistingSession && sessionOptions.thinkingLevel === undefined) {
      const thinkingLevel = new EffortPreferences({
        cwd: runtimeCwd,
        agentDir: runtimeAgentDir,
        projectTrusted,
      }).resolve();
      if (thinkingLevel !== undefined) {
        sessionOptions.thinkingLevel = thinkingLevel;
      }
    }

    if (parsed.apiKey) {
      if (!sessionOptions.model) {
        diagnostics.push({
          type: "error",
          message: "--api-key requires a model to be specified via --model or --provider/--model",
        });
      } else {
        await modelRuntime.setRuntimeApiKey(sessionOptions.model.provider, parsed.apiKey, {
          allowNetwork: false,
        });
        await services.modelRuntime.getAvailable();
      }
    }

    const created = await createAgentSessionFromServices({
      services,
      sessionManager: runtimeSessionManager,
      ...(sessionStartEvent === undefined ? {} : { sessionStartEvent }),
      ...(sessionOptions.model === undefined ? {} : { model: sessionOptions.model }),
      ...(sessionOptions.thinkingLevel === undefined
        ? {}
        : { thinkingLevel: sessionOptions.thinkingLevel }),
      ...(sessionOptions.tools === undefined ? {} : { tools: sessionOptions.tools }),
      ...(sessionOptions.excludeTools === undefined
        ? {}
        : { excludeTools: sessionOptions.excludeTools }),
      ...(sessionOptions.noTools === undefined ? {} : { noTools: sessionOptions.noTools }),
      ...(sessionOptions.customTools === undefined
        ? {}
        : { customTools: sessionOptions.customTools }),
      ...(parsed.noExtensions ? { subagentToolAdapter: createDefaultSubagentToolAdapter() } : {}),
      ...(telemetryWiring === undefined ? {} : { telemetry: telemetryWiring.sdk }),
    });
    const cliThinkingOverride = parsed.thinking !== undefined || cliThinkingFromModel;
    if (created.session.model && cliThinkingOverride) {
      created.session.setThinkingLevel(created.session.thinkingLevel);
    }

    return {
      ...created,
      services,
      diagnostics,
    };
  };
  time("createRuntime");
  const runtime = await createAgentSessionRuntime(createRuntime, {
    cwd: sessionManager.getCwd(),
    agentDir,
    sessionManager,
  });
  time("createAgentSessionRuntime");
  const { services, session, modelFallbackMessage } = runtime;
  const { settingsManager, modelRuntime, resourceLoader } = services;
  for (const extension of resourceLoader.getExtensions().extensions)
    telemetryWiring?.recorder.record({
      kind: "feature",
      name: extensionGateName(extension.path),
      count: 1,
    });
  applyHttpProxySettings(settingsManager.getGlobalSettings().httpProxy);
  configureHttpDispatcher(settingsManager.getHttpIdleTimeoutMs());
  restoreBooleanExtensionFlagTokens(
    parsed,
    resourceLoader.getExtensions().extensions.flatMap((extension) => [...extension.flags.values()]),
  );

  if (parsed.help) {
    const extensionFlags = resourceLoader
      .getExtensions()
      .extensions.flatMap((extension) => Array.from(extension.flags.values()));
    printHelp(extensionFlags);
    process.exit(0);
  }

  if (parsed.listModels !== undefined) {
    const searchPattern = typeof parsed.listModels === "string" ? parsed.listModels : undefined;
    await listModels(modelRuntime, {
      output: parsed.mode === "json" ? "json" : "text",
      ...(parsed.provider === undefined ? {} : { provider: parsed.provider }),
      ...(searchPattern === undefined ? {} : { searchPattern }),
    });
    process.exit(0);
  }

  // Read piped stdin content (if any) - skip for RPC mode which uses stdin for JSON-RPC
  let stdinContent: string | undefined;
  if (pipedStdinConsumed) {
    stdinContent = pipedStdin;
  } else if (appMode !== "rpc") {
    stdinContent = await readPipedStdin();
  }
  time("readPipedStdin");

  const { initialMessage, initialImages, remainingMessages } = await prepareInitialMessage(
    parsed,
    settingsManager.getImageAutoResize(),
    stdinContent,
  );
  time("prepareInitialMessage");
  initTheme(settingsManager.getTheme(), appMode === "interactive");
  time("initTheme");

  // Show deprecation warnings in interactive mode
  if (appMode === "interactive" && deprecationWarnings.length > 0) {
    await showDeprecationWarnings(deprecationWarnings);
  }

  reportDiagnostics(runtime.diagnostics);
  if (runtime.diagnostics.some((diagnostic) => diagnostic.type === "error")) {
    if (
      runtime.diagnostics.some((diagnostic) =>
        diagnostic.message.includes("Failed to load extension"),
      )
    ) {
      process.stderr.write(`${chalk.yellow(EXTENSION_LOAD_FAILURE_HINT)}\n`);
    }
    process.exit(1);
  }
  time("createAgentSession");

  if (appMode !== "interactive" && !session.model) {
    process.stderr.write(`${chalk.red(formatNoModelsAvailableMessage())}\n`);
    process.exit(1);
  }

  const startupBenchmark = isTruthyEnvFlag(process.env["SYPI_STARTUP_BENCHMARK"]);
  if (startupBenchmark && appMode !== "interactive") {
    process.stderr.write(
      `${chalk.red("Error: SYPI_STARTUP_BENCHMARK only supports interactive mode")}\n`,
    );
    process.exit(1);
  }

  // RPC refreshes catalogs here in the background; interactive mode starts its refresh after TUI initialization.
  if (!offlineMode && appMode === "rpc") {
    void modelRuntime.refresh().catch(() => {});
  }

  if (appMode === "rpc") {
    printTimings();
    await runRpcMode(runtime);
  } else if (appMode === "interactive") {
    const interactiveMode = new InteractiveMode(runtime, {
      migratedProviders,
      getNativeSelectionStatuses: options?.getNativeSelectionStatuses ?? nativeSelectionStatuses,
      getToolResolutionStatuses: options?.getToolResolutionStatuses ?? toolResolutionReports,
      initialMessages: remainingMessages,
      ...(modelFallbackMessage === undefined ? {} : { modelFallbackMessage }),
      ...(autoTrustOnReloadCwd === undefined ? {} : { autoTrustOnReloadCwd }),
      ...(initialMessage === undefined ? {} : { initialMessage }),
      ...(initialImages === undefined ? {} : { initialImages }),
      ...(parsed.verbose === undefined ? {} : { verbose: parsed.verbose }),
      ...(telemetryWiring === undefined ? {} : { telemetry: telemetryWiring.interactive }),
    });
    if (startupBenchmark) {
      await interactiveMode.init();
      time("interactiveMode.init");
      // Give the TUI's stdin handler a brief chance to consume terminal query replies
      // (Kitty keyboard protocol, device attributes, cell size) before restoring the terminal.
      await new Promise((resolve) => setTimeout(resolve, 150));
      interactiveMode.stop();
      stopThemeWatcher();
      printTimings();
      if (process.stdout.writableLength > 0) {
        await new Promise<void>((resolve) => process.stdout.once("drain", resolve));
      }
      if (process.stderr.writableLength > 0) {
        await new Promise<void>((resolve) => process.stderr.once("drain", resolve));
      }
      return;
    }

    printTimings();
    await interactiveMode.run();
  } else {
    printTimings();
    const exitCode = await runPrintMode(runtime, {
      mode: toPrintOutputMode(appMode),
      messages: remainingMessages,
      ...(initialMessage === undefined ? {} : { initialMessage }),
      ...(initialImages === undefined ? {} : { initialImages }),
    });
    stopThemeWatcher();
    restoreStdout();
    if (exitCode !== 0) {
      process.exitCode = exitCode;
    }
    return;
  }
}
