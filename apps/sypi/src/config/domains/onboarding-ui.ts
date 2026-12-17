import { intSetting, type SettingDefinition } from "../registry.ts";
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
  cliDone: ["Done line", "You are all set. Press enter to start.", "The closing line of the flow."],
  cliHints: [
    "Key hints",
    "\u2191\u2193 to choose \u00b7 enter to select \u00b7 esc to skip setup",
    "The hint on the prompt row of the provider and model steps.",
  ],
  cliStartHint: ["Start hint", "enter to start", "The hint on the prompt row of the last step."],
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

const zen = labelSettings("onboarding", "Onboarding in Zen", {
  zenSearch: ["Search label", "Search:", "The word before the search field of a Zen step."],
  zenSearchSlash: [
    "Search key",
    "/",
    "What the search field shows until the key that opens it is pressed.",
  ],
  zenHintsFirst: [
    "First step key hints",
    "\u23ce start  esc skip",
    "Footer line of the first Zen step: keys, then what they do, split by two spaces.",
  ],
  zenHints: [
    "Step key hints",
    "\u23ce next  esc back  tab skip step  \u2191\u2193 move  space pick",
    "Footer line of the middle Zen steps.",
  ],
  zenHintsLast: [
    "Last step key hints",
    "\u23ce open SyPi  esc back",
    "Footer line of the last Zen step.",
  ],
  zenSchemes: [
    "Theme filters",
    "all,dark,light",
    "The filter words above the theme list, in order.",
  ],
  zenThemeSearch: ["Theme search hint", "theme name", "Placeholder of the theme search."],
  zenProviderSearch: ["Provider search hint", "provider", "Placeholder of the provider search."],
  zenNoMatch: ["No match line", 'Nothing matches "{query}".', "Shown when a search finds nothing."],
  zenNothingYet: [
    "Nothing connected line",
    "Nothing connected yet",
    "Line above the provider list before a sign-in.",
  ],
  zenCatalogs: [
    "Catalogs switch",
    "{box} Use public model catalogs (c)",
    "The Zen provider step's catalogs switch; {box} is its tick box.",
  ],
  zenBoxOn: ["Ticked box", "\u2612", "The tick box of a switch that is on, in Zen."],
  zenBoxOff: ["Empty box", "\u2610", "The tick box of a switch that is off, in Zen."],
  zenConnected: ["Connected count", "{count} connected", "Line above the provider list."],
  zenPreviewRead: ["Preview read line", "read", "The tool word of the theme preview's first line."],
  zenPreviewWrite: [
    "Preview write line",
    "write",
    "The tool word of the theme preview's last line.",
  ],
  zenPreviewText: [
    "Preview sentence",
    "The charge call has no retry. I will add one.",
    "The agent line of the theme preview.",
  ],
  zenCaps: [
    "Abilities heading",
    "What they may do",
    "Heading over what the chosen plugins may do.",
  ],
  zenCapsNone: [
    "No abilities line",
    "Nothing beyond reading files.",
    "Shown when the chosen plugins ask for nothing.",
  ],
  zenCare: ["Care note", "(needs care)", "Follows an ability that needs care."],
  zenNoPlugins: [
    "No plugins line",
    "No plugins. Add some yourself later.",
    "Shown when no bundle is chosen.",
  ],
  zenImportCount: [
    "Import count",
    "{count} will be created on finish. MCP servers arrive disabled.",
    "Under the import list.",
  ],
  zenImportNone: [
    "Import nothing",
    "Nothing selected. You can import later from Settings.",
    "Under the import list.",
  ],
  zenSumTheme: ["Summary theme", "Theme", "Label of the theme in the closing summary."],
  zenSumCatalogs: [
    "Summary catalogs",
    "Model catalogs",
    "Label of the catalogs in the closing summary.",
  ],
  zenSumPlugins: ["Summary plugins", "Plugins", "Label of the plugins in the closing summary."],
  zenSumImport: ["Summary import", "Import", "Label of the import in the closing summary."],
  zenSumPermissions: [
    "Summary permissions",
    "Permissions",
    "Label of the permissions in the closing summary.",
  ],
  zenSumProviders: [
    "Summary providers",
    "Providers",
    "Label of the providers in the closing summary.",
  ],
  zenNoProviders: [
    "No providers word",
    "None connected",
    "Providers value when none is connected.",
  ],
  zenCatalogsOn: ["Catalogs on word", "Public catalogs on", "Catalogs value when they are on."],
  zenKeysJoin: [
    "Key list separator",
    "  \u00b7  ",
    "Between the keys listed under the closing summary.",
  ],
  zenGrantFree: ["Free label", "Without asking", "Label over what runs without a question."],
  zenGrantAsks: ["Asks label", "Asks first", "Label over what asks every time."],
  zenGrantNever: ["Never label", "Never", "Label over what never runs."],
  zenOn: ["On word", "On", "Value of a switch that is on."],
  zenOff: ["Off word", "Off", "Value of a switch that is off."],
  zenDefaults: ["Defaults word", "Defaults", "Plugins value when no bundle is chosen."],
  zenNothing: ["Nothing word", "Nothing", "Summary value of an empty choice."],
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
  ...zen.list,
  onboardingCardWidth,
  onboardingCardRows,
  onboardingIntroMs,
  onboardingFoundRows,
  ...BUNDLE_SETTINGS,
] as const;
export const onboardingUiText = (get: <T>(definition: SettingDefinition<T>) => T) => ({
  ...labels.read(get),
  ...cli.read(get),
  ...zen.read(get),
  ...bundleText(get),
});
