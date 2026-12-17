import { boolSetting, renamesWord, textSetting, type SettingDefinition } from "../registry.ts";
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
/** `grants` is the word configs saved before it became `permissions`; it is read, never shown. */
const STEP_IDS = "welcome|starter|import|provider|permissions|bundles|theme|keys|done";
const READ_IDS = `${STEP_IDS}|grants`;
const IDS = new RegExp(`^(\\s*(${READ_IDS})\\s*(,\\s*(${READ_IDS})\\s*)*)?$`, "u");
const ACTIONS = /^(\s*[a-z][A-Za-z0-9.-]*\s*([,;]\s*[a-z][A-Za-z0-9.-]*\s*)*)?$/u;

export const onboardingDone = boolSetting({
  id: "onboarding.done",
  default: false,
  scopes: ["global", "live"],
  description:
    "The first-run flow was finished or skipped. It is not shown again once true; the palette can run it again.",
  ui: ui("Onboarding", "Onboarding done"),
});
const onboardingSteps = renamesWord(
  textSetting({
    id: "onboarding.steps",
    default: "welcome,theme,provider,bundles,import,permissions,done",
    empty: true,
    pattern: IDS,
    expect: `a comma-separated list of steps: ${STEP_IDS.replaceAll("|", ", ")}`,
    description: "Steps of the onboarding flow, in order; a step left out is not shown.",
    ui: ui("Onboarding", "Steps"),
  }),
  "grants",
  "permissions",
);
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
  default:
    "session.send,composer.newline,run.stop;palette.open,settings.open,cheatsheet.open,session.new",
  empty: true,
  pattern: ACTIONS,
  expect: "comma-separated action ids, groups split by semicolons",
  description:
    "Actions the key basics step lists with their current keys, in groups split by semicolons (titled by the key groups text).",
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

