import { boolSetting, textSetting, type SettingDefinition } from "../registry.ts";
import { ONBOARDING_PROFILE_SETTINGS, onboardingProfileText } from "./onboarding-profile.ts";
import { onboardingBundleCompact, onboardingBundleWide } from "./bundles.ts";
import {
  ONBOARDING_UI_SETTINGS,
  onboardingCardRows,
  onboardingCardWidth,
  onboardingIntroMs,
  onboardingFoundRows,
  onboardingUiText,
} from "./onboarding-ui.ts";

const ui = (group: string, label: string) => ({
  tab: "Interface",
  group,
  label,
});
const STEP_IDS = "welcome|starter|import|provider|model|grants|bundles|theme|keys|done";
const IDS = new RegExp(`^(\\s*(${STEP_IDS})\\s*(,\\s*(${STEP_IDS})\\s*)*)?$`, "u");
const ACTIONS = /^(\s*[a-z][A-Za-z0-9.-]*\s*(,\s*[a-z][A-Za-z0-9.-]*\s*)*)?$/u;

export const onboardingDone = boolSetting({
  id: "onboarding.done",
  default: false,
  scopes: ["global", "live"],
  description:
    "The first-run flow was finished or skipped. It is not shown again once true; the palette can run it again.",
  ui: ui("Onboarding", "Onboarding done"),
});
const onboardingSteps = textSetting({
  id: "onboarding.steps",
  default: "welcome,starter,import,provider,model,grants,bundles,theme,keys,done",
  empty: true,
  pattern: IDS,
  expect: `a comma-separated list of steps: ${STEP_IDS.replaceAll("|", ", ")}`,
  description: "Steps of the onboarding flow, in order; a step left out is not shown.",
  ui: ui("Onboarding", "Steps"),
});
const onboardingThemes = textSetting({
  id: "onboarding.themes",
  default:
    "synthryn,midnight,forest,nord,catppuccin-mocha,tokyo-night,paper,github-light,catppuccin-latte,tokyo-night-day,rose-pine-dawn,solarized-light",
  empty: true,
  pattern: ACTIONS,
  expect: "a comma-separated list of theme ids",
  description:
    "Themes the theme step offers, in order within the dark and light columns; empty offers every built-in and user theme (Settings > Appearance lists them grouped, with search).",
  ui: ui("Onboarding", "Themes offered"),
});
const onboardingStarters = textSetting({
  id: "onboarding.starters",
  default: "General,Review,Planning",
  empty: true,
  pattern: /^(\s*(General|Review|Planning)\s*(,\s*(General|Review|Planning)\s*)*)?$/u,
  expect: "a comma-separated list of starters: General, Review, Planning",
  description: "Starters the starter step offers after the blank choice, in order.",
  ui: ui("Onboarding", "Starters offered"),
});
const onboardingKeyActions = textSetting({
  id: "onboarding.keyActions",
  default: "palette.open,settings.open,session.new,session.switch,sidebar.left.toggle",
  empty: true,
  pattern: ACTIONS,
  expect: "a comma-separated list of action ids",
  description: "Actions the key basics step lists with their keys.",
  ui: ui("Onboarding", "Key basics"),
});

const text = (key: string, value: string, name: string, description: string) =>
  textSetting({
    id: `onboarding.${key}`,
    default: value,
    empty: true,
    description,
    ui: ui("Onboarding text", name),
  });

