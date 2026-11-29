import { PROJECTS_SETTINGS } from "./projects.ts";
import { homeConfig, HOME_SETTINGS, type HomeConfig } from "./home.ts";
import { intSetting, textSetting, type SettingDefinition } from "../registry.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Empty state", label });

export const emptyStateTitle = textSetting({
  id: "emptyState.title",
  default: "Welcome to SyPi",
  empty: true,
  description: "Heading of the welcome card shown while a conversation has no messages.",
  ui: ui("Title"),
});

export const emptyStateSuggestions = textSetting({
  id: "emptyState.suggestions",
  default:
    "Explain this codebase | Find and fix a bug | Write tests for a module | Review my recent changes",
  empty: true,
  description:
    "Suggestion chips on the welcome card, separated by |; choosing one fills the composer. Empty shows none.",
  ui: ui("Suggestions"),
});

export const emptyStateModel = textSetting({
  id: "emptyState.model",
  default: "Model: {model}",
  empty: true,
  description: "Model chip on the welcome card; {model} is the model in use.",
  ui: ui("Model chip"),
});

export const emptyStateChooseModel = textSetting({
  id: "emptyState.chooseModel",
  default: "Choose a model",
  empty: true,
  description: "Button on the welcome card while no model is selected; it opens the model picker.",
  ui: ui("Choose-model button"),
});

export const emptyStateMore = textSetting({
  id: "emptyState.more",
  default: "More",
  empty: true,
  description:
    "Chip that opens the rest of the suggestions when the landing has no room for all of them.",
  ui: ui("More chip"),
});

export const emptyStateLess = textSetting({
  id: "emptyState.less",
  default: "Less",
  empty: true,
  description: "Chip that folds the suggestions back to the ones that fit the landing.",
  ui: ui("Less chip"),
});

export const emptyStateHints = textSetting({
  id: "emptyState.hints",
  default: "Enter send  / commands  @ files  ctrl+shift+p palette",
  empty: true,
  description:
    "Key hints under the welcome card: entries separated by two spaces, each a key then its meaning.",
  ui: ui("Key hints"),
});

export const emptyStateWidth = intSetting({
  id: "emptyState.width",
  default: 64,
  min: 24,
  max: 200,
  description: "Widest the welcome card grows, in terminal columns.",
  ui: ui("Card width"),
});

export const EMPTY_STATE_SETTINGS = [
  emptyStateTitle,
  emptyStateSuggestions,
  emptyStateModel,
  emptyStateChooseModel,
  emptyStateMore,
  emptyStateLess,
  emptyStateHints,
  emptyStateWidth,
  ...HOME_SETTINGS,
  ...PROJECTS_SETTINGS,
] as const;

export interface EmptyStateConfig {
  readonly title: string;
  readonly suggestions: readonly string[];
  readonly model: string;
  readonly chooseModel: string;
  readonly more: string;
  readonly less: string;
  readonly hints: string;
  readonly width: number;
  readonly home: HomeConfig;
}

export function emptyStateConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): EmptyStateConfig {
  return {
    title: get(emptyStateTitle),
    suggestions: get(emptyStateSuggestions)
      .split("|")
      .map((part) => part.trim())
      .filter((part) => part !== ""),
    model: get(emptyStateModel),
    chooseModel: get(emptyStateChooseModel),
    more: get(emptyStateMore),
    less: get(emptyStateLess),
    hints: get(emptyStateHints),
    width: get(emptyStateWidth),
    home: homeConfig(get),
  };
}