const [onboardingWelcomeTitle, onboardingWelcomeTime, onboardingWelcomeBody] = [
  text("welcomeTitle", "Welcome to SyPi", "Welcome title", "Heading of the welcome step."),
  text(
    "welcomeTime",
    "Setup takes about 5 minutes",
    "Welcome note",
    "The small line under the welcome text.",
  ),
  text("welcomeBody", "A fully customizable agent", "Welcome text", "Body of the welcome step."),
];
const onboardingProviderTitle = text(
  "providerTitle",
  "Sign in to providers",
  "Provider title",
  "Heading of the provider step.",
);
const onboardingProviderBody = text(
  "providerBody",
  "Connect as many as you like. The agent needs at least one to answer.",
  "Provider text",
  "Body of the provider step.",
);
const onboardingProviderNone = text(
  "providerNone",
  "Nothing connected yet. You can skip this and sign in later.",
  "Nothing connected",
  "Line under the provider list until a sign-in has been made.",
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
const onboardingProviderButtonKeyed = text(
  "providerButtonKeyed",
  "Sign in (a)",
  "Provider button with its key",
  "The sign-in button on a keyboard, naming the key that presses it.",
);
const onboardingModelChosenTitle = text(
  "modelChosenTitle",
  "Using {model}",
  "Chosen-model title",
  "Shown on the provider step once the sign-in started a model; {model} is its name.",
);
const onboardingCatalogsLabel = text(
  "catalogsLabel",
  "Use public model catalogs",
  "Catalogs label",
  "Label of the provider step's switch that turns on the public model catalogs.",
);
const onboardingCatalogsLabelKeyed = text(
  "catalogsLabelKeyed",
  "Use public model catalogs",
  "Catalogs label with its key",
  "The catalogs switch on a keyboard, naming the key that flips it.",
);
const onboardingCatalogsBody = text(
  "catalogsBody",
  "Keeps model lists accurate (models.dev, pi.dev, OpenRouter). No keys are sent.",
  "Catalogs text",
  "Under the catalogs switch on the provider step.",
);
const onboardingCatalogsPartial = text(
  "catalogsPartial",
  "On: {count} of {total}",
  "Catalogs partly on",
  "Beside the catalogs switch when only some catalogs are on; {count} of {total}. Flipping it turns on all of them.",
);
const onboardingThemeTitle = text(
  "themeTitle",
  "Choose a theme",
  "Theme title",
  "Heading of the theme step.",
);
const onboardingThemeBody = text(
  "themeBody",
  "Pick one and the whole app changes with it.",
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
  "The keys you will use most. Every one can be rebound.",
  "Keys text",
  "Body of the key basics step.",
);
const onboardingKeyGroups = text(
  "keyGroups",
  "Chat;Get around",
  "Key group titles",
  "Titles of the key basics groups, split by semicolons, in the order of the key basics actions.",
);
const onboardingKeysMore = text(
  "keysMore",
  "Every other key: /help, or Settings → Keys.",
  "More keys text",
  "The line under the key basics groups that points to the full list.",
);
const onboardingNoKey = text(
  "noKey",
  "slash command only",
  "No-key text",
  "Shown for a listed action that has no key.",
);
const onboardingDoneTitle = text(
  "doneTitle",
  "You are all set",
  "Done title",
  "Heading of the last step.",
);
const onboardingDoneBody = text(
  "doneBody",
  "Send a message to start, or press Ctrl+K for every command. Settings has the rest.",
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
const onboardingNext = text(
  "next",
  "Continue",
  "Next button",
  "Keeps this step's choice and goes on.",
);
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
  "Skip setup",
  "Skip all button",
  "Leaves the flow and never shows it again.",
);
const onboardingStart = text(
  "start",
  "Get started",
  "Start button",
  "The button of the welcome step that begins the flow.",
);
const onboardingFinish = text("finish", "Open SyPi", "Finish button", "Ends the flow.");
const onboardingRunTitle = text(
  "runTitle",
  "Run onboarding",
  "Palette entry",
  "Palette title of the action that starts the flow again.",
);
const onboardingHints = text(
  "hints",
  "\u2191\u2193 choose  Esc skip all",
  "Key hints",
  "Hint line of the flow.",
);
const onboardingProviderHints = text(
  "providerHints",
  "m catalogs  Esc skip all",
  "Provider key hints",
  "Hint line of the provider step, whose sign-in button names its own key.",
);
const onboardingThemeHints = text(
  "themeHints",
  "\u2191\u2193 choose  \u2190\u2192 dark or light  Esc skip all",
  "Theme key hints",
  "Hint line of the theme step, whose arrows also cross between the dark and light columns.",
);

const onboardingMinimalHints = text(
  "zenHints",
  "Enter next  \u2190 back  s skip step  Esc skip all",
  "Zen key hints",
  "Footer line of the flow in the Zen presentation, which has no buttons.",
);

const TEXTS = [
  onboardingWelcomeTitle,
  onboardingWelcomeBody,
  onboardingWelcomeTime,
  onboardingProviderTitle,
  onboardingProviderBody,
  onboardingProviderNone,
  onboardingProviderAction,
  onboardingProviderButton,
  onboardingProviderButtonKeyed,
  onboardingModelChosenTitle,
  onboardingCatalogsLabel,
  onboardingCatalogsLabelKeyed,
  onboardingCatalogsBody,
  onboardingCatalogsPartial,
  onboardingThemeTitle,
  onboardingThemeBody,
  onboardingThemeDarkHeading,
  onboardingThemeLightHeading,
  onboardingThemeHints,
  onboardingProviderHints,
  onboardingKeysTitle,
  onboardingKeysBody,
  onboardingKeyGroups,
  onboardingKeysMore,
  onboardingNoKey,
  onboardingDoneTitle,
  onboardingDoneBody,
  onboardingUnavailable,
  onboardingBack,
  onboardingNext,
  onboardingSkip,
  onboardingSkipKeyed,
  onboardingSkipAll,
  onboardingStart,
  onboardingFinish,
  onboardingRunTitle,
  onboardingHints,
  onboardingMinimalHints,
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
  /** The key basics groups: action ids, one list per group. */
  readonly keyActions: readonly (readonly string[])[];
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
    // The flow and its text settings (`onboarding.grantsTitle`…) still key that step as `grants`.
    steps: list(get(onboardingSteps)).map((id) => (id === "permissions" ? "grants" : id)),
    themes: list(get(onboardingThemes)),
    starters: list(get(onboardingStarters)),
    keyActions: get(onboardingKeyActions)
      .split(";")
      .map(list)
      .filter((group) => group.length > 0),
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
