import { join } from "node:path";
import chalk from "chalk";
import { selectConfig } from "./cli/config-selector.ts";
import { selectPresentationProfile } from "./cli/presentation-profile-selector.ts";
import { installRequirementsNotice } from "./cli/install-requirements.ts";
import { createProjectTrustContext } from "./cli/project-trust.ts";
import { APP_NAME, getAgentDir } from "./config.ts";
import type { InlineExtension } from "./core/extensions/types.ts";
import { ModelRuntime } from "./core/model-runtime.ts";
import { DefaultPackageManager } from "./core/package-manager.ts";
import { type AppMode, resolveProjectTrusted } from "./core/project-trust.ts";
import { DefaultResourceLoader } from "./core/resource-loader.ts";
import { SettingsManager } from "./core/settings-manager.ts";
import { handleSelfUpdateCommand } from "./cli/self-update-command.ts";
import { hasTrustRequiringProjectResources, ProjectTrustStore } from "./core/trust-manager.ts";
import {
  lowercasePackageMessage,
  reportCaughtPackageError,
  reportPackageSettingsErrors,
  writePackageError,
  writePackageHint,
  writePackageWarning,
} from "./package-manager-diagnostics.ts";
import {
  CONFIG_COMMAND_USAGE,
  formatPackage,
  getPackageCommandUsage,
  printConfigCommandHelp,
  printPackageCommandHelp,
  printPresentationCommandHelp,
  PRESENTATION_COMMAND_USAGE,
  type PackageCommand,
} from "./package-manager-cli-formatting.ts";

export type { PackageCommand } from "./package-manager-cli-formatting.ts";

type UpdateTarget = { type: "extensions"; source?: string } | { type: "models" };

interface PackageCommandOptions {
  command: PackageCommand;
  source: string | undefined;
  sources: string[];
  updateTarget: UpdateTarget | undefined;
  local: boolean;
  projectTrustOverride: boolean | undefined;
  help: boolean;
  invalidOption: string | undefined;
  invalidArgument: string | undefined;
  missingOptionValue: string | undefined;
  conflictingOptions: string | undefined;
  selfUpdateRequested: boolean;
  acceptRequirements: boolean;
}

