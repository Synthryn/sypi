import { MODEL_ROLE_SETTINGS } from "./model-roles.ts";
import { modelsDetailsWidth, modelsPickerRows, modelsPickerWidth } from "./models-layout.ts";
import {
  list,
  MODELS_EXTRA_SETTINGS,
  modelsExtraConfig,
  type ModelsExtraConfig,
} from "./models-extra.ts";
import {
  modelsDefaultAccount,
  modelsKeyMask,
  modelsSignInAccounts,
  modelsSignInConfig,
  modelsSignInModels,
  modelsSignInRows,
  modelsSignInUrls,
} from "./models-signin.ts";
import {
  boolSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
  sensitive,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const MODELS_TEXT = textTable(
  "models",
  { group: "Models" },
  {
    pickerTitle: ["Choose model", "Picker title", "Heading of the model picker."],
    pickerPlaceholder: [
      "Search models and providers",
      "Picker search hint",
      "Hint in the model picker's search field.",
    ],
    pickerHint: [
      "type to search · ↑↓ select · ⏎ use · esc close",
      "Zen key hints",
      "Key hints under the model picker in zen mode.",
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
    costBadge: [
      "{band}",
      "Cost badge",
      "Price per million tokens; {band} is the price band, {input} and {output} are US dollars (for example ${input} / ${output} per 1M).",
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
    groupFailed: [
      "{provider} \u00b7 could not list",
      "Could-not-list group",
      "Group of an account whose models could not be listed; {provider}.",
    ],
    retryLabel: ["Retry", "Retry label", "Asks again for the models of an account that failed."],
    groupLocal: [
      "{provider} \u00b7 local",
      "Local provider group",
      "Group title of a provider that runs on this machine; {provider}.",
    ],
    groupLimited: [
      "{provider} \u00b7 limited by account (your plan lists {listed} of {total})",
      "Account-limited group",
      "Group title of a provider whose account lists fewer models than it serves; {provider}, {listed}, {total}.",
    ],
    signInItem: [
      "Sign in to {provider}",
      "Sign-in entry",
      "Entry that opens a provider's sign-in; {provider}.",
    ],
    signInMore: [
      "{count} more providers: type a name to find one",
      "More sign-ins entry",
      "Last row of the sign-in group while it is cut short; {count} is how many are not shown.",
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
    signOutVerb: [
      "sign out",
      "Sign-out search word",
      "What to type in the provider search to list the accounts to sign out of.",
    ],
    signOutItem: [
      "Sign out of {provider} ({account})",
      "Sign-out entry",
      "Entry that removes an account; {provider} and {account}.",
    ],
    signOutActive: [
      "in use",
      "Active account mark",
      "Shown beside the signed-in account the current model runs on.",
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
      "Choose the model this account should use.",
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

const modelsSetAsDefault = boolSetting({
  id: "models.setAsDefault",
  default: false,
  description: "Choosing a model also saves it to the profile, so new sessions start on it.",
  ui: { tab: "Behaviour", group: "Models", label: "Save choice as default" },
});
const modelsConfirmDestination = sensitive(
  boolSetting({
    id: "models.confirmDestination",
    default: true,
    description:
      "Before the history is sent to a different provider or account after a model switch, say so and ask.",
    ui: { tab: "Behaviour", group: "Models", label: "Confirm account change" },
  }),
);
const modelsAskReasoning = boolSetting({
  id: "models.askReasoning",
  default: true,
  description: "After choosing a model that takes reasoning levels, ask which level to use.",
  ui: { tab: "Behaviour", group: "Models", label: "Ask for reasoning level" },
});
const modelsGroupByProvider = boolSetting({
  id: "models.groupByProvider",
  default: true,
  description: "Group the model list by provider.",
  ui: { tab: "Appearance", group: "Models", label: "Group by provider" },
});
const modelsShowContext = boolSetting({
  id: "models.showContext",
  default: true,
  description: "Show each model's context window.",
  ui: { tab: "Appearance", group: "Models", label: "Show context window" },
});
const modelsShowReasoning = boolSetting({
  id: "models.showReasoning",
  default: true,
  description: "Show the reasoning levels each model takes.",
  ui: { tab: "Appearance", group: "Models", label: "Show reasoning" },
});
const modelsShowVision = boolSetting({
  id: "models.showVision",
  default: true,
  description: "Mark models that read images.",
  ui: { tab: "Appearance", group: "Models", label: "Show vision" },
});
const modelsShowCost = boolSetting({
  id: "models.showCost",
  default: true,
  description: "Show each model's price per million tokens when the provider published one.",
  ui: { tab: "Appearance", group: "Models", label: "Show cost" },
});
const modelsFavourites = textSetting({
  id: "models.favourites",
  default: "",
  empty: true,
  description: "Model ids listed first under Favourites, separated by commas.",
  ui: { tab: "Behaviour", group: "Models", label: "Favourite models" },
});
const modelsRecentCount = intSetting({
  id: "models.recentCount",
  default: 3,
  min: 0,
  max: 20,
  description: "How many recently chosen models are listed under Recent; 0 hides the group.",
  ui: { tab: "Behaviour", group: "Models", label: "Recent models" },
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
  modelsPickerWidth,
  modelsPickerRows,
  modelsDetailsWidth,
  modelsSignInModels,
  modelsSignInRows,
  modelsSignInUrls,
  modelsSignInAccounts,
  modelsDefaultAccount,
  modelsKeyMask,
  ...MODEL_ROLE_SETTINGS,
  ...MODELS_EXTRA_SETTINGS,
] as const;

export type ModelsConfig = TextValues<typeof MODELS_TEXT> &
  ModelsExtraConfig & {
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
    readonly signInRows: number;
    readonly loginDetailsWidth: number;
    readonly pickerWidth: number;
    readonly pickerRows: number;
    readonly detailsWidth: number;
    /** Starting model per provider id. */
    readonly signInModels: Readonly<Record<string, string>>;
    /** Starting address per provider id that asks for one. */
    readonly signInUrls: Readonly<Record<string, string>>;
    /** Starting account name per provider id. */
    readonly signInAccounts: Readonly<Record<string, string>>;
    readonly defaultAccount: string;
    readonly keyMask: string;
  };

export function modelsConfig(get: <T>(definition: SettingDefinition<T>) => T): ModelsConfig {
  return {
    ...textValues(MODELS_TEXT, get),
    ...modelsExtraConfig(get),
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
    pickerWidth: get(modelsPickerWidth),
    pickerRows: get(modelsPickerRows),
    detailsWidth: get(modelsDetailsWidth),
    ...modelsSignInConfig(get),
    defaultAccount: get(modelsDefaultAccount),
    keyMask: get(modelsKeyMask),
  };
}