const onboardingWelcomeTitle = text(
  "welcomeTitle",
  "Welcome",
  "Welcome title",
  "Heading of the welcome step.",
);
const onboardingWelcomeBody = text(
  "welcomeBody",
  "Set up SyPi in a minute: sign in, pick a model and a look. Every step can be skipped, and everything can be changed later in Settings.",
  "Welcome text",
  "Body of the welcome step.",
);
const onboardingProviderTitle = text(
  "providerTitle",
  "Sign in to a provider",
  "Provider title",
  "Heading of the provider step.",
);
const onboardingProviderBody = text(
  "providerBody",
  "Connect an account so the agent can answer.",
  "Provider text",
  "Body of the provider step.",
);
const onboardingProviderAction = text(
  "providerAction",
  "provider.login",
  "Provider sign-in action",
  "Action id the sign-in button runs.",
);
const onboardingProviderButton = text(
  "providerButton",
  "Sign in",
  "Provider button",
  "Label of the sign-in button.",
);
const onboardingModelTitle = text(
  "modelTitle",
  "Pick a model",
  "Model title",
  "Heading of the model step.",
);
const onboardingModelBody = text(
  "modelBody",
  "Choose the model new sessions start with.",
  "Model text",
  "Body of the model step.",
);
const onboardingModelAction = text(
  "modelAction",
  "model.pick",
  "Model action",
  "Action id the model button runs.",
);
const onboardingModelButton = text(
  "modelButton",
  "Choose model",
  "Model button",
  "Label of the model button.",
);
const onboardingModelChosenTitle = text(
  "modelChosenTitle",
  "Using {model}",
  "Chosen-model title",
  "Heading of the model step once a model was chosen; {model} is its name.",
);
const onboardingModelChangeButton = text(
  "modelChangeButton",
  "Change model",
  "Change-model button",
  "Label of the model button once a model was chosen.",
);
const onboardingThemeTitle = text(
  "themeTitle",
  "Choose a theme",
  "Theme title",
  "Heading of the theme step.",
);
const onboardingThemeBody = text(
  "themeBody",
  "Move through the themes; the whole app previews each one live.",
  "Theme text",
  "Body of the theme step.",
);
const onboardingThemeDarkHeading = text(
  "themeDarkHeading",
  "Dark",
  "Dark themes heading",
  "Heading of the theme step's dark column.",
);
const onboardingThemeLightHeading = text(
  "themeLightHeading",
  "Light",
  "Light themes heading",
  "Heading of the theme step's light column.",
);
const onboardingKeysTitle = text(
  "keysTitle",
  "Key basics",
  "Keys title",
  "Heading of the key basics step.",
);
const onboardingKeysBody = text(
  "keysBody",
  "These keys get you around; every one can be rebound.",
  "Keys text",
  "Body of the key basics step.",
);
const onboardingNoKey = text(
  "noKey",
  "slash command only",
  "No-key text",
  "Shown for a listed action that has no key.",
);
const onboardingDoneTitle = text(
  "doneTitle",
  "You are set",
  "Done title",
  "Heading of the last step.",
);
const onboardingDoneBody = text(
  "doneBody",
  "Run onboarding again any time from the command palette.",
  "Done text",
  "Body of the last step.",
);
const onboardingUnavailable = text(
  "unavailable",
  "Not available yet; use Settings later.",
  "Unavailable notice",
  "Shown when a step's button has no action behind it.",
);
const onboardingBack = text("back", "Back", "Back button", "Goes to the previous step.");
const onboardingNext = text("next", "Next", "Next button", "Keeps this step's choice and goes on.");
const onboardingSkip = text(
  "skip",
  "Skip",
  "Skip button",
  "Leaves this step's choice undone and goes on.",
);
const onboardingSkipKeyed = text(
  "skipKeyed",
  "Skip (s)",
  "Skip button with its key",
  "The skip button on a keyboard, naming the key that presses it.",
);
const onboardingSkipAll = text(
  "skipAll",
  "Skip all",
  "Skip all button",
  "Leaves the flow and never shows it again.",
);
const onboardingFinish = text("finish", "Finish", "Finish button", "Ends the flow.");
const onboardingRunTitle = text(
  "runTitle",
  "Run onboarding",
  "Palette entry",
  "Palette title of the action that starts the flow again.",
);
const onboardingHints = text("hints", "\u2191\u2193 choose", "Key hints", "Hint line of the flow.");
const onboardingThemeHints = text(
  "themeHints",
  "\u2191\u2193 choose  \u2190\u2192 dark or light",
  "Theme key hints",
  "Hint line of the theme step, whose arrows also cross between the dark and light columns.",
);

const TEXTS = [
  onboardingWelcomeTitle,
  onboardingWelcomeBody,
  onboardingProviderTitle,
  onboardingProviderBody,
  onboardingProviderAction,
  onboardingProviderButton,
  onboardingModelTitle,
  onboardingModelBody,
  onboardingModelAction,
  onboardingModelButton,
  onboardingModelChosenTitle,
  onboardingModelChangeButton,
  onboardingThemeTitle,
  onboardingThemeBody,
  onboardingThemeDarkHeading,
  onboardingThemeLightHeading,
  onboardingThemeHints,
  onboardingKeysTitle,
  onboardingKeysBody,
  onboardingNoKey,
  onboardingDoneTitle,
  onboardingDoneBody,
  onboardingUnavailable,
  onboardingBack,
  onboardingNext,
  onboardingSkip,
  onboardingSkipKeyed,
  onboardingSkipAll,
  onboardingFinish,
  onboardingRunTitle,
  onboardingHints,
] as const;

export const ONBOARDING_SETTINGS = [
  onboardingDone,
  onboardingSteps,
  onboardingThemes,
  onboardingStarters,
  onboardingKeyActions,
  ...TEXTS,
  ...ONBOARDING_PROFILE_SETTINGS,
  ...ONBOARDING_UI_SETTINGS,
] as const;

export interface OnboardingConfig {
  readonly done: boolean;
  readonly steps: readonly string[];
  readonly themes: readonly string[];
  readonly starters: readonly string[];
  readonly keyActions: readonly string[];
  readonly cardWidth: number;
  readonly cardRows: number;
  readonly introMs: number;
  readonly foundRows: number;
  readonly bundleWideFrom: number;
  readonly bundleCompactBelow: number;
  readonly text: Readonly<Record<string, string>>;
}

const list = (value: string): string[] =>
  value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");

export function onboardingConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): OnboardingConfig {
  return {
    done: get(onboardingDone),
    steps: list(get(onboardingSteps)),
    themes: list(get(onboardingThemes)),
    starters: list(get(onboardingStarters)),
    keyActions: list(get(onboardingKeyActions)),
    cardWidth: get(onboardingCardWidth),
    cardRows: get(onboardingCardRows),
    introMs: get(onboardingIntroMs),
    foundRows: get(onboardingFoundRows),
    bundleWideFrom: get(onboardingBundleWide),
    bundleCompactBelow: get(onboardingBundleCompact),
    text: {
      ...Object.fromEntries(TEXTS.map((d) => [d.id.slice("onboarding.".length), get(d)])),
      ...onboardingProfileText(get),
      ...onboardingUiText(get),
    },
  };
}
