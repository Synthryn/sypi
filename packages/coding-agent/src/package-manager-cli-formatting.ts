import chalk from "chalk";
import { APP_NAME, CONFIG_DIR_NAME } from "./config.ts";
import type { ConfiguredPackage } from "./core/package-manager.ts";

export type PackageCommand = "install" | "remove" | "update" | "list";

export const CONFIG_COMMAND_USAGE = `${APP_NAME} config [-l] [--approve|--no-approve]`;
export const PRESENTATION_COMMAND_USAGE = `${APP_NAME} presentation`;

export function getPackageCommandUsage(command: PackageCommand): string {
  switch (command) {
    case "install":
      return `${APP_NAME} install <source>... [-l] --accept-requirements [--approve|--no-approve]`;
    case "remove":
      return `${APP_NAME} remove <source> [-l] [--approve|--no-approve]`;
    case "update":
      return `${APP_NAME} update [source] [--extensions|--models|--extension <source>] [--approve|--no-approve]`;
    case "list":
      return `${APP_NAME} list [--approve|--no-approve]`;
  }
}

export function printConfigCommandHelp(): void {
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

export function printPackageCommandHelp(command: PackageCommand): void {
  switch (command) {
    case "install":
      process.stdout.write(`${chalk.bold("Usage:")}
  ${getPackageCommandUsage("install")}

Install one or more packages in command-line order and add successful packages to settings.

Options:
  -l, --local       Install project-locally (${CONFIG_DIR_NAME}/settings.json)
  --accept-requirements
                     Confirm this optional install may download and run third-party code
  -a, --approve     Trust project-local files for this command
  -na, --no-approve Ignore project-local files for this command

Examples:
  ${APP_NAME} install npm:@foo/bar --accept-requirements
  ${APP_NAME} install npm:@foo/bar npm:@foo/baz --accept-requirements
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

export function printPresentationCommandHelp(): void {
  process.stdout.write(
    `${chalk.bold("Usage:")}\n  ${PRESENTATION_COMMAND_USAGE}\n\nChoose terminal presentation settings.\n\n`,
  );
}

export function formatPackage(pkg: ConfiguredPackage): void {
  const display = pkg.filtered ? `${pkg.source} (filtered)` : pkg.source;
  process.stdout.write(`  ${display}\n`);
  if (pkg.installedPath) {
    process.stdout.write(`${chalk.dim(`    ${pkg.installedPath}`)}\n`);
  }
}