function parsePackageCommand(args: string[]): PackageCommandOptions | undefined {
  const [rawCommand, ...rest] = args;
  let command: PackageCommand | undefined;
  if (rawCommand === "uninstall") {
    command = "remove";
  } else if (
    rawCommand === "install" ||
    rawCommand === "remove" ||
    rawCommand === "update" ||
    rawCommand === "list"
  ) {
    command = rawCommand;
  }
  if (!command) {
    return undefined;
  }

  let local = false;
  let projectTrustOverride: boolean | undefined;
  let help = false;
  let invalidOption: string | undefined;
  let invalidArgument: string | undefined;
  let missingOptionValue: string | undefined;
  let conflictingOptions: string | undefined;
  let source: string | undefined;
  const sources: string[] = [];
  let selfFlag = false;
  let acceptRequirements = false;
  let extensionsFlag = false;
  let modelsFlag = false;
  let allFlag = false;
  let extensionFlagSource: string | undefined;

  for (let index = 0; index < rest.length; index++) {
    const arg = rest[index];
    if (arg === undefined) continue;
    if (arg === "-h" || arg === "--help") {
      help = true;
      continue;
    }

    if (arg === "-l" || arg === "--local") {
      if (command === "install" || command === "remove") {
        local = true;
      } else {
        invalidOption = invalidOption ?? arg;
      }
      continue;
    }

    if (arg === "--self") {
      if (command === "update") {
        selfFlag = true;
      } else {
        invalidOption = invalidOption ?? arg;
      }
      continue;
    }

    if (arg === "--extensions") {
      if (command === "update") {
        extensionsFlag = true;
      } else {
        invalidOption = invalidOption ?? arg;
      }
      continue;
    }

    if (arg === "--models") {
      if (command === "update") {
        modelsFlag = true;
      } else {
        invalidOption = invalidOption ?? arg;
      }
      continue;
    }

    if (arg === "--all") {
      if (command === "update") {
        allFlag = true;
      } else {
        invalidOption = invalidOption ?? arg;
      }
      continue;
    }

    if (arg === "--approve" || arg === "-a") {
      projectTrustOverride = true;
      continue;
    }

    if (arg === "--accept-requirements") {
      if (command === "install") {
        acceptRequirements = true;
      } else {
        invalidOption = invalidOption ?? arg;
      }
      continue;
    }

    if (arg === "--no-approve" || arg === "-na") {
      projectTrustOverride = false;
      continue;
    }

    if (arg === "--extension") {
      if (command !== "update") {
        invalidOption = invalidOption ?? arg;
        continue;
      }

      const value = rest[index + 1];
      if (!value || value.startsWith("-")) {
        missingOptionValue = missingOptionValue ?? arg;
      } else if (extensionFlagSource) {
        conflictingOptions = conflictingOptions ?? "--extension can only be provided once";
        index++;
      } else {
        extensionFlagSource = value;
        index++;
      }
      continue;
    }

    if (arg.startsWith("-")) {
      invalidOption = invalidOption ?? arg;
      continue;
    }

    if (command === "install") {
      sources.push(arg);
      source ??= arg;
    } else if (!source) {
      source = arg;
    } else {
      invalidArgument = invalidArgument ?? arg;
    }
  }

  let updateTarget: UpdateTarget | undefined;
  const selfUpdateRequested =
    command === "update" &&
    (selfFlag ||
      allFlag ||
      source === "self" ||
      (!source && !extensionsFlag && !modelsFlag && !extensionFlagSource));
  if (command === "update") {
    if (allFlag && (selfFlag || extensionsFlag || modelsFlag || extensionFlagSource)) {
      conflictingOptions =
        conflictingOptions ??
        "--all cannot be combined with --self, --extensions, --models, or --extension";
    }
    if (allFlag && source) {
      conflictingOptions =
        conflictingOptions ?? "--all cannot be combined with a positional source";
    }

    if (modelsFlag) {
      if (selfFlag || extensionsFlag || allFlag || extensionFlagSource) {
        conflictingOptions =
          conflictingOptions ??
          "--models cannot be combined with --self, --extensions, --all, or --extension";
      }
      if (source) {
        conflictingOptions =
          conflictingOptions ?? "--models cannot be combined with a positional source";
      }
      updateTarget = { type: "models" };
    } else if (extensionFlagSource) {
      if (selfFlag || extensionsFlag || allFlag) {
        conflictingOptions =
          conflictingOptions ??
          "--extension cannot be combined with --self, --extensions, or --all";
      }
      if (source) {
        conflictingOptions =
          conflictingOptions ?? "--extension cannot be combined with a positional source";
      }
      updateTarget = { type: "extensions", source: extensionFlagSource };
    } else if (source) {
      const sourceIsSelf = source === "self";
      if (sourceIsSelf) {
      } else {
        if (extensionsFlag || selfFlag || allFlag) {
          conflictingOptions =
            conflictingOptions ??
            "positional update targets cannot be combined with --self, --extensions, or --all";
        }
        updateTarget = { type: "extensions", source };
      }
    } else if (allFlag) {
    } else if (selfFlag && extensionsFlag) {
    } else if (selfFlag) {
    } else if (extensionsFlag) {
      updateTarget = { type: "extensions" };
    } else {
    }
  }

  return {
    command,
    source,
    sources,
    updateTarget,
    local,
    projectTrustOverride,
    help,
    invalidOption,
    invalidArgument,
    missingOptionValue,
    conflictingOptions,
    selfUpdateRequested,
    acceptRequirements,
  };
}

async function refreshModelCatalogs(agentDir: string): Promise<void> {
  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
    allowModelNetwork: false,
  });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const result = await modelRuntime.refresh({
      allowNetwork: true,
      force: true,
      signal: controller.signal,
    });
    if (result.aborted) {
      throw new Error("model catalog refresh timed out");
    }
    if (result.errors.size > 0) {
      const details = Array.from(
        result.errors,
        ([provider, error]) => `${provider}: ${error.message}`,
      ).join("; ");
      throw new Error(`could not refresh model catalogs: ${details}`);
    }
  } finally {
    clearTimeout(timeout);
  }
  process.stdout.write(`${chalk.green("Model catalogs refreshed")}\n`);
}

export interface PackageCommandRuntimeOptions {
  extensionFactories?: InlineExtension[];
}

interface CommandSettingsResult {
  settingsManager: SettingsManager;
  projectTrustWarnings: string[];
}

function getCommandAppMode(): AppMode {
  return process.stdin.isTTY && process.stdout.isTTY ? "interactive" : "print";
}

function reportProjectTrustWarnings(warnings: readonly string[]): void {
  for (const warning of warnings) {
    writePackageWarning(`project trust warning: ${lowercasePackageMessage(warning)}`);
  }
}

