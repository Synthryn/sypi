import { boolSetting, intSetting, textSetting, type ReadSetting } from "../registry.ts";
import { composerGhostText } from "./plugin-ghost.ts";
import { composerCutFilesLabel, composerQuitArmedLabel } from "./composer.ts";
import { environmentLocale } from "./environment.ts";

const ui = (group: string, label: string) => ({ tab: "Composer", group, label });
const prefixPattern = /^\S$/u;

const argEnabled = boolSetting({
  id: "composer.argEnabled",
  default: true,
  description:
    "Complete the argument of a command as you type it: models, themes, folders, reasoning levels and MCP servers.",
  ui: ui("Completion", "Argument completion"),
});
const argMaxResults = intSetting({
  id: "composer.argMaxResults",
  default: 50,
  min: 1,
  max: 500,
  description: "Most values the argument popover collects.",
  ui: ui("Completion", "Argument results"),
});
const refEnabled = boolSetting({
  id: "composer.refEnabled",
  default: true,
  description:
    "Typing the reference prefix and a number completes to an issue or pull request of the repository and attaches its text when you send. Needs a package that provides them.",
  ui: ui("References", "Issue references"),
});
const refPrefix = textSetting({
  id: "composer.refPrefix",
  default: "#",
  pattern: prefixPattern,
  expect: "one visible character",
  description: "Character that starts an issue or pull request number.",
  ui: ui("References", "Reference prefix"),
});
const refAddress = textSetting({
  id: "composer.refAddress",
  default: "",
  empty: true,
  pattern: /^[a-z0-9-]+$/u,
  expect: "an address kind name, or empty",
  description:
    "The address kind that lists issues and pull requests. Empty finds the enabled kind that offers both.",
  ui: ui("References", "Reference address kind"),
});
const refMaxResults = intSetting({
  id: "composer.refMaxResults",
  default: 30,
  min: 1,
  max: 200,
  description: "Most issues and pull requests each list is asked for.",
  ui: ui("References", "Reference results"),
});
const maxAttachedRefs = intSetting({
  id: "composer.maxAttachedRefs",
  default: 5,
  min: 1,
  max: 50,
  description: "Most issues and pull requests whose text one prompt attaches.",
  ui: ui("References", "Most references per prompt"),
});
const bareExit = boolSetting({
  id: "composer.bareExit",
  default: true,
  description:
    "Sending exit, quit or q as the very first message of a session quits instead of messaging the model.",
  ui: ui("Behaviour", "Bare exit"),
});
const modelEnabled = boolSetting({
  id: "composer.modelEnabled",
  default: true,
  description:
    "Typing the model prefix in a prompt completes to a model; picking one approves it for helpers and sub-agents of this session only. It never changes the model, provider or billing of the main conversation.",
  ui: ui("Completion", "Model completion"),
});
const modelPrefix = textSetting({
  id: "composer.modelPrefix",
  default: "^",
  pattern: prefixPattern,
  expect: "one visible character",
  description: "Character that starts a model name to approve for helpers and sub-agents.",
  ui: ui("Completion", "Model prefix"),
});

export const COMPOSER_INPUT_SETTINGS = [
  argEnabled,
  argMaxResults,
  refEnabled,
  refPrefix,
  refAddress,
  refMaxResults,
  maxAttachedRefs,
  bareExit,
  modelEnabled,
  modelPrefix,
] as const;

export interface ComposerInputConfig {
  /** `environment.locale`, for the counts in a chip; empty when unset. */
  readonly locale: string;
  readonly argEnabled: boolean;
  readonly argMaxResults: number;
  readonly refEnabled: boolean;
  readonly refPrefix: string;
  /** Empty: discovered from the enabled address kinds. */
  readonly refAddress: string;
  readonly refMaxResults: number;
  readonly maxAttachedRefs: number;
  readonly bareExit: boolean;
  readonly modelEnabled: boolean;
  readonly modelPrefix: string;
  /** Whether a package may offer a dimmed suggested message in the empty box. */
  readonly ghostText: boolean;
  readonly cutFilesLabel: string;
  readonly quitArmedLabel: string;
}

export function composerInputConfig(get: ReadSetting): ComposerInputConfig {
  return {
    locale: get(environmentLocale),
    argEnabled: get(argEnabled),
    argMaxResults: get(argMaxResults),
    refEnabled: get(refEnabled),
    refPrefix: get(refPrefix),
    refAddress: get(refAddress),
    refMaxResults: get(refMaxResults),
    maxAttachedRefs: get(maxAttachedRefs),
    bareExit: get(bareExit),
    modelEnabled: get(modelEnabled),
    modelPrefix: get(modelPrefix),
    ghostText: get(composerGhostText),
    cutFilesLabel: get(composerCutFilesLabel),
    quitArmedLabel: get(composerQuitArmedLabel),
  };
}
