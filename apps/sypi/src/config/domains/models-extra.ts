import {
  boolSetting,
  intSetting,
  sensitive,
  textSetting,
  withEditor,
  type SettingDefinition,
} from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";
import { MODELS_CATALOG_SETTINGS, modelsCatalogConfig } from "./models-catalogs.ts";
import { MODELS_SIGN_IN_TEXT, modelsLoginDetailsWidth, modelsSignInText } from "./models-signin.ts";
import {
  MODEL_ROLES,
  type ModelRole,
} from "../../../../../packages/protocol/src/model-controls.ts";
import {
  MODEL_TUNING_SETTINGS,
  modelTuningConfig,
  type ModelTuningConfig,
} from "./model-tuning.ts";
import {
  MODEL_FALLBACK_SETTINGS,
  modelFallbackConfig,
  type ModelFallbackConfig,
} from "./model-fallback.ts";
import {
  MODELS_CUSTOM_FILE_SETTINGS,
  modelsCustomFileConfig,
  type ModelsCustomFileConfig,
} from "./models-custom-file.ts";

const EXTRA_TEXT = textTable(
  "models",
  { group: "Models" },
  {
    switching: [
      "Switching to {model}...",
      "Switching text",
      "Shown while a chosen model is being switched to; {model}.",
    ],
    pastePlaceholder: [
      "Paste it here",
      "Paste placeholder",
      "Shown in the empty field for the pasted browser code.",
    ],
    continueButton: ["Continue", "Continue button", "Leaves a finished sign-in."],
    providersLoading: [
      "Loading providers...",
      "Providers loading text",
      "Shown in the sign-in list while the providers are read.",
    ],
    checkingKey: [
      "Checking the key with {provider}...",
      "Key check text",
      "Shown while the provider is asked whether a pasted key works; {provider} is its name.",
    ],
    startModelLabel: [
      "Start on a model",
      "Starting model heading",
      "Heading of the models a provider listed after accepting a key; the one chosen is used from now on.",
    ],
    startModelMore: [
      "Show {n} more ({left} left)",
      "Load more models row",
      "Last row of a long starting-model list; loads the next {n}, with {left} not yet shown.",
    ],
    modelListTitle: [
      "Choose a model",
      "Sign-in model list title",
      "Heading of the list the sign-in's starting model is chosen from.",
    ],
    modelListPlaceholder: [
      "Search models",
      "Sign-in model search hint",
      "Hint in the search field of the list the sign-in's starting model is chosen from.",
    ],
    reasoningBadge: [
      "reasoning",
      "Reasoning badge",
      "Said of a model that takes reasoning levels; {icon} is the reasoning icon and {levels} lists the levels.",
    ],
    windowBadge: [
      "{tokens} window (chosen)",
      "Chosen window badge",
      "Shown instead of the context window when you chose one in Context windows; {tokens} is a number like 1M.",
    ],
    fullWindowBadge: [
      "${usd} to fill it",
      "Full window cost badge",
      "Input cost of one request that fills the chosen window, when the provider published a price; {usd} is US dollars.",
    ],
    windowRefusedBadge: [
      "chosen window too large",
      "Window refused note",
      "Said calmly beside a model whose chosen window is more than it supports; {reason} is the runtime's full explanation, left out by default as it is long.",
    ],
    tiersBadge: [
      "",
      "Service tiers badge",
      "Shown when a model takes service tiers (left out by default); {count} is how many, {tiers} lists them each with its price against standard where known, for example tiers: {count}.",
    ],
    tierBadge: [
      "tier {tier}",
      "Chosen tier badge",
      "Shown beside a model whose chosen service tier is in use; {tier}.",
    ],
    tierRefusedBadge: [
      "chosen tier not offered",
      "Tier refused note",
      "Said calmly beside a model that does not take the tier chosen for it, so nothing is sent for it; {reason} is the runtime's full explanation, left out by default as it is long.",
    ],
    modelTierLabel: [
      "Tier for {model}: {tier}",
      "Model tier entry",
      "Entry of the model page that sets the service tier of the model in use; {model} and {tier} (or the none text).",
    ],
    modelTierNone: [
      "provider default",
      "No model tier text",
      "Shown as the tier of a model that has none of its own.",
    ],
    modelTierHint: [
      "Enter steps through the tiers this model takes, then clears the choice.",
      "Model tier hint",
      "Describes the entry that sets the tier of the model in use.",
    ],
    windowTitle: [
      "Context window for {model}",
      "Context window group title",
      "Heading of the windows the model in use offers; {model}.",
    ],
    windowOptionLabel: [
      "{tokens} tokens {chosen}",
      "Context window entry",
      "One window a model offers; {tokens} is the exact count, {chosen} the chosen text on the one in use.",
    ],
    windowChosen: ["(chosen)", "Chosen window text", "Marks the window now in use."],
    windowStandard: [
      "standard",
      "Standard window text",
      "Marks the window used when none is chosen.",
    ],
    windowPrice: [
      "${input} in / ${output} out per MTok",
      "Window price text",
      "Price of a window in USD per million tokens; {input} and {output}.",
    ],
    windowPriceNone: [
      "price not listed",
      "Window without price text",
      "Said of a window whose price the provider does not list.",
    ],
    thinkingBadge: [
      "reasoning",
      "Thinking badge",
      "Marks a model whose thinking can be switched; {icon} is the reasoning icon.",
    ],
    visionBadge: [
      "vision",
      "Vision badge",
      "Marks a model that reads images; {icon} is the vision icon.",
    ],
    groupRoles: ["Roles", "Roles group", "Group of the jobs a model can be bound to."],
    roleBadge: [
      "for {roles}",
      "Role badge",
      "Marks a model bound to a role; {roles} lists the roles' names.",
    ],
    roleEntry: [
      "{role}: {model}",
      "Role entry",
      "Entry that chooses a role's model; {role} and {model} (or the unbound text).",
    ],
    cycleNotice: ["Model: {model}", "Cycle notice", "Said after cycling to a model; {model}."],
    cycleNone: [
      "No other model to switch to.",
      "Cycle refusal",
      "Said when cycling finds no other model.",
    ],
    noModel: [
      "No listed model is in use, so there is no reasoning effort to set. Choose one with /model.",
      "No model refusal",
      "Said when /effort finds no model in use.",
    ],
    noReasoning: [
      "{model} takes no reasoning effort.",
      "No reasoning refusal",
      "Said when /effort is used with a model that has no reasoning levels; {model}.",
    ],
    confirmTitle: [
      "Send your prompts to {origin}?",
      "Host confirmation title",
      "Heading of the card that asks before a remote host is used; {origin}.",
    ],
    confirmBody: [
      "Your prompts and the code in them will be sent to this host. Allow it only if you trust it.",
      "Host confirmation warning",
      "Warning on the card that asks before a remote host is used.",
    ],
    confirmAllow: ["Allow", "Allow button", "Confirms the remote host."],
    flowAgent: [
      "provider's own agent",
      "Agent flow",
      "Names a sign-in that runs the provider's own agent program and signs in inside it.",
    ],
    agentInstruction: [
      "The agent opened its own Google sign-in in your browser. Finish it there; if no page opened, use this address:",
      "Agent sign-in instruction",
      "Tells how to finish a sign-in done inside a provider's own agent.",
    ],
    installTitle: [
      "Install {provider}'s agent?",
      "Agent install title",
      "Heading of the card that asks before a provider's agent program is downloaded; {provider}.",
    ],
    installBody: [
      "This downloads a program from the source below and runs it on this machine. Nothing is downloaded until you approve this exact release.",
      "Agent install notice",
      "Warning on the card that asks before a provider's agent program is downloaded.",
    ],
    installApprove: ["Install this release", "Agent install button", "Approves the shown release."],
    urlLabel: [
      "Endpoint URL",
      "Endpoint address label",
      "Label of the address field of an endpoint sign-in.",
    ],
    signInButton: [
      "Sign in",
      "Endpoint sign-in button",
      "Signs in to an endpoint that takes an address as well as a key.",
    ],
    agentUpdateButton: [
      "Update agent",
      "Agent update button",
      "Looks for a newer release of the provider's agent and shows it for approval.",
    ],
    agentRemoveButton: [
      "Remove agent",
      "Agent remove button",
      "Deletes the provider's agent program; the account stays until signed out.",
    ],
    agentUpdated: [
      "Updated {provider}'s agent to {version}.",
      "Agent updated text",
      "Shown after an approved update; {provider} and {version}.",
    ],
    agentCurrent: [
      "{provider}'s agent is up to date ({version}).",
      "Agent current text",
      "Shown when the published release is the one installed; {provider} and {version}.",
    ],
    agentRemoved: [
      "Removed {provider}'s agent.",
      "Agent removed text",
      "Shown after the agent program was deleted; {provider}.",
    ],
    agentSignedOutDone: [
      "Signed out of {provider} in SyPi. This does not sign its agent out of Google: revoke access at myaccount.google.com/permissions to do that.",
      "Agent signed-out text",
      "Shown after signing out of a provider that signs in through its own agent; {provider}.",
    ],
    installVersion: ["Version", "Agent version label", "Label of the release version."],
    installSource: ["Downloaded from", "Agent source label", "Label of the download address."],
    installSize: ["Size", "Agent size label", "Label of the download size."],
    installChecksum: ["SHA-256", "Agent checksum label", "Label of the published checksum."],
    installVerification: [
      "Verification",
      "Agent verification label",
      "Label of how the download is checked.",
    ],
    installLocation: ["Installed to", "Agent location label", "Label of the install folder."],
    installRuns: ["Runs", "Agent program label", "Label of the program and its arguments."],
    installLicense: ["License", "Agent license label", "Label of the program's license."],
    installUnknownSize: ["not published", "Unknown size text", "Said when the size is unknown."],
  },
);

