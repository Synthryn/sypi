import { intSetting, type ReadSetting } from "../registry.ts";
import { BUNDLE_SETTINGS, bundleText } from "./bundles.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("onboarding", "Onboarding look", {
  dotDone: ["Finished step marker", "\u25CF", "Progress marker of a step already passed."],
  dotCurrent: ["Current step marker", "\u25C9", "Progress marker of the step shown."],
  dotTodo: ["Coming step marker", "\u25CB", "Progress marker of a step still ahead."],
  optionOn: ["Chosen option marker", "\u25CF", "Marker of the option that is chosen."],
  optionOff: ["Other option marker", "\u25CB", "Marker of an option that is not chosen."],
});

const cli = labelSettings("onboarding", "Onboarding in Minimal", {
  cliProvider: [
    "Provider question",
    "Which provider do you use?",
    "The question above the provider list.",
  ],
  cliModel: [
    "Model question",
    "Which model should answer by default?",
    "The question above the model list.",
  ],
  cliDone: ["Done line", "You are all set. Press Enter to start.", "The closing line of the flow."],
  cliHints: [
    "Key hints",
    "\u2191\u2193 to choose \u00b7 Enter to select \u00b7 Esc to skip setup",
    "The hint on the prompt row of the provider and model steps.",
  ],
  cliStartHint: ["Start hint", "Enter to start", "The hint on the prompt row of the last step."],
  cliStart: ["Start row", "Start", "The last step's only choice."],
  cliStartNote: [
    "Start note",
    "Send a message to begin",
    "The note beside the last step's choice.",
  ],
  cliContext: [
    "Model note",
    "{context} context",
    "The note beside a model; {context} is its window.",
  ],
});

const done = labelSettings("onboarding", "Onboarding", {
  doneNoProviderTitle: [
    "Done title without a provider",
    "Connect a provider to start",
    "Heading of the last step while no provider is connected.",
  ],
  doneNoProviderBody: [
    "Done text without a provider",
    "Nothing can answer yet. Type /login to sign in; {commands} lists every command.",
    "Body of the last step while no provider is connected.",
  ],
  tourButton: [
    "Tour button",
    "Take the tour (t)",
    "Button on the last step that starts the guided tour.",
  ],
});

export const onboardingCardWidth = intSetting({
  id: "onboarding.cardWidth",
  default: 69,
  min: 30,
  max: 240,
  description: "Widest the onboarding card grows, in terminal columns.",
  ui: { tab: "Interface", group: "Onboarding look", label: "Card width" },
});

export const onboardingCardRows = intSetting({
  id: "onboarding.cardRows",
  default: 36,
  min: 12,
  max: 100,
  description:
    "Height of the onboarding card in terminal rows, the same on every step; a shorter window shrinks it.",
  ui: { tab: "Interface", group: "Onboarding look", label: "Card height" },
});

export const onboardingIntroMs = intSetting({
  id: "onboarding.introMs",
  default: 1000,
  min: 0,
  max: 5000,
  description:
    "How long the animated welcome plays, in milliseconds; any key skips it, 0 turns it off and reduced motion skips it.",
  ui: { tab: "Interface", group: "Onboarding look", label: "Intro length" },
});

export const onboardingFoundRows = intSetting({
  id: "onboarding.foundRows",
  default: 8,
  min: 3,
  max: 40,
  description: "Most entries a folder of the import tree lists before its Load more button.",
  ui: { tab: "Interface", group: "Onboarding look", label: "Entries per folder" },
});

export const ONBOARDING_UI_SETTINGS = [
  ...labels.list,
  ...cli.list,
  ...done.list,
  onboardingCardWidth,
  onboardingCardRows,
  onboardingIntroMs,
  onboardingFoundRows,
  ...BUNDLE_SETTINGS,
] as const;
export const onboardingUiText = (get: ReadSetting) => ({
  ...labels.read(get),
  ...cli.read(get),
  ...done.read(get),
  ...bundleText(get),
});
