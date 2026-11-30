import { MODEL_ROLE_SETTINGS } from "./model-roles.ts";
import { boolSetting, intSetting, textSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const MODELS_TEXT = textTable(
  "models",
  { tab: "Interface", group: "Models" },
  {
    pickerTitle: ["Choose model", "Picker title", "Heading of the model picker."],
    pickerPlaceholder: [
      "Search models and providers",
      "Picker search hint",
      "Hint in the model picker's search field.",
    ],
    emptyLabel: ["No model matches.", "No-match text", "Shown when the search finds nothing."],
    loadingLabel: ["Loading models...", "Loading text", "Shown while the models are listed."],
    currentBadge: ["current", "Current badge", "Marks the model the session uses."],
    favouriteBadge: ["favourite", "Favourite badge", "Marks a model listed in favourites."],
    contextBadge: [
      "{tokens} context",
      "Context badge",
      "Context window; {tokens} is a number like 200k.",
    ],
    reasoningBadge: [
      "reasoning: {levels}",
      "Reasoning badge",
      "Reasoning levels a model takes; {levels} lists them.",
    ],
    thinkingBadge: ["thinking", "Thinking badge", "Marks a model whose thinking can be switched."],
    visionBadge: ["vision", "Vision badge", "Marks a model that reads images."],
    costBadge: [
      "${input} / ${output} per 1M",
      "Cost badge",
      "Price per million tokens; {input} and {output} are US dollars.",
    ],
    noCapabilities: [
      "capabilities not reported",
      "No-capabilities text",
      "Shown for a model the provider told nothing about.",
    ],
    badgeSeparator: [" \u00b7 ", "Badge separator", "Text between a model's badges."],
    groupFavourites: ["Favourites", "Favourites group", "Group of favourite models."],
    groupRecent: ["Recent", "Recent group", "Group of models chosen lately."],
    groupModels: ["Models", "Models group", "Group title when models are not grouped by provider."],
    groupSignIn: ["Not signed in", "Sign-in group", "Group of providers that need a sign-in."],
    groupUnavailable: [
      "Could not list",
      "Unavailable group",
      "Group of accounts whose models could not be listed.",
    ],
    signInItem: [
      "Sign in to {provider}",
      "Sign-in entry",
      "Entry that opens a provider's sign-in; {provider}.",
    ],
    reasoningTitle: [
      "Reasoning level",
      "Reasoning title",
      "Heading of the reasoning level choice.",
    ],
    reasoningPlaceholder: [
      "Choose a level",
      "Reasoning search hint",
      "Hint in the reasoning level choice.",
    ],
    levelDefault: [
      "Provider default",
      "Default level",
      "Entry that leaves the level to the provider.",
    ],
    thinkingOn: ["Thinking on", "Thinking on entry", "Entry that switches thinking on."],
    thinkingOff: ["Thinking off", "Thinking off entry", "Entry that switches thinking off."],
    loginTitle: ["Sign in to a provider", "Provider list title", "Heading of the provider list."],
    loginPlaceholder: [
      "Search providers",
      "Provider search hint",
      "Hint in the provider list's search field.",
    ],
    groupSignedIn: ["Signed in", "Signed-in group", "Group of providers with an account."],
    groupProviders: [
      "Providers",
      "Providers group",
      "Group of providers that can be signed in to.",
    ],
    flowOauth: ["browser", "Browser flow", "Names a sign-in through the browser."],
    flowDevice: ["device code", "Device-code flow", "Names a sign-in with a code typed elsewhere."],
    flowApiKey: ["API key", "API-key flow", "Names a sign-in with a pasted key."],
    flowKeyless: ["no key", "Keyless flow", "Names a provider that needs no key."],
    flowCloud: ["cloud credential", "Cloud flow", "Names a sign-in with a cloud credential."],
    signOutItem: [
      "Sign out of {provider} ({account})",
      "Sign-out entry",
      "Entry that removes an account; {provider} and {account}.",
    ],
    sheetTitle: [
      "Sign in to {provider}",
      "Sheet title",
      "Heading of the sign-in sheet; {provider}.",
    ],
    oauthInstruction: [
      "Open this address in your browser and approve access. Then paste the code or the final address below.",
      "Browser instruction",
      "Tells how to finish a browser sign-in.",
    ],
    deviceInstruction: [
      "Open this address on any device and enter the code:",
      "Device instruction",
      "Tells how to finish a device sign-in.",
    ],
    addressLabel: ["Address", "Address label", "Label of the sign-in address."],
    codeLabel: ["Your code", "Code label", "Label of the device code."],
    copyAddress: ["Copy address", "Copy-address button", "Copies the sign-in address."],
    copyCode: ["Copy code", "Copy-code button", "Copies the device code."],
    copied: ["Copied.", "Copied text", "Shown after something was copied."],
    waiting: [
      "Waiting for you to approve in the browser...",
      "Waiting text",
      "Shown while the runtime waits for approval.",
    ],
    pasteLabel: [
      "Code or final address",
      "Paste label",
      "Label of the field for the pasted browser code.",
    ],
    accountLabel: ["Account name", "Account label", "Label of the account name field."],
    modelLabel: ["Model", "Model label", "Label of the model id field."],
    keyLabel: ["API key", "Key label", "Label of the masked key field."],
    cloudLabel: [
      "Cloud credential (JSON)",
      "Cloud credential label",
      "Label of the cloud credential field.",
    ],
    optionsLabel: [
      "Account settings (JSON); needs {requires}",
      "Options label",
      "Label of the account settings field; {requires} names what the provider needs.",
    ],
    settingLabel: ["Account setting: {name}", "Setting label", "Label of a named setting."],
    keyOptionalHint: [
      "Leave empty to use the environment or a keyless server.",
      "Optional-key hint",
      "Shown when the provider takes a key but does not need one.",
    ],
    startButton: ["Start sign-in", "Start button", "Begins a browser or device sign-in."],
    finishButton: [
      "Finish sign-in",
      "Finish button",
      "Completes a browser sign-in with the pasted code.",
    ],
    saveButton: ["Save key", "Save button", "Stores the key through the runtime."],
    cancelButton: ["Cancel", "Cancel button", "Abandons the sign-in."],
    closeButton: ["Close", "Close button", "Closes the sheet."],
    working: ["Working...", "Working text", "Shown while the runtime is asked."],
    signedInDone: [
      "Signed in to {provider}.",
      "Signed-in text",
      "Shown when a sign-in finished; {provider}.",
    ],
    keySavedDone: [
      "Signed in to {provider}. The key is saved.",
      "Key-saved text",
      "Shown when a key was stored; {provider}.",
    ],
    signedOutDone: [
      "Signed out of {provider}.",
      "Signed-out text",
      "Shown after signing out; {provider}.",
    ],
    modelRequired: [
      "Enter the model this account should use.",
      "Model-required text",
      "Shown when the model field is empty.",
    ],
    keyRequired: ["Enter the key.", "Key-required text", "Shown when a required key is empty."],
    refusal: [
      "{provider} cannot be added yet: {reason}",
      "Refusal text",
      "Shown for a provider the runtime cannot add.",
    ],
    destinationTitle: [
      "History goes to another account",
      "Destination heading",
      "Heading of the question asked before history is sent to a different account.",
    ],
    destinationNotice: [
      "This conversation's history will be sent to {to} instead of {from}.",
      "Destination notice",
      "Says where the history goes after the switch; {from} and {to} name the destinations.",
    ],
    destinationName: [
      "{provider} / {account} / {model}",
      "Destination name",
      "How a destination is named; {provider}, {account} and {model}.",
    ],
    destinationConfirm: [
      "Send history there",
      "Destination confirm button",
      "Accepts the change of destination and switches.",
    ],
    destinationCancel: [
      "Keep current model",
      "Destination cancel button",
      "Refuses the change of destination and returns to the list.",
    ],
    storageWarning: [
      "Keys are stored without an OS keychain: {warning}",
      "Storage warning",
      "Shown when no OS secret store protects the keys.",
    ],
  },
);

export const modelsSetAsDefault = boolSetting({
  id: "models.setAsDefault",
  default: false,
  description: "Choosing a model also saves it to the profile, so new sessions start on it.",
  ui: { tab: "Behaviour", group: "Models", label: "Save choice as default" },
});
export const modelsConfirmDestination = boolSetting({
  id: "models.confirmDestination",
  default: true,
  description:
    "Before the history is sent to a different provider or account after a model switch, say so and ask.",
  ui: { tab: "Behaviour", group: "Models", label: "Confirm account change" },
});
export const modelsAskReasoning = boolSetting({
  id: "models.askReasoning",
  default: true,
  description: "After choosing a model that takes reasoning levels, ask which level to use.",
  ui: { tab: "Behaviour", group: "Models", label: "Ask for reasoning level" },
});
export const modelsGroupByProvider = boolSetting({
  id: "models.groupByProvider",
  default: true,
  description: "Group the model list by provider.",
  ui: { tab: "Appearance", group: "Models", label: "Group by provider" },
});
export const modelsShowContext = boolSetting({
  id: "models.showContext",
  default: true,
  description: "Show each model's context window.",
  ui: { tab: "Appearance", group: "Models", label: "Show context window" },
});
export const modelsShowReasoning = boolSetting({
  id: "models.showReasoning",
  default: true,
  description: "Show the reasoning levels each model takes.",
  ui: { tab: "Appearance", group: "Models", label: "Show reasoning" },
});
export const modelsShowVision = boolSetting({
  id: "models.showVision",
  default: true,
  description: "Mark models that read images.",
  ui: { tab: "Appearance", group: "Models", label: "Show vision" },
});
export const modelsShowCost = boolSetting({
  id: "models.showCost",
  default: true,
  description: "Show each model's price per million tokens when the provider published one.",
  ui: { tab: "Appearance", group: "Models", label: "Show cost" },
});
export const modelsFavourites = textSetting({
  id: "models.favourites",
  default: "",
  empty: true,
  description: "Model ids listed first under Favourites, separated by commas.",
  ui: { tab: "Behaviour", group: "Models", label: "Favourite models" },
});
export const modelsRecentCount = intSetting({
  id: "models.recentCount",
  default: 3,
  min: 0,
  max: 20,
  description: "How many recently chosen models are listed under Recent; 0 hides the group.",
  ui: { tab: "Behaviour", group: "Models", label: "Recent models" },
});
export const modelsMaxResults = intSetting({
  id: "models.maxResults",
  default: 60,
  min: 5,
  max: 500,
  description: "Most models the picker lists at once.",
  ui: { tab: "Appearance", group: "Models", label: "Most results" },
});
export const modelsPickerWidth = intSetting({
  id: "models.pickerWidth",
  default: 96,
  min: 40,
  max: 240,
  description:
    "Width of the model picker in cells; wide enough for a model's name and badges on one line.",
  ui: { tab: "Appearance", group: "Models", label: "Picker width" },
});
export const modelsDetailsWidth = intSetting({
  id: "models.detailsWidth",
  default: 56,
  min: 12,
  max: 120,
  description: "Width of the details column of the model picker in cells; longer details are cut.",
  ui: { tab: "Appearance", group: "Models", label: "Details width" },
});
export const modelsSignInModels = textSetting({
  id: "models.signInModels",
  default: "anthropic=claude-sonnet-4-6",
  empty: true,
  description:
    "Model the sign-in form starts with per provider, as provider=model pairs separated by commas.",
  ui: { tab: "Behaviour", group: "Models", label: "Sign-in starting models" },
});
export const modelsDefaultAccount = textSetting({
  id: "models.defaultAccount",
  default: "default",
  description: "Account name the sign-in form starts with.",
  ui: { tab: "Behaviour", group: "Models", label: "Starting account name" },
});
export const modelsKeyMask = textSetting({
  id: "models.keyMask",
  default: "*",
  pattern: /^[\x21-\x7e]$/u,
  expect: "one printable ASCII character",
  description:
    "Character drawn in place of each character of a typed key; pick one that keys never contain.",
  ui: { tab: "Appearance", group: "Models", label: "Key mask character" },
});

export const MODELS_SETTINGS = [
  ...Object.values(MODELS_TEXT),
  modelsSetAsDefault,
  modelsConfirmDestination,
  modelsAskReasoning,
  modelsGroupByProvider,
  modelsShowContext,
  modelsShowReasoning,
  modelsShowVision,
  modelsShowCost,
  modelsFavourites,
  modelsRecentCount,
  modelsMaxResults,
  modelsPickerWidth,
  modelsDetailsWidth,
  modelsSignInModels,
  modelsDefaultAccount,
  modelsKeyMask,
  ...MODEL_ROLE_SETTINGS,
] as const;

export type ModelsConfig = TextValues<typeof MODELS_TEXT> & {
  readonly setAsDefault: boolean;
  readonly confirmDestination: boolean;
  readonly askReasoning: boolean;
  readonly groupByProvider: boolean;
  readonly showContext: boolean;
  readonly showReasoning: boolean;
  readonly showVision: boolean;
  readonly showCost: boolean;
  /** Favourite model ids, in the order written. */
  readonly favourites: readonly string[];
  readonly recentCount: number;
  readonly maxResults: number;
  readonly pickerWidth: number;
  readonly detailsWidth: number;
  /** Starting model per provider id. */
  readonly signInModels: Readonly<Record<string, string>>;
  readonly defaultAccount: string;
  readonly keyMask: string;
};

const list = (value: string): string[] =>
  value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");

export function modelsConfig(get: <T>(definition: SettingDefinition<T>) => T): ModelsConfig {
  return {
    ...textValues(MODELS_TEXT, get),
    setAsDefault: get(modelsSetAsDefault),
    confirmDestination: get(modelsConfirmDestination),
    askReasoning: get(modelsAskReasoning),
    groupByProvider: get(modelsGroupByProvider),
    showContext: get(modelsShowContext),
    showReasoning: get(modelsShowReasoning),
    showVision: get(modelsShowVision),
    showCost: get(modelsShowCost),
    favourites: list(get(modelsFavourites)),
    recentCount: get(modelsRecentCount),
    maxResults: get(modelsMaxResults),
    pickerWidth: get(modelsPickerWidth),
    detailsWidth: get(modelsDetailsWidth),
    signInModels: Object.fromEntries(
      list(get(modelsSignInModels)).map((pair) => {
        const at = pair.indexOf("=");
        return at < 0 ? [pair, ""] : [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
      }),
    ),
    defaultAccount: get(modelsDefaultAccount),
    keyMask: get(modelsKeyMask),
  };
}