interface PackageInstallFailure {
  source: string;
  error: unknown;
}

interface PackageInstallResult {
  installed: string[];
  failures: PackageInstallFailure[];
}

async function installPackageSources(
  packageManager: DefaultPackageManager,
  sources: readonly string[],
  local: boolean,
): Promise<PackageInstallResult> {
  const installed: string[] = [];
  const failures: PackageInstallFailure[] = [];
  for (const source of sources) {
    try {
      await packageManager.installAndPersist(source, { local });
      installed.push(source);
    } catch (error: unknown) {
      failures.push({ source, error });
    }
  }
  return { installed, failures };
}

function packageInstallErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || "unknown error";
  }
  return String(error);
}

function packageCount(count: number): string {
  return String(count) + " package" + (count === 1 ? "" : "s");
}

async function createCommandSettingsManager(options: {
  cwd: string;
  agentDir: string;
  projectTrustOverride?: boolean;
  useSavedProjectTrustOnly?: boolean;
  extensionFactories?: InlineExtension[];
}): Promise<CommandSettingsResult> {
  const settingsManager = SettingsManager.create(options.cwd, options.agentDir, {
    projectTrusted: false,
  });
  const projectTrustWarnings: string[] = [];
  const trustStore = new ProjectTrustStore(options.agentDir);
  if (options.useSavedProjectTrustOnly) {
    const savedProjectTrusted = trustStore.get(options.cwd) === true;
    settingsManager.setProjectTrusted(options.projectTrustOverride ?? savedProjectTrusted);
    return { settingsManager, projectTrustWarnings };
  }

  const appMode = getCommandAppMode();
  const extensionsResult =
    options.projectTrustOverride === undefined && hasTrustRequiringProjectResources(options.cwd)
      ? await new DefaultResourceLoader({
          cwd: options.cwd,
          agentDir: options.agentDir,
          settingsManager,
          ...(options.extensionFactories === undefined
            ? {}
            : { extensionFactories: options.extensionFactories }),
        }).loadProjectTrustExtensions()
      : undefined;
  for (const error of extensionsResult?.errors ?? []) {
    projectTrustWarnings.push(`failed to load extension "${error.path}": ${error.error}`);
  }

  const projectTrusted = await resolveProjectTrusted({
    cwd: options.cwd,
    trustStore,
    ...(options.projectTrustOverride === undefined
      ? {}
      : { trustOverride: options.projectTrustOverride }),
    defaultProjectTrust: settingsManager.getDefaultProjectTrust(),
    ...(extensionsResult === undefined ? {} : { extensionsResult }),
    projectTrustContext: createProjectTrustContext({
      cwd: options.cwd,
      mode: appMode,
      settingsManager,
      hasUI: appMode === "interactive",
    }),
    onExtensionError: (message) => projectTrustWarnings.push(message),
  });
  settingsManager.setProjectTrusted(projectTrusted);
  return { settingsManager, projectTrustWarnings };
}

export async function handleConfigCommand(
  args: string[],
  runtimeOptions: PackageCommandRuntimeOptions = {},
): Promise<boolean> {
  const [command, ...rest] = args;
  if (command !== "config") {
    return false;
  }

  if (rest.includes("-h") || rest.includes("--help")) {
    printConfigCommandHelp();
    return true;
  }

  let local = false;
  let projectTrustOverride: boolean | undefined;
  for (const arg of rest) {
    if (arg === "-l" || arg === "--local") {
      local = true;
    } else if (arg === "-a" || arg === "--approve") {
      projectTrustOverride = true;
    } else if (arg === "-na" || arg === "--no-approve") {
      projectTrustOverride = false;
    } else if (arg.startsWith("-")) {
      writePackageError(`unknown option ${arg} for "config"`);
      writePackageHint(`use "${APP_NAME} --help" or "${CONFIG_COMMAND_USAGE}"`);
      process.exitCode = 1;
      return true;
    } else {
      writePackageError(`unexpected argument ${arg}`);
      writePackageHint(`usage: ${CONFIG_COMMAND_USAGE}`);
      process.exitCode = 1;
      return true;
    }
  }

  const cwd = process.cwd();
  const agentDir = getAgentDir();
  const { settingsManager, projectTrustWarnings } = await createCommandSettingsManager({
    cwd,
    agentDir,
    ...(projectTrustOverride === undefined ? {} : { projectTrustOverride }),
    ...(runtimeOptions.extensionFactories === undefined
      ? {}
      : { extensionFactories: runtimeOptions.extensionFactories }),
  });
  reportProjectTrustWarnings(projectTrustWarnings);
  if (local && !settingsManager.isProjectTrusted()) {
    writePackageError("project is not trusted; use --approve to modify local resource config");
    process.exitCode = 1;
    return true;
  }
  reportPackageSettingsErrors(settingsManager, "config");
  const globalSettingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
  const globalResolvedPaths = await new DefaultPackageManager({
    cwd,
    agentDir,
    settingsManager: globalSettingsManager,
  }).resolve();
  const projectResolvedPaths = settingsManager.isProjectTrusted()
    ? await new DefaultPackageManager({ cwd, agentDir, settingsManager }).resolve()
    : globalResolvedPaths;

  await selectConfig({
    resolvedPaths: { global: globalResolvedPaths, project: projectResolvedPaths },
    settingsManager,
    cwd,
    agentDir,
    writeScope: local ? "project" : "global",
    projectModeAvailable: settingsManager.isProjectTrusted(),
  });

  process.exit(0);
}

