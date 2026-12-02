import { intSetting, type SettingDefinition } from "../registry.ts";
import { BUNDLE_SETTINGS, bundleText } from "./bundles.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("onboarding", "Interface", "Onboarding look", {
  dotDone: ["Finished step marker", "\u25CF", "Progress marker of a step already passed."],
  dotCurrent: ["Current step marker", "\u25C9", "Progress marker of the step shown."],
  dotTodo: ["Coming step marker", "\u25CB", "Progress marker of a step still ahead."],
  optionOn: ["Chosen option marker", "\u25CF", "Marker of the option that is chosen."],
  optionOff: ["Other option marker", "\u25CB", "Marker of an option that is not chosen."],
});

export const onboardingCardWidth = intSetting({
  id: "onboarding.cardWidth",
  default: 88,
  min: 30,
  max: 240,
  description: "Widest the onboarding card grows, in terminal columns.",
  ui: { tab: "Interface", group: "Onboarding look", label: "Card width" },
});

export const onboardingCardRows = intSetting({
  id: "onboarding.cardRows",
  default: 30,
  min: 12,
  max: 100,
  description:
    "Height of the onboarding card in terminal rows, the same on every step; a shorter window shrinks it.",
  ui: { tab: "Interface", group: "Onboarding look", label: "Card height" },
});

export const ONBOARDING_UI_SETTINGS = [
  ...labels.list,
  onboardingCardWidth,
  onboardingCardRows,
  ...BUNDLE_SETTINGS,
] as const;
export const onboardingUiText = (get: <T>(definition: SettingDefinition<T>) => T) => ({
  ...labels.read(get),
  ...bundleText(get),
});