const modelsCycleFavourites = boolSetting({
  id: "models.cycleFavourites",
  default: true,
  description:
    "Cycling models by key goes through the favourites when some are set; off cycles through every model.",
  ui: { tab: "Behaviour", group: "Models", label: "Cycle favourites only" },
});
const modelsMaxResults = intSetting({
  id: "models.maxResults",
  default: 60,
  min: 5,
  max: 500,
  description: "Most models the picker lists at once.",
  ui: { tab: "Appearance", group: "Models", label: "Most results" },
});
const modelsProviderOrder = textSetting({
  id: "models.providerOrder",
  default: "",
  empty: true,
  description:
    "Providers listed first in the model picker, by name or id, separated by commas; the rest follow in the runtime's order.",
  ui: { tab: "Behaviour", group: "Models", label: "Provider order" },
});
const modelsHidden = textSetting({
  id: "models.hidden",
  default: "",
  empty: true,
  description:
    "Models kept out of the picker and the cycle key, by id or name, separated by commas. The model in use is always listed.",
  ui: { tab: "Behaviour", group: "Models", label: "Hidden models" },
});
const modelsDisabledProviders = textSetting({
  id: "models.disabledProviders",
  default: "",
  empty: true,
  pattern: /^(?:[A-Za-z0-9_.-]+(?:, *|$))*$/u,
  expect: "provider ids separated by commas",
  description:
    "Providers turned off, by id (anthropic, openai, ...), separated by commas. None of their models is listed or offered in a picker, and SyPi stops asking them for their model lists. Accounts stay signed in.",
  ui: { tab: "Models", group: "Providers", label: "Disabled providers" },
});
const modelsCycleOrder = withEditor(
  textSetting({
    id: "models.cycleOrder",
    default: "",
    empty: true,
    pattern: new RegExp(`^(?:(?:${MODEL_ROLES.join("|")})(?:, *|$))*$`, "u"),
    expect: `roles (${MODEL_ROLES.join(", ")}) separated by commas`,
    description:
      "Roles whose models the cycle key walks, in this order, instead of the favourites; a role without a model is skipped.",
    ui: { tab: "Behaviour", group: "Models", label: "Cycle roles" },
  }),
  { kind: "ordered", options: MODEL_ROLES },
);
/** The models chosen lately, latest first, kept between runs; not meant to be edited by hand. */
export const modelsRecent = sensitive(
  textSetting({
    id: "models.recent",
    default: "",
    empty: true,
    description:
      "Keys of the models chosen lately, latest first, separated by commas. Kept by the picker.",
    ui: { tab: "Behaviour", group: "Models", label: "Recent model keys" },
  }),
);