/** Handle standalone presentation settings before the model runtime starts. */
export async function handlePresentationCommand(
  args: string[],
  runtimeOptions: PackageCommandRuntimeOptions = {},
): Promise<boolean> {
  const [command, ...rest] = args;
  if (command !== "--presentation") return false;
  if (rest.includes("-h") || rest.includes("--help")) {
    printPresentationCommandHelp();
    return true;
  }
  if (rest.length > 0) {
    writePackageError(`unexpected presentation choice ${rest[0]}`);
    writePackageHint(`usage: ${PRESENTATION_COMMAND_USAGE}`);
    process.exitCode = 2;
    return true;
  }
  const cwd = process.cwd();
  const agentDir = getAgentDir();
  const { settingsManager, projectTrustWarnings } = await createCommandSettingsManager({
    cwd,
    agentDir,
    ...(runtimeOptions.extensionFactories === undefined
      ? {}
      : { extensionFactories: runtimeOptions.extensionFactories }),
  });
  reportProjectTrustWarnings(projectTrustWarnings);
  reportPackageSettingsErrors(settingsManager, "presentation");
  await selectPresentationProfile({
    cwd,
    agentDir,
    projectTrusted: settingsManager.isProjectTrusted(),
    settingsManager,
  });
  return true;
}

export async function handlePackageCommand(
  args: string[],
  runtimeOptions: PackageCommandRuntimeOptions = {},
): Promise<boolean> {
  const options = parsePackageCommand(args);
  if (!options) {
    return false;
  }

  if (options.help) {
    printPackageCommandHelp(options.command);
    return true;
  }
  if (options.command === "update" && options.selfUpdateRequested) {
    return handleSelfUpdateCommand();
  }

  if (options.invalidOption) {
    writePackageError(`unknown option ${options.invalidOption} for "${options.command}"`);
    writePackageHint(`use "${APP_NAME} --help" or "${getPackageCommandUsage(options.command)}"`);
    process.exitCode = 1;
    return true;
  }

  if (options.missingOptionValue) {
    writePackageError(`missing value for ${options.missingOptionValue}`);
    writePackageHint(`usage: ${getPackageCommandUsage(options.command)}`);
    process.exitCode = 1;
    return true;
  }

  if (options.invalidArgument) {
    writePackageError(`unexpected argument ${options.invalidArgument}`);
    writePackageHint(`usage: ${getPackageCommandUsage(options.command)}`);
    process.exitCode = 1;
    return true;
  }

  if (options.conflictingOptions) {
    writePackageError(lowercasePackageMessage(options.conflictingOptions));
    writePackageHint(`usage: ${getPackageCommandUsage(options.command)}`);
    process.exitCode = 1;
    return true;
  }

  const source = options.source;
  if (options.command === "install" && options.sources.length === 0) {
    writePackageError("missing install source");
    writePackageHint("usage: " + getPackageCommandUsage(options.command));
    process.exitCode = 1;
    return true;
  }
  if (options.command === "remove" && !source) {
    writePackageError(`missing ${options.command} source`);
    writePackageHint(`usage: ${getPackageCommandUsage(options.command)}`);
    process.exitCode = 1;
    return true;
  }
  if (options.command === "install") {
    for (const installSource of options.sources) {
      writePackageWarning(
        lowercasePackageMessage(installRequirementsNotice(process.cwd(), installSource)),
      );
    }
  }
  if (options.command === "install" && !options.acceptRequirements) {
    writePackageError(
      "optional install not confirmed; review the source, then rerun with --accept-requirements",
    );
    process.exitCode = 1;
    return true;
  }

  if (options.command === "update" && options.updateTarget?.type === "models") {
    try {
      await refreshModelCatalogs(getAgentDir());
    } catch (error: unknown) {
      reportCaughtPackageError(error, "update models");
      process.exitCode = 1;
    }
    return true;
  }

  const cwd = process.cwd();
  const agentDir = getAgentDir();
  const writesProjectPackageConfig =
    (options.command === "install" || options.command === "remove") && options.local;
  const { settingsManager, projectTrustWarnings } = await createCommandSettingsManager({
    cwd,
    agentDir,
    ...(options.projectTrustOverride === undefined
      ? {}
      : { projectTrustOverride: options.projectTrustOverride }),
    useSavedProjectTrustOnly: options.command === "update",
    ...(runtimeOptions.extensionFactories === undefined
      ? {}
      : { extensionFactories: runtimeOptions.extensionFactories }),
  });
  reportProjectTrustWarnings(projectTrustWarnings);
  if (!settingsManager.isProjectTrusted() && writesProjectPackageConfig) {
    writePackageError("project is not trusted; use --approve to modify local package config");
    process.exitCode = 1;
    return true;
  }
  reportPackageSettingsErrors(settingsManager, options.command);

  const packageManager = new DefaultPackageManager({ cwd, agentDir, settingsManager });

  packageManager.setProgressCallback((event) => {
    if (event.type === "start") {
      process.stdout.write(chalk.dim(`${event.message}\n`));
    }
  });

  try {
    switch (options.command) {
      case "install": {
        if (source === undefined) throw new Error("missing package source");
        const result = await installPackageSources(packageManager, options.sources, options.local);
        if (options.sources.length === 1) {
          const failure = result.failures[0];
          if (failure !== undefined) {
            reportCaughtPackageError(failure.error, options.command);
            process.exitCode = 1;
            return true;
          }
          process.stdout.write(`${chalk.green(`Installed ${options.sources[0]}`)}\n`);
          return true;
        }
        if (result.installed.length > 0) {
          process.stdout.write(
            `${chalk.green(`Installed ${packageCount(result.installed.length)}: ${result.installed.join(", ")}`)}\n`,
          );
        }
        if (result.failures.length > 0) {
          const details = result.failures
            .map(
              ({ source: failedSource, error }) =>
                `${failedSource}: ${packageInstallErrorMessage(error)}`,
            )
            .join("; ");
          writePackageError(
            `failed to install ${packageCount(result.failures.length)}: ${details}`,
          );
          process.exitCode = 1;
        }
        return true;
      }

      case "remove": {
        if (source === undefined) throw new Error("missing package source");
        const removed = await packageManager.removeAndPersist(source, { local: options.local });
        if (!removed) {
          writePackageError(`no matching package found for ${source}`);
          process.exitCode = 1;
          return true;
        }
        process.stdout.write(`${chalk.green(`Removed ${source}`)}\n`);
        return true;
      }

      case "list": {
        const configuredPackages = packageManager.listConfiguredPackages();
        const userPackages = configuredPackages.filter((pkg) => pkg.scope === "user");
        const projectPackages = configuredPackages.filter((pkg) => pkg.scope === "project");

        if (configuredPackages.length === 0) {
          process.stdout.write(`${chalk.dim("No packages installed.")}\n`);
          return true;
        }

        if (userPackages.length > 0) {
          process.stdout.write(`${chalk.bold("User packages:")}\n`);
          for (const pkg of userPackages) {
            formatPackage(pkg);
          }
        }

        if (projectPackages.length > 0) {
          if (userPackages.length > 0) process.stdout.write("\n");
          process.stdout.write(`${chalk.bold("Project packages:")}\n`);
          for (const pkg of projectPackages) {
            formatPackage(pkg);
          }
        }

        return true;
      }

      case "update": {
        const target = options.updateTarget;
        if (!target) {
          throw new Error("missing update target");
        }
        if (target.type === "extensions") {
          const updateSource = target.source;
          await packageManager.update(updateSource);
          if (updateSource) {
            process.stdout.write(`${chalk.green(`Updated ${updateSource}`)}\n`);
          } else {
            process.stdout.write(`${chalk.green("Updated packages")}\n`);
          }
        }
        return true;
      }
    }
  } catch (error: unknown) {
    reportCaughtPackageError(error, options.command);
    process.exitCode = 1;
    return true;
  }
}
