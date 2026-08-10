import { join } from "node:path";
import chalk from "chalk";
import { selectConfig } from "./cli/config-selector.ts";
import { selectPresentationProfile } from "./cli/presentation-profile-selector.ts";
import { installRequirementsNotice } from "./cli/install-requirements.ts";
import { createProjectTrustContext } from "./cli/project-trust.ts";
import { APP_NAME, CONFIG_DIR_NAME, getAgentDir } from "./config.ts";
import type { InlineExtension } from "./core/extensions/types.ts";
import { ModelRuntime } from "./core/model-runtime.ts";
import { DefaultPackageManager, type ConfiguredPackage } from "./core/package-manager.ts";
import { type AppMode, resolveProjectTrusted } from "./core/project-trust.ts";
import { DefaultResourceLoader } from "./core/resource-loader.ts";
import { SettingsManager } from "./core/settings-manager.ts";
import { handleSelfUpdateCommand } from "./cli/self-update-command.ts";
import { hasTrustRequiringProjectResources, ProjectTrustStore } from "./core/trust-manager.ts";

export type PackageCommand = "install" | "remove" | "update" | "list";

type UpdateTarget = { type: "extensions"; source?: string } | { type: "models" };

interface PackageCommandOptions {
  command: PackageCommand;
  source: string | undefined;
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

function packageDiagnostic(message: string): string {
  return `package: ${message}`;
}

function lowercaseInitial(message: string): string {
  const normalized =
    message.length === 0 ? message : `${message.charAt(0).toLowerCase()}${message.slice(1)}`;
  return normalized.endsWith(".") ? normalized.slice(0, -1) : normalized;
}

function reportCaughtError(error: unknown, context: string): void {
  if (error instanceof Error) {
    process.stderr.write(`${chalk.yellow(error.message)}\n`);
    return;
  }
  process.stderr.write(`${chalk.red(packageDiagnostic(`${context} failed`))}\n`);
}

function reportSettingsErrors(settingsManager: SettingsManager, context: string): void {
  const errors = settingsManager.drainErrors();
  for (const { error, scope } of errors) {
    process.stderr.write(
      `${chalk.yellow(
        packageDiagnostic(`${context} ${scope} settings warning: ${error.message}`),
      )}\n`,
    );
  }
}

function getPackageCommandUsage(command: PackageCommand): string {
  switch (command) {
    case "install":
      return `${APP_NAME} install <source> [-l] --accept-requirements [--approve|--no-approve]`;
    case "remove":
      return `${APP_NAME} remove <source> [-l] [--approve|--no-approve]`;
    case "update":
      return `${APP_NAME} update [source] [--extensions|--models|--extension <source>] [--approve|--no-approve]`;
    case "list":
      return `${APP_NAME} list [--approve|--no-approve]`;
  }
}

const CONFIG_COMMAND_USAGE = `${APP_NAME} config [-l] [--approve|--no-approve]`;
const PRESENTATION_COMMAND_USAGE = `${APP_NAME} presentation`;

function printConfigCommandHelp(): void {
  process.stdout.write(`${chalk.bold("Usage:")}
  ${CONFIG_COMMAND_USAGE}

Open the resource configuration TUI to enable or disable package resources.
Without -l, starts in global settings (~/${CONFIG_DIR_NAME}/agent/settings.json).
Press Tab in the TUI to switch between global and project-local modes.

Options:
  -l, --local       Edit project overrides (${CONFIG_DIR_NAME}/settings.json)
  -a, --approve     Trust project-local files for this command with -l
  -na, --no-approve Ignore project-local files for this command with -l
`);
}

function printPackageCommandHelp(command: PackageCommand): void {
  switch (command) {
    case "install":
      process.stdout.write(`${chalk.bold("Usage:")}
  ${getPackageCommandUsage("install")}

Install a package and add it to settings.

Options:
  -l, --local       Install project-locally (${CONFIG_DIR_NAME}/settings.json)
  --accept-requirements
                     Confirm this optional install may download and run third-party code
  -a, --approve     Trust project-local files for this command
  -na, --no-approve Ignore project-local files for this command

Examples:
  ${APP_NAME} install npm:@foo/bar --accept-requirements
  ${APP_NAME} install git:github.com/user/repo --accept-requirements
  ${APP_NAME} install git:git@github.com:user/repo --accept-requirements
  ${APP_NAME} install https://github.com/user/repo --accept-requirements
  ${APP_NAME} install ssh://git@github.com/user/repo --accept-requirements
  ${APP_NAME} install ./local/path --accept-requirements
`);
      return;

    case "remove":
      process.stdout.write(`${chalk.bold("Usage:")}
  ${getPackageCommandUsage("remove")}

Remove a package and its source from settings.
Alias: ${APP_NAME} uninstall <source> [-l]

Options:
  -l, --local       Remove from project settings (${CONFIG_DIR_NAME}/settings.json)
  -a, --approve     Trust project-local files for this command
  -na, --no-approve Ignore project-local files for this command

Examples:
  ${APP_NAME} remove npm:@foo/bar
  ${APP_NAME} uninstall npm:@foo/bar
`);
      return;

    case "update":
      process.stdout.write(`${chalk.bold("Usage:")}
  ${getPackageCommandUsage("update")}

Update installed packages or model catalogs.
With no target, updates the sypi install itself.

Options:
  --extensions            Update installed packages only
  --models                Refresh model catalogs only
  --extension <source>    Update one package only
  -a, --approve           Trust project-local files for this command
  -na, --no-approve       Ignore project-local files for this command

Short forms:
  ${APP_NAME} update --models       Refresh model catalogs only
  ${APP_NAME} update --extensions   Update all installed packages
  ${APP_NAME} update <source>       Update one package
`);
      return;

    case "list":
      process.stdout.write(`${chalk.bold("Usage:")}
  ${getPackageCommandUsage("list")}

List installed packages from user and project settings.

Options:
  -a, --approve      Trust project-local files for this command
  -na, --no-approve  Ignore project-local files for this command
`);
      return;
  }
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

    if (!source) {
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
    process.stderr.write(
      `${chalk.yellow(packageDiagnostic(`project trust warning: ${lowercaseInitial(warning)}`))}\n`,
    );
  }
}

function formatPackage(pkg: ConfiguredPackage): void {
  const display = pkg.filtered ? `${pkg.source} (filtered)` : pkg.source;
  process.stdout.write(`  ${display}\n`);
  if (pkg.installedPath) {
    process.stdout.write(`${chalk.dim(`    ${pkg.installedPath}`)}\n`);
  }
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
      process.stderr.write(
        `${chalk.red(packageDiagnostic(`unknown option ${arg} for "config"`))}\n`,
      );
      process.stderr.write(
        `${chalk.dim(packageDiagnostic(`use "${APP_NAME} --help" or "${CONFIG_COMMAND_USAGE}"`))}\n`,
      );
      process.exitCode = 1;
      return true;
    } else {
      process.stderr.write(`${chalk.red(packageDiagnostic(`unexpected argument ${arg}`))}\n`);
      process.stderr.write(`${chalk.dim(packageDiagnostic(`usage: ${CONFIG_COMMAND_USAGE}`))}\n`);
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
    process.stderr.write(
      `${chalk.red(
        packageDiagnostic("project is not trusted; use --approve to modify local resource config"),
      )}\n`,
    );
    process.exitCode = 1;
    return true;
  }
  reportSettingsErrors(settingsManager, "config");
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
    process.stdout.write(
      `${chalk.bold("Usage:")}\n  ${PRESENTATION_COMMAND_USAGE}\n\nChoose terminal presentation settings.\n\n`,
    );
    return true;
  }
  if (rest.length > 0) {
    process.stderr.write(
      `${chalk.red(packageDiagnostic(`unexpected presentation choice ${rest[0]}`))}\n`,
    );
    process.stderr.write(
      `${chalk.dim(packageDiagnostic(`usage: ${PRESENTATION_COMMAND_USAGE}`))}\n`,
    );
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
  reportSettingsErrors(settingsManager, "presentation");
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
    process.stderr.write(
      `${chalk.red(
        packageDiagnostic(`unknown option ${options.invalidOption} for "${options.command}"`),
      )}\n`,
    );
    process.stderr.write(
      `${chalk.dim(
        packageDiagnostic(
          `use "${APP_NAME} --help" or "${getPackageCommandUsage(options.command)}"`,
        ),
      )}\n`,
    );
    process.exitCode = 1;
    return true;
  }

  if (options.missingOptionValue) {
    process.stderr.write(
      `${chalk.red(packageDiagnostic(`missing value for ${options.missingOptionValue}`))}\n`,
    );
    process.stderr.write(
      `${chalk.dim(packageDiagnostic(`usage: ${getPackageCommandUsage(options.command)}`))}\n`,
    );
    process.exitCode = 1;
    return true;
  }

  if (options.invalidArgument) {
    process.stderr.write(
      `${chalk.red(packageDiagnostic(`unexpected argument ${options.invalidArgument}`))}\n`,
    );
    process.stderr.write(
      `${chalk.dim(packageDiagnostic(`usage: ${getPackageCommandUsage(options.command)}`))}\n`,
    );
    process.exitCode = 1;
    return true;
  }

  if (options.conflictingOptions) {
    process.stderr.write(
      `${chalk.red(packageDiagnostic(lowercaseInitial(options.conflictingOptions)))}\n`,
    );
    process.stderr.write(
      `${chalk.dim(packageDiagnostic(`usage: ${getPackageCommandUsage(options.command)}`))}\n`,
    );
    process.exitCode = 1;
    return true;
  }

  const source = options.source;
  if ((options.command === "install" || options.command === "remove") && !source) {
    process.stderr.write(`${chalk.red(packageDiagnostic(`missing ${options.command} source`))}\n`);
    process.stderr.write(
      `${chalk.dim(packageDiagnostic(`usage: ${getPackageCommandUsage(options.command)}`))}\n`,
    );
    process.exitCode = 1;
    return true;
  }
  if (options.command === "install" && source !== undefined) {
    process.stderr.write(
      `${chalk.yellow(
        packageDiagnostic(lowercaseInitial(installRequirementsNotice(process.cwd(), source))),
      )}\n`,
    );
  }
  if (options.command === "install" && !options.acceptRequirements) {
    process.stderr.write(
      `${chalk.red(
        packageDiagnostic(
          "optional install not confirmed; review the source, then rerun with --accept-requirements",
        ),
      )}\n`,
    );
    process.exitCode = 1;
    return true;
  }

  if (options.command === "update" && options.updateTarget?.type === "models") {
    try {
      await refreshModelCatalogs(getAgentDir());
    } catch (error: unknown) {
      reportCaughtError(error, "update models");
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
    process.stderr.write(
      `${chalk.red(
        packageDiagnostic("project is not trusted; use --approve to modify local package config"),
      )}\n`,
    );
    process.exitCode = 1;
    return true;
  }
  reportSettingsErrors(settingsManager, options.command);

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
        await packageManager.installAndPersist(source, { local: options.local });
        process.stdout.write(`${chalk.green(`Installed ${source}`)}\n`);
        return true;
      }

      case "remove": {
        if (source === undefined) throw new Error("missing package source");
        const removed = await packageManager.removeAndPersist(source, { local: options.local });
        if (!removed) {
          process.stderr.write(
            `${chalk.red(packageDiagnostic(`no matching package found for ${source}`))}\n`,
          );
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
    reportCaughtError(error, options.command);
    process.exitCode = 1;
    return true;
  }
}
