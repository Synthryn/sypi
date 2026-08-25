import { parseHttpIdleTimeoutMs } from "./http-dispatcher.ts";
import {
  isFirstRunCompletion,
  isFirstRunModelSelection,
  isNonBlankString,
  type FirstRunModelSelection,
} from "./first-run.ts";
import type { Settings } from "./settings-types.ts";

export function parseTimeoutSetting(value: unknown, settingName: string): number | undefined {
  const timeoutMs = parseHttpIdleTimeoutMs(value);
  if (timeoutMs !== undefined) {
    return timeoutMs;
  }
  if (value !== undefined) {
    throw new Error(
      `settings: invalid ${settingName} - ${typeof value === "string" ? value : JSON.stringify(value)}`,
    );
  }
  return undefined;
}

export function getFirstRunRepairError(
  globalSettings: Settings,
  globalSettingsLoadError: Error | null,
): Error | undefined {
  if (globalSettingsLoadError) {
    return new Error(
      `settings: repair malformed global settings before continuing: ${globalSettingsLoadError.message}`,
    );
  }
  if (hasMalformedFirstRunCompletion(globalSettings)) {
    return new Error("settings: repair malformed first-run completion before continuing");
  }
  return undefined;
}

export function hasMalformedFirstRunCompletion(settings: Settings): boolean {
  return settings["firstRun"] !== undefined && !isFirstRunCompletion(settings["firstRun"]);
}

export function needsFirstRunRepair(
  globalSettings: Settings,
  globalSettingsLoadError: Error | null,
): boolean {
  return globalSettingsLoadError !== null || hasMalformedFirstRunCompletion(globalSettings);
}

export function validateFirstRunCompletionTimestamp(completedAt: number): void {
  if (!Number.isSafeInteger(completedAt) || completedAt < 0) {
    throw new Error("settings: first-run completion timestamp must be a non-negative safe integer");
  }
}

export function validateFirstRunTheme(theme: string): void {
  if (!isNonBlankString(theme)) {
    throw new Error("settings: first-run completion theme must be a non-empty string");
  }
}

export function validateFirstRunModelSelection(
  modelSelection: FirstRunModelSelection | undefined,
): void {
  if (modelSelection !== undefined && !isFirstRunModelSelection(modelSelection)) {
    throw new Error("settings: first-run model selection requires a provider and model");
  }
}
