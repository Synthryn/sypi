import {
  ALL_TIERS,
  type RequestTuning,
} from "../../../../../packages/protocol/src/model-controls.ts";
import { cacheWarmingSettings, cacheWarmingTuning, connectionPrewarm } from "./cache-warming.ts";
import { isRecord } from "../files.ts";
import {
  boolSetting,
  choiceSetting,
  intSetting,
  objectSetting,
  sensitive,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";

/** The effort words `/effort` takes; `max` is the highest the model lists. */
export const EFFORT_LEVELS = ["low", "medium", "high", "max"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

export const effortDefault = choiceSetting({
  id: "effort.default",
  default: "auto",
  options: ["auto", "default", ...EFFORT_LEVELS],
  description:
    "Reasoning effort a model starts with when it is chosen or cycled to and takes that level; default leaves the model's own. auto rates each prompt with one extra short request to the fast model role (the prompt text goes to that role's provider; waits at most effort.autoTimeoutMs, then the level in use stays) and uses the level it names, up to effort.autoCeiling; without a fast role it makes no request and leaves the level alone. A level you set with /effort or the model page is used as it is, with no extra request.",
  ui: { tab: "Models", group: "Reasoning effort", label: "Default effort" },
});
const effortAutoCeiling = choiceSetting({
  id: "effort.autoCeiling",
  default: "high",
  options: EFFORT_LEVELS,
  description:
    "The highest level auto effort may choose, however hard the fast model rates a prompt. Only used while effort.default is auto.",
  ui: { tab: "Models", group: "Reasoning effort", label: "Auto effort ceiling" },
});
const effortAutoTimeout = intSetting({
  id: "effort.autoTimeoutMs",
  default: 4000,
  min: 500,
  max: 60000,
  description:
    "How long auto effort waits for the fast model's rating, in milliseconds, before the prompt goes out on the level already in use. Only used while effort.default is auto.",
  ui: { tab: "Models", group: "Reasoning effort", label: "Auto effort timeout (ms)" },
});
const effortBudgets = objectSetting<Readonly<Partial<Record<EffortLevel, number>>>>({
  id: "effort.budgets",
  default: {},
  description:
    "Thinking budget in tokens per level (low, medium, high, max) for models that take a budget instead of levels; clamped to the model's range.",
  ui: { tab: "Models", group: "Reasoning effort", label: "Level budgets" },
  parse(value) {
    if (!isRecord(value)) return { error: "must be a table of level to tokens" };
    const budgets: Partial<Record<EffortLevel, number>> = {};
    for (const [level, tokens] of Object.entries(value)) {
      if (!(EFFORT_LEVELS as readonly string[]).includes(level))
        return { error: `unknown level ${level}; use ${EFFORT_LEVELS.join(", ")}` };
      if (
        typeof tokens !== "number" ||
        !Number.isInteger(tokens) ||
        tokens < 1 ||
        tokens > 1_000_000
      )
        return { error: `${level} must be a whole number of tokens from 1 to 1000000` };
      budgets[level as EffortLevel] = tokens;
    }
    return { value: budgets };
  },
});

/** A decimal as text so that empty can mean "send nothing"; `pattern` holds the range. */
const decimal = (
  key: string,
  label: string,
  description: string,
  pattern: RegExp,
  expect: string,
) =>
  textSetting({
    id: `models.${key}`,
    default: "",
    empty: true,
    pattern,
    expect,
    description: `${description} Empty sends nothing; only hosts that take it get it.`,
    ui: { tab: "Models", group: "Sampling", label },
  });
const temperature = decimal(
  "temperature",
  "Temperature",
  "Sampling temperature. Not sent to OpenAI reasoning models, which refuse it.",
  /^(?:[01](?:\.\d+)?|2(?:\.0+)?)$/u,
  "a number from 0 to 2",
);
const topP = decimal(
  "topP",
  "Top P",
  "Nucleus sampling mass. Not sent to OpenAI reasoning models, which refuse it.",
  /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/u,
  "a number from 0 to 1",
);
const minP = decimal(
  "minP",
  "Min P",
  "Least probability, relative to the likeliest token, a token needs.",
  /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/u,
  "a number from 0 to 1",
);
const presencePenalty = decimal(
  "presencePenalty",
  "Presence penalty",
  "Penalty on tokens already used. Not sent to OpenAI reasoning models, which refuse it.",
  /^-?(?:[01](?:\.\d+)?|2(?:\.0+)?)$/u,
  "a number from -2 to 2",
);
const repetitionPenalty = decimal(
  "repetitionPenalty",
  "Repetition penalty",
  "Multiplier against repeated tokens.",
  /^(?:[01](?:\.\d+)?|2(?:\.0+)?)$/u,
  "a number from 0 to 2",
);
const topK = intSetting({
  id: "models.topK",
  default: 0,
  min: 0,
  max: 1000,
  description:
    "Sample from the K likeliest tokens. 0 sends nothing; only hosts that take it get it.",
  ui: { tab: "Models", group: "Sampling", label: "Top K" },
});
const textVerbosity = choiceSetting({
  id: "models.textVerbosity",
  default: "unset",
  options: ["unset", "low", "medium", "high"],
  description: "How long OpenAI's Responses answers are. Unset sends nothing.",
  ui: { tab: "Models", group: "Sampling", label: "Answer length" },
});
// A tier or a routing variant changes what a request costs or where it goes.
const openrouterVariant = sensitive(
  choiceSetting({
    id: "models.openrouterVariant",
    default: "none",
    options: ["none", "nitro", "floor", "online", "exacto"],
    description:
      "Routing suffix added to OpenRouter model ids that name none: nitro (fastest), floor (cheapest), online (with web search) or exacto.",
    ui: { tab: "Models", group: "Routing", label: "OpenRouter variant" },
  }),
);
export const tierOpenai = sensitive(
  choiceSetting({
    id: "models.tierOpenai",
    default: "unset",
    options: ["unset", "auto", "default", "flex", "priority"],
    description:
      "Service tier of OpenAI requests (flex is cheaper and slower, priority is faster and costs more). A model that does not take the tier is sent nothing. Unset sends nothing.",
    ui: { tab: "Models", group: "Routing", label: "OpenAI tier" },
  }),
);
export const tierAnthropic = sensitive(
  choiceSetting({
    id: "models.tierAnthropic",
    default: "unset",
    options: ["unset", "auto", "standard_only", "fast"],
    labels: { unset: "Not set", standard_only: "Standard only", fast: "Fast" },
    description:
      "Service tier of Anthropic requests. fast is the faster-output mode (premium price), sent only to the models that offer it; any other model is sent nothing. Unset sends nothing.",
    ui: { tab: "Models", group: "Routing", label: "Anthropic tier" },
  }),
);

const tierFireworks = sensitive(
  choiceSetting({
    id: "models.tierFireworks",
    default: "unset",
    options: ["unset", "priority"],
    description:
      "Serving path of Fireworks requests. priority sends service_tier priority: steadier at peak traffic, at a higher price. Fireworks' -fast models are their own path and are sent nothing. Unset sends nothing.",
    ui: { tab: "Models", group: "Routing", label: "Fireworks tier" },
  }),
);
export const tierGoogle = sensitive(
  choiceSetting({
    id: "models.tierGoogle",
    default: "unset",
    options: ["unset", "auto", "default", "flex", "priority"],
    description:
      "Service tier of Gemini API requests (flex is cheaper and slower, priority is faster and costs more). Vertex AI ignores it and gets nothing, as does a model that does not take the tier. Unset sends nothing.",
    ui: { tab: "Models", group: "Routing", label: "Gemini tier" },
  }),
);

// A long cache costs more to write; a project file must not choose it.
const cacheRetention = sensitive(
  choiceSetting({
    id: "models.cacheRetention",
    default: "short",
    options: ["short", "long", "off"],
    description:
      "How long Anthropic and OpenAI keep the start of a request (instructions, tools, earlier messages) cached so a repeat costs less: short is about 5 minutes on Anthropic and in memory on OpenAI; long is 1 hour on Anthropic and 24 hours on OpenAI, which costs more to write; off sends no caching fields.",
    ui: { tab: "Models", group: "Routing", label: "Prompt cache" },
  }),
);

// A larger window costs more per request and is a paid beta on some providers.
export const contextWindows = sensitive(
  objectSetting<Readonly<Record<string, number>>>({
    id: "models.contextWindows",
    default: {},
    description:
      "Context window in tokens per model id. A model not listed uses its standard window: the provider's own limit, or 200000 on Anthropic's own account, where a larger one (up to the model's maximum, for example 1000000) is a paid long-context beta that is only turned on when you choose it. Any value up to the standard window is taken (earlier compaction, a smaller bill). A value above the model's maximum, above the standard window on a route that cannot turn on a larger one (Bedrock, Vertex, no reported maximum), or for a model whose limit is unreported is refused, and the turn says so. Kept in the profile.",
    ui: { tab: "Models", group: "Routing", label: "Context windows" },
    parse(value) {
      if (!isRecord(value)) return { error: "must be a table of model id to tokens" };
      const windows: Record<string, number> = {};
      for (const [model, tokens] of Object.entries(value)) {
        if (
          typeof tokens !== "number" ||
          !Number.isInteger(tokens) ||
          tokens < 1000 ||
          tokens > 100_000_000
        )
          return { error: `${model} must be a whole number of tokens from 1000 to 100000000` };
        windows[model] = tokens;
      }
      return { value: windows };
    },
  }),
);

// Per model, over the provider-wide tier above; kept in the profile like the context windows.
export const modelTiers = sensitive(
  objectSetting<Readonly<Record<string, string>>>({
    id: "models.modelTiers",
    default: {},
    description:
      "Service tier per model id (OpenAI and Gemini: auto, default, flex, priority; Fireworks: priority; Anthropic: auto, standard_only, fast for the models that offer the faster mode at premium prices), over the provider-wide tier. The model list shows which tiers each model takes; a tier the model does not take is refused and nothing is sent for it.",
    ui: { tab: "Models", group: "Routing", label: "Tier per model" },
    parse(value) {
      if (!isRecord(value)) return { error: "must be a table of model id to tier" };
      const tiers: Record<string, string> = {};
      for (const [model, tier] of Object.entries(value)) {
        if (typeof tier !== "string" || !ALL_TIERS.includes(tier))
          return { error: `${model} must be one of ${ALL_TIERS.join(", ")}` };
        tiers[model] = tier;
      }
      return { value: tiers };
    },
  }),
);

/**
 * The service-tier settings the model page offers beside a model: one row per provider that has
 * one. A new tier setting is one more entry here and shows wherever its provider's model is chosen.
 */
export interface TierControl {
  /** The picker's provider id the control belongs to. */
  readonly provider: string;
  readonly label: string;
  readonly setting: SettingDefinition<string>;
  /** Where the applied value shows in `requestTuning`. */
  readonly tuning: "openaiTier" | "anthropicTier" | "fireworksTier" | "googleTier";
}

export const TIER_CONTROLS: readonly TierControl[] = [
  { provider: "openai", label: "Service tier", setting: tierOpenai, tuning: "openaiTier" },
  { provider: "anthropic", label: "Service tier", setting: tierAnthropic, tuning: "anthropicTier" },
  { provider: "fireworks", label: "Service tier", setting: tierFireworks, tuning: "fireworksTier" },
  {
    provider: "generate-content",
    label: "Service tier",
    setting: tierGoogle,
    tuning: "googleTier",
  },
];

export const fastCommand = boolSetting({
  id: "models.fastCommand",
  default: false,
  description:
    "Offer the /fast command, which turns the fast service tier of the model in use on or off (OpenAI, Gemini and Fireworks priority, Anthropic fast mode). Fast tiers cost more. Off by default: with it off /fast does not exist.",
  ui: { tab: "Models", group: "Routing", label: "/fast command" },
});

const omitThinking = boolSetting({
  id: "models.omitThinking",
  default: false,
  description:
    "Ask Anthropic's own account not to send thinking text at all (thinking.display omitted), so replies start sooner when you never read it. Only applies while a thinking setting is sent for the model; other providers have no such switch and are unchanged. Pair with Hide thinking. Off by default.",
  ui: { tab: "Models", group: "Reasoning effort", label: "Skip thinking text" },
});

const openaiNativeSearch = choiceSetting({
  id: "models.openaiNativeSearch",
  default: "auto",
  options: ["auto", "off"],
  description:
    "OpenAI's own Responses service can search the web itself on models that have it built in (the gpt-5 family, gpt-4o, gpt-4.1, o3, o4-mini). auto: such a request carries OpenAI's web search and leaves out the Web search extension's tool, unless your prompt names a tool (\"search for X using tavily\"), which keeps that tool. off: the extension's tool is always used. Custom endpoints, xAI and Meta are never changed.",
  ui: { tab: "Models", group: "Routing", label: "OpenAI native web search" },
});

export const MODEL_TUNING_SETTINGS: readonly SettingDefinition[] = [
  effortDefault,
  effortAutoCeiling,
  effortAutoTimeout,
  effortBudgets,
  temperature,
  topP,
  topK,
  minP,
  presencePenalty,
  repetitionPenalty,
  textVerbosity,
  openrouterVariant,
  tierOpenai,
  tierAnthropic,
  tierFireworks,
  tierGoogle,
  modelTiers,
  fastCommand,
  cacheRetention,
  ...cacheWarmingSettings,
  omitThinking,
  openaiNativeSearch,
  contextWindows,
] as readonly SettingDefinition[];

export interface ModelTuningConfig {
  readonly effortDefault: "auto" | "default" | EffortLevel;
  /** The highest level `auto` may choose. */
  readonly effortAutoCeiling: EffortLevel;
  /** How long the `auto` judge may take, in milliseconds. */
  readonly effortAutoTimeoutMs: number;
  readonly effortBudgets: Readonly<Partial<Record<EffortLevel, number>>>;
  /** What the runtime lays over model requests; nothing set sends nothing. */
  readonly requestTuning: RequestTuning;
}

export function modelTuningConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ModelTuningConfig {
  const sampling: Record<string, number | string> = {};
  const decimals = {
    temperature,
    topP,
    minP,
    presencePenalty,
    repetitionPenalty,
  };
  for (const [key, definition] of Object.entries(decimals)) {
    const text = get(definition);
    if (text !== "") sampling[key] = Number(text);
  }
  if (get(topK) > 0) sampling["topK"] = get(topK);
  const verbosity = get(textVerbosity);
  if (verbosity !== "unset") sampling["textVerbosity"] = verbosity;
  const variant = get(openrouterVariant);
  const openai = get(tierOpenai);
  const anthropic = get(tierAnthropic);
  const fireworks = get(tierFireworks);
  const google = get(tierGoogle);
  const cache = get(cacheRetention);
  const windows = get(contextWindows);
  const perModel = get(modelTiers);
  return {
    effortDefault: get(effortDefault),
    effortAutoCeiling: get(effortAutoCeiling),
    effortAutoTimeoutMs: get(effortAutoTimeout),
    effortBudgets: get(effortBudgets),
    requestTuning: {
      sampling,
      ...(variant === "none" ? {} : { openrouterVariant: variant }),
      ...(openai === "unset" ? {} : { openaiTier: openai }),
      ...(anthropic === "unset" ? {} : { anthropicTier: anthropic }),
      ...(fireworks === "unset" ? {} : { fireworksTier: fireworks }),
      ...(google === "unset" ? {} : { googleTier: google }),
      ...(Object.keys(perModel).length === 0 ? {} : { modelTiers: perModel }),
      ...(cache === "off" ? {} : { cacheRetention: cache }),
      ...(cache === "off" ? {} : cacheWarmingTuning(get)),
      ...(get(connectionPrewarm) ? { connectionPrewarm: true as const } : {}),
      ...(get(omitThinking) ? { omitThinking: true as const } : {}),
      ...(get(openaiNativeSearch) === "auto" ? { nativeSearch: true as const } : {}),
      ...(Object.keys(windows).length === 0 ? {} : { contextWindows: windows }),
    },
  };
}
