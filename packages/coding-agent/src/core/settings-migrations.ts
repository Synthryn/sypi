import {
  FIRST_RUN_SCENE_REVISION,
  createFirstRunAnswers,
  firstRunModelSelectionFromSettings,
  isFirstRunCompletion,
  isNonBlankString,
  isRecord,
} from "./first-run.ts";
import type { Settings } from "./settings-types.ts";

const TELEMETRY_PACKAGE = /^(?:npm:)?@synthryn\/sypi-telemetry(?:@[^/]+)?$/u;

function telemetryPackageSource(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!isRecord(value) || typeof value["source"] !== "string") return undefined;
  return value["source"];
}

function migrateTelemetryPackage(settings: Record<string, unknown>): void {
  const packages = settings["packages"];
  if (!Array.isArray(packages)) return;
  const retained = packages.filter((entry) => {
    const source = telemetryPackageSource(entry);
    return source === undefined || !TELEMETRY_PACKAGE.test(source);
  });
  if (retained.length === packages.length) return;
  settings["packages"] = retained;
  if (settings["enableTelemetry"] === undefined) settings["enableTelemetry"] = true;
}

/** Deep merge settings: project/overrides take precedence, nested objects merge recursively */
export function deepMergeSettings(base: Settings, overrides: Settings): Settings {
  const result: Settings = { ...base };

  for (const key of Object.keys(overrides) as (keyof Settings)[]) {
    const overrideValue = overrides[key];
    const baseValue = base[key];

    if (overrideValue === undefined) {
      continue;
    }

    // For nested objects, merge recursively
    if (
      typeof overrideValue === "object" &&
      overrideValue !== null &&
      !Array.isArray(overrideValue) &&
      typeof baseValue === "object" &&
      baseValue !== null &&
      !Array.isArray(baseValue)
    ) {
      (result as Record<string, unknown>)[key] = { ...baseValue, ...overrideValue };
    } else {
      // For primitives and arrays, override value wins
      (result as Record<string, unknown>)[key] = overrideValue;
    }
  }

  return result;
}

/** Migrate old settings format to new format */
export function migrateSettings(settings: Record<string, unknown>): Settings {
  delete settings["enabledModels"];
  delete settings["trackingId"];

  if (Object.hasOwn(settings, "extensions")) {
    const legacyExtensions = settings["extensions"];
    if (!Array.isArray(legacyExtensions)) {
      throw new Error("settings: extensions must migrate to package sources in packages");
    }

    const packages = Array.isArray(settings["packages"]) ? [...settings["packages"]] : [];
    for (const entry of legacyExtensions) {
      if (
        typeof entry !== "string" ||
        entry.length === 0 ||
        entry.startsWith("+") ||
        entry.startsWith("-") ||
        entry.startsWith("!")
      ) {
        throw new Error(
          "settings: extensions contain an unsupported path or pattern - install the extension package and use its profile gate",
        );
      }
      const alreadyConfigured = packages.some(
        (candidate) =>
          candidate === entry ||
          (isRecord(candidate) &&
            typeof candidate["source"] === "string" &&
            candidate["source"] === entry),
      );
      if (!alreadyConfigured) packages.push(entry);
    }
    settings["packages"] = packages;
    delete settings["extensions"];
  }

  migrateTelemetryPackage(settings);

  // Migrate queueMode -> steeringMode
  if ("queueMode" in settings && !("steeringMode" in settings)) {
    settings["steeringMode"] = settings["queueMode"];
    delete settings["queueMode"];
  }

  // Migrate legacy websockets boolean -> transport enum
  if (!("transport" in settings) && typeof settings["websockets"] === "boolean") {
    settings["transport"] = settings["websockets"] ? "websocket" : "sse";
    delete settings["websockets"];
  }

  // Migrate old skills object format to new array format
  if (
    "skills" in settings &&
    typeof settings["skills"] === "object" &&
    settings["skills"] !== null &&
    !Array.isArray(settings["skills"])
  ) {
    const skillsSettings = settings["skills"] as {
      enableSkillCommands?: boolean;
      customDirectories?: unknown;
    };
    if (
      skillsSettings.enableSkillCommands !== undefined &&
      settings["enableSkillCommands"] === undefined
    ) {
      settings["enableSkillCommands"] = skillsSettings.enableSkillCommands;
    }
    if (
      Array.isArray(skillsSettings.customDirectories) &&
      skillsSettings.customDirectories.length > 0
    ) {
      settings["skills"] = skillsSettings.customDirectories;
    } else {
      delete settings["skills"];
    }
  }

  // Migrate retry.maxDelayMs -> retry.provider.maxRetryDelayMs
  if (
    "retry" in settings &&
    typeof settings["retry"] === "object" &&
    settings["retry"] !== null &&
    !Array.isArray(settings["retry"])
  ) {
    const retrySettings = settings["retry"] as Record<string, unknown>;
    const providerSettings =
      typeof retrySettings["provider"] === "object" && retrySettings["provider"] !== null
        ? (retrySettings["provider"] as Record<string, unknown>)
        : undefined;
    if (
      typeof retrySettings["maxDelayMs"] === "number" &&
      (providerSettings?.["maxRetryDelayMs"] === undefined ||
        providerSettings?.["maxRetryDelayMs"] === null)
    ) {
      retrySettings["provider"] = {
        ...providerSettings,
        maxRetryDelayMs: retrySettings["maxDelayMs"],
      };
    }
    delete retrySettings["maxDelayMs"];
  }

  const firstRun = settings["firstRun"];
  if (isFirstRunCompletion(firstRun) && isRecord(firstRun)) {
    const receipt: Record<string, unknown> = { ...firstRun };
    if (
      receipt["sceneRevision"] === undefined &&
      receipt["revision"] === FIRST_RUN_SCENE_REVISION
    ) {
      receipt["sceneRevision"] = FIRST_RUN_SCENE_REVISION;
      delete receipt["revision"];
    }
    const outcome = receipt["outcome"] ?? "completed";
    if (
      outcome === "completed" &&
      receipt["answers"] === undefined &&
      isNonBlankString(settings["theme"])
    ) {
      receipt["answers"] = createFirstRunAnswers(
        settings["theme"],
        settings["enableAnalytics"] === true,
        firstRunModelSelectionFromSettings(settings as Settings),
      );
    }
    settings["firstRun"] = receipt;
  }

  return settings as Settings;
}
