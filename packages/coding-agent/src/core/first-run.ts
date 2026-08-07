import type { Settings } from "./settings-manager.ts";

export type FirstRunOutcome = "completed" | "skipped";

/** SyPi-owned first-run scene revision persisted with each new receipt. */
export const FIRST_RUN_SCENE_REVISION = 1;

/** Answers confirmed by the user in a completed first-run scene. */
export interface FirstRunAnswers {
  readonly theme: string;
  readonly shareAnalytics: boolean;
  readonly modelSelection?: FirstRunModelSelection;
}

/** The durable receipt from the core first-run setup. */
export interface FirstRunCompletion {
  readonly completedAt: number;
  readonly sceneRevision?: typeof FIRST_RUN_SCENE_REVISION;
  readonly outcome?: FirstRunOutcome;
  readonly answers?: FirstRunAnswers;
}

export interface FirstRunDefaults {
  readonly theme?: string;
  readonly shareAnalytics: boolean;
}

/** A verified provider/model pair selected during first-run setup. */
export interface FirstRunModelSelection {
  readonly provider: string;
  readonly model: string;
}

export type FirstRunState =
  | { readonly status: "pending"; readonly defaults: FirstRunDefaults }
  | { readonly status: "complete"; readonly completion: FirstRunCompletion }
  | { readonly status: "repair"; readonly error: Error };

export function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isFirstRunModelSelection(value: unknown): value is FirstRunModelSelection {
  if (!isRecord(value)) return false;
  return isNonBlankString(value["provider"]) && isNonBlankString(value["model"]);
}

export function isFirstRunAnswers(value: unknown): value is FirstRunAnswers {
  if (!isRecord(value)) return false;
  if (!isNonBlankString(value["theme"]) || typeof value["shareAnalytics"] !== "boolean")
    return false;
  return !("modelSelection" in value) || isFirstRunModelSelection(value["modelSelection"]);
}

export function isFirstRunCompletion(value: unknown): value is FirstRunCompletion {
  if (!isRecord(value) || !("completedAt" in value)) return false;
  if (
    typeof value["completedAt"] !== "number" ||
    !Number.isSafeInteger(value["completedAt"]) ||
    value["completedAt"] < 0
  ) {
    return false;
  }
  if ("sceneRevision" in value && value["sceneRevision"] !== FIRST_RUN_SCENE_REVISION) return false;
  if ("revision" in value && value["revision"] !== FIRST_RUN_SCENE_REVISION) return false;
  if ("outcome" in value && value["outcome"] !== "completed" && value["outcome"] !== "skipped") {
    return false;
  }
  if ("answers" in value && !isFirstRunAnswers(value["answers"])) return false;
  return !(value["outcome"] === "skipped" && "answers" in value);
}

export function firstRunModelSelectionFromSettings(
  settings: Settings,
): FirstRunModelSelection | undefined {
  if (!isNonBlankString(settings.defaultProvider) || !isNonBlankString(settings.defaultModel)) {
    return undefined;
  }
  return { provider: settings.defaultProvider, model: settings.defaultModel };
}

export function createFirstRunAnswers(
  theme: string,
  shareAnalytics: boolean,
  modelSelection?: FirstRunModelSelection,
): FirstRunAnswers {
  return {
    theme,
    shareAnalytics,
    ...(modelSelection === undefined ? {} : { modelSelection }),
  };
}

export function createCompletedFirstRunReceipt(
  completedAt: number,
  answers: FirstRunAnswers,
): FirstRunCompletion {
  return {
    completedAt,
    sceneRevision: FIRST_RUN_SCENE_REVISION,
    outcome: "completed",
    answers,
  };
}

export function createSkippedFirstRunReceipt(completedAt: number): FirstRunCompletion {
  return {
    completedAt,
    sceneRevision: FIRST_RUN_SCENE_REVISION,
    outcome: "skipped",
  };
}