export const MODELS_EXTRA_SETTINGS: readonly SettingDefinition[] = [
  ...Object.values(EXTRA_TEXT),
  modelsCycleFavourites,
  modelsMaxResults,
  modelsRecent,
  modelsProviderOrder,
  modelsHidden,
  modelsCycleOrder,
  modelsDisabledProviders,
  ...MODELS_CATALOG_SETTINGS,
  ...MODELS_SIGN_IN_TEXT,
  modelsLoginDetailsWidth,
  ...MODEL_TUNING_SETTINGS,
  ...MODEL_FALLBACK_SETTINGS,
  ...MODELS_CUSTOM_FILE_SETTINGS,
] as readonly SettingDefinition[];

export const list = (value: string): string[] =>
  value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");

export type ModelsExtraConfig = TextValues<typeof EXTRA_TEXT> &
  ReturnType<typeof modelsCatalogConfig> &
  ReturnType<typeof modelsSignInText> &
  ModelTuningConfig &
  ModelFallbackConfig &
  ModelsCustomFileConfig & {
    readonly providerOrder: readonly string[];
    readonly hidden: readonly string[];
    /** Provider ids whose models are hidden and whose model lists are not requested. */
    readonly disabledProviders: readonly string[];
    /** Roles the cycle key walks; empty cycles the favourites or every model. */
    readonly cycleOrder: readonly ModelRole[];
    readonly cycleFavourites: boolean;
    readonly maxResults: number;
    readonly recentKeys: readonly string[];
  };

export const modelsExtraConfig = (
  get: <T>(definition: SettingDefinition<T>) => T,
): ModelsExtraConfig => ({
  ...textValues(EXTRA_TEXT, get),
  ...modelsCatalogConfig(get),
  ...modelsSignInText(get),
  ...modelTuningConfig(get),
  ...modelFallbackConfig(get),
  ...modelsCustomFileConfig(get),
  providerOrder: list(get(modelsProviderOrder)),
  hidden: list(get(modelsHidden)),
  disabledProviders: list(get(modelsDisabledProviders)),
  cycleOrder: list(get(modelsCycleOrder)) as ModelRole[],
  cycleFavourites: get(modelsCycleFavourites),
  maxResults: get(modelsMaxResults),
  recentKeys: list(get(modelsRecent)),
});
