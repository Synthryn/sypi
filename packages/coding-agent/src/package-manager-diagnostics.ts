import chalk from "chalk";
import type { SettingsManager } from "./core/settings-manager.ts";

function packageDiagnostic(message: string): string {
  return `package: ${message}`;
}

export function lowercasePackageMessage(message: string): string {
  const normalized =
    message.length === 0 ? message : `${message.charAt(0).toLowerCase()}${message.slice(1)}`;
  return normalized.endsWith(".") ? normalized.slice(0, -1) : normalized;
}

export function writePackageError(message: string): void {
  process.stderr.write(`${chalk.red(packageDiagnostic(message))}\n`);
}

export function writePackageHint(message: string): void {
  process.stderr.write(`${chalk.dim(packageDiagnostic(message))}\n`);
}

export function writePackageWarning(message: string): void {
  process.stderr.write(`${chalk.yellow(packageDiagnostic(message))}\n`);
}

export function reportCaughtPackageError(error: unknown, context: string): void {
  if (error instanceof Error) {
    process.stderr.write(`${chalk.yellow(error.message)}\n`);
    return;
  }
  writePackageError(`${context} failed`);
}

export function reportPackageSettingsErrors(
  settingsManager: SettingsManager,
  context: string,
): void {
  for (const { error, scope } of settingsManager.drainErrors()) {
    writePackageWarning(`${context} ${scope} settings warning: ${error.message}`);
  }
}
