import { isRecord, oneOf } from "./value-guards.ts";
/** Jobs a person may bind a model to besides the profile's own (`default`). */
export const MODEL_ROLES = ["fast", "slow", "plan", "vision", "task", "memory", "commit"] as const;
export type ModelRole = (typeof MODEL_ROLES)[number];
export interface ModelControls {
  readonly effort?: string;
  readonly thinking?: "on" | "off";
  readonly budget?: number;
}
/** Sampling a person sets for every request; a field left out sends nothing. */
export type Sampling = {
  readonly temperature?: number;
  readonly topP?: number;
  readonly topK?: number;
  readonly minP?: number;
  readonly presencePenalty?: number;
  readonly repetitionPenalty?: number;
  readonly textVerbosity?: "low" | "medium" | "high";
};
const SAMPLING_RANGES = {
  temperature: [0, 2],
  topP: [0, 1],
  topK: [1, 1000],
  minP: [0, 1],
  presencePenalty: [-2, 2],
  repetitionPenalty: [0, 2],
} as const;
/** Keep-alive tuning: `auto` stops once the prompt reaches the smaller of the window share and the token limit; `keepalive` never stops for size. */
export type CacheWarming = {
  readonly strategy: "auto" | "keepalive";
  readonly compactPercent: number;
  readonly compactTokens: number;
  readonly maxIdleMinutes: number;
};
const isCacheWarming = (value: unknown): value is CacheWarming =>
  isRecord(value) &&
  Object.keys(value).length === 4 &&
  (value["strategy"] === "auto" || value["strategy"] === "keepalive") &&
  ["compactPercent", "compactTokens", "maxIdleMinutes"].every((key) => {
    const field = value[key];
    return typeof field === "number" && Number.isSafeInteger(field) && field >= 1;
  });
/** What the person sets on a model request besides reasoning: sampling, a routing variant, a tier. */
export type RequestTuning = {
  readonly sampling?: Sampling;
  /** OpenRouter routing suffix (`nitro`, `floor`, `online`, `exacto`). */
  readonly openrouterVariant?: string;
  readonly openaiTier?: string;
  readonly anthropicTier?: string;
  readonly fireworksTier?: string;
  readonly googleTier?: string;
  /** A tier chosen per model id; it wins over the provider-wide one for that model. */
  readonly modelTiers?: Readonly<Record<string, string>>;
  /** How long a provider keeps the request prefix cached; absent sends no caching fields. */
  readonly cacheRetention?: "short" | "long";
  /**
   * Present while prompt-cache keep-alive is on: after an idle gap the runtime re-sends the last
   * Messages request with a one-token answer cap shortly before its cache entry expires. Needs
   * `cacheRetention`; ignored without it.
   */
  readonly cacheWarming?: CacheWarming;
  /**
   * Present while the Anthropic cache_touch keepalive is on: a subscription request on the long cache
   * asks for the keepalive beta and the runtime renews its cache record every 30 seconds while the
   * session is open and recently active. Needs `cacheRetention: "long"`; ignored without it.
   */
  readonly cacheKeepalive?: true;
  /** Present while connection prewarm is on: the runtime opens the provider's connection before the first turn, sending no credentials. */
  readonly connectionPrewarm?: true;
  /** Present while the person hides thinking: Anthropic's own account is asked to leave the thinking text out of its reply (the signature still comes back). */
  readonly omitThinking?: true;
  /** Present while OpenAI's own Responses requests may use its hosted web search in place of the session's search tool. */
  readonly nativeSearch?: true;
  /** The context window in tokens the person chose per model id; a model not named keeps the provider's own. */
  readonly contextWindows?: Readonly<Record<string, number>>;
};
/** Anthropic's standard window; a larger one is a beta the request has to ask for. */
export const STANDARD_CONTEXT_WINDOW = 200_000;
/** The windows a route has: the one used when nothing is chosen and, only where it can be turned on, a larger one. */
export interface ContextWindowPlan {
  /** The provider's own largest, when it said. */
  readonly max?: number;
  /** The window used when nothing is chosen; unknown when the provider did not say. */
  readonly standard?: number;
  /** A larger window that costs differently and has to be turned on; only Anthropic's own account has one. */
  readonly extended?: number;
}
/**
 * The windows `max` (the provider's largest, when it said) gives on a route. `longContext` is
 * Anthropic's own account, the only route that has a 1M beta: there the standard window is 200,000
 * tokens and the largest is the extended one. Everywhere else the standard window is the provider's own.
 */
export function contextWindowPlan(
  max: number | null | undefined,
  longContext: boolean,
): ContextWindowPlan {
  if (max === undefined || max === null)
    return longContext ? { standard: STANDARD_CONTEXT_WINDOW } : {};
  return longContext && max > STANDARD_CONTEXT_WINDOW
    ? { max, standard: STANDARD_CONTEXT_WINDOW, extended: max }
    : { max, standard: max };
}
/**
 * The window a request uses: the one chosen when the route can use it, none when it cannot, and a
 * reason. Any value up to the standard window is taken (earlier compaction, a smaller bill); above
 * it only where the route has an extended window to turn on, and never above the provider's largest.
 * A larger window is never taken without a choice.
 */
export function contextWindowChoice(
  chosen: number | undefined,
  plan: ContextWindowPlan,
): { readonly window?: number; readonly refused?: string } {
  if (chosen === undefined) return {};
  if (plan.max !== undefined && chosen > plan.max)
    return { refused: `${chosen} tokens is more than the ${plan.max} this model supports` };
  if (plan.standard === undefined)
    return {
      refused: `${chosen} tokens cannot be checked: the provider did not report this model's window`,
    };
  if (chosen > plan.standard && plan.extended === undefined)
    return {
      refused: `${chosen} tokens is more than the ${plan.standard} standard window, and this route has no larger window to turn on`,
    };
  return { window: chosen };
}
const VARIANTS = ["nitro", "floor", "online", "exacto"];
const TIERS = {
  openaiTier: ["auto", "default", "flex", "priority"],
  anthropicTier: ["auto", "standard_only", "fast"],
  fireworksTier: ["priority"],
  googleTier: ["auto", "default", "flex", "priority"],
};
/** Every tier a per-model choice may name; `fast` is Anthropic's faster-output mode (the `speed` field), sent only to a model that takes it. */
export const ALL_TIERS: readonly string[] = [
  ...new Set([...TIERS.openaiTier, ...TIERS.anthropicTier]),
];

/** One service tier a model takes; `multiplier` is its price against the standard one, when known. */
export interface ServiceTier {
  readonly id: string;
  readonly multiplier?: number;
}
export type TierProvider = "openai" | "anthropic" | "fireworks" | "google";

/** The tier family of an account's provider id; Google's API-key account is the `generate-content` provider. */
export function tierProviderOf(providerId: string | undefined): TierProvider | undefined {
  if (providerId === "generate-content") return "google";
  return providerId === "openai" || providerId === "anthropic" || providerId === "fireworks"
    ? providerId
    : undefined;
}
// UNVERIFIED-OFFLINE: vendor-documented model lists, not account entitlement; extend as vendors add models.
const OPENAI_FLEX = /^(?:o3|o4-mini|gpt-5(?:\.\d+)?(?:-mini|-nano)?)(?:-\d{4}-\d{2}-\d{2})?$/u;
const OPENAI_PRIORITY =
  /^(?:o3|o4-mini|gpt-4\.1(?:-mini)?|gpt-4o(?:-mini)?|gpt-5(?:\.\d+)?(?:-codex|-mini)?)(?:-\d{4}-\d{2}-\d{2})?$/u;
const GOOGLE_TIERED = /^(?:models\/)?gemini-(?:2\.5|3)/u;
const ANTHROPIC_FAST = /^claude-(?:fable-5-2|mythos-5-2|opus-5-5|opus-5)(?:-\d{8})?$/u;

/** The tiers a model takes at a provider, standard ones first; a tier not listed is never sent. */
export function modelTiers(provider: TierProvider, model: string): readonly ServiceTier[] {
  // Fireworks' `-fast` models are their own serving path and ignore the tier.
  if (provider === "fireworks") return model.endsWith("-fast") ? [] : [{ id: "priority" }];
  if (provider === "google")
    return GOOGLE_TIERED.test(model)
      ? [{ id: "auto" }, { id: "default" }, { id: "flex", multiplier: 0.5 }, { id: "priority" }]
      : [];
  if (provider === "anthropic")
    return [
      { id: "auto" },
      { id: "standard_only" },
      ...(ANTHROPIC_FAST.test(model) ? [{ id: "fast" }] : []),
    ];
  return [
    { id: "auto" },
    { id: "default" },
    // Flex is billed at about half the standard price, priority at about twice it.
    ...(OPENAI_FLEX.test(model) ? [{ id: "flex", multiplier: 0.5 }] : []),
    ...(OPENAI_PRIORITY.test(model) ? [{ id: "priority", multiplier: 2 }] : []),
  ];
}

/**
 * The tier a request to `model` uses: the model's own choice, else the provider-wide one. A choice
 * the model does not take is not used and comes back with the reason.
 */
export function chosenTier(
  tuning: RequestTuning | undefined,
  provider: TierProvider,
  model: string,
): { readonly tier?: string; readonly refused?: string } {
  const tier = tuning?.modelTiers?.[model] ?? tuning?.[`${provider}Tier`];
  if (tier === undefined) return {};
  return modelTiers(provider, model).some(({ id }) => id === tier)
    ? { tier }
    : { refused: `${model} does not take the ${tier} tier` };
}
/** The tuning a client sends with its policy; `undefined` when it is not valid. */
export function parseRequestTuning(value: unknown): RequestTuning | undefined {
  if (!isRecord(value)) return undefined;
  const {
    sampling,
    openrouterVariant,
    openaiTier,
    anthropicTier,
    fireworksTier,
    googleTier,
    modelTiers: perModel,
    cacheRetention,
    cacheWarming,
    cacheKeepalive,
    connectionPrewarm,
    omitThinking,
    nativeSearch,
    contextWindows,
    ...extra
  } = value;
  if (
    Object.keys(extra).length > 0 ||
    (openrouterVariant !== undefined && !oneOf(VARIANTS, openrouterVariant)) ||
    (openaiTier !== undefined && !oneOf(TIERS.openaiTier, openaiTier)) ||
    (anthropicTier !== undefined && !oneOf(TIERS.anthropicTier, anthropicTier)) ||
    (fireworksTier !== undefined && !oneOf(TIERS.fireworksTier, fireworksTier)) ||
    (googleTier !== undefined && !oneOf(TIERS.googleTier, googleTier)) ||
    (perModel !== undefined &&
      !(isRecord(perModel) && Object.values(perModel).every((tier) => oneOf(ALL_TIERS, tier)))) ||
    (cacheRetention !== undefined && !oneOf(["short", "long"], cacheRetention)) ||
    (cacheWarming !== undefined && !isCacheWarming(cacheWarming)) ||
    (cacheKeepalive !== undefined && cacheKeepalive !== true) ||
    (connectionPrewarm !== undefined && connectionPrewarm !== true) ||
    (omitThinking !== undefined && omitThinking !== true) ||
    (nativeSearch !== undefined && nativeSearch !== true) ||
    (contextWindows !== undefined &&
      !(
        isRecord(contextWindows) &&
        Object.values(contextWindows).every(
          (tokens) => typeof tokens === "number" && Number.isSafeInteger(tokens) && tokens >= 1000,
        )
      ))
  )
    return undefined;
  if (sampling === undefined) return Object.freeze(value as RequestTuning);
  if (!isRecord(sampling)) return undefined;
  for (const [key, field] of Object.entries(sampling)) {
    const range = (SAMPLING_RANGES as Record<string, readonly [number, number]>)[key];
    const ok =
      key === "textVerbosity"
        ? oneOf(["low", "medium", "high"], field)
        : range !== undefined &&
          typeof field === "number" &&
          Number.isFinite(field) &&
          field >= range[0] &&
          field <= range[1] &&
          (key !== "topK" || Number.isInteger(field));
    if (!ok) return undefined;
  }
  return Object.freeze(value as RequestTuning);
}
/** What one model offers, as the merged listing records it (`ProviderModelInfo["reasoning"]`). */
export interface ModelReasoning {
  readonly efforts: readonly string[];
  readonly thinking: readonly ("on" | "off")[];
  readonly budget?: { readonly min: number; readonly max: number };
}

interface Dialect {
  readonly efforts: readonly string[];
  readonly thinking: boolean;
  /** Largest thinking budget the wire format takes; absent when it has no budget field. */
  readonly budgetMax?: number;
}
const RESPONSES = ["none", "minimal", "low", "medium", "high", "xhigh"];
// What each wire format can phrase, whatever a catalog claims.
const DIALECTS: Readonly<Record<string, Dialect>> = {
  responses: { efforts: RESPONSES, thinking: false },
  "xai-responses": { efforts: RESPONSES, thinking: false },
  "azure-responses": { efforts: RESPONSES, thinking: false },
  "meta-responses": { efforts: RESPONSES, thinking: false },
  openai: { efforts: RESPONSES, thinking: false },
  "openai-codex": { efforts: RESPONSES, thinking: false },
  openrouter: { efforts: [...RESPONSES, "max"], thinking: false },
  messages: {
    efforts: ["low", "medium", "high", "xhigh", "max"],
    thinking: true,
    budgetMax: 128000,
  },
  anthropic: {
    efforts: ["low", "medium", "high", "xhigh", "max"],
    thinking: true,
    budgetMax: 128000,
  },
  "bedrock-converse": {
    efforts: ["low", "medium", "high", "xhigh", "max"],
    thinking: true,
    budgetMax: 128000,
  },
  "generate-content": { efforts: [], thinking: true, budgetMax: 32768 },
  deepseek: { efforts: ["low", "high", "max"], thinking: true },
  moonshot: { efforts: ["low", "high", "max"], thinking: true },
  cerebras: { efforts: ["none", "low", "medium", "high"], thinking: false },
  groq: { efforts: ["none", "default", "low", "medium", "high"], thinking: false },
  fireworks: { efforts: ["none", "low", "medium", "high"], thinking: false },
};
// Other chat-completions services take `reasoning_effort` and a `thinking` switch.
const GENERIC: Dialect = { efforts: [...RESPONSES, "max"], thinking: true };

/** The part of `reasoning` the dialect can phrase; null when nothing is left. */
export function dialectReasoning(
  family: string,
  reasoning: ModelReasoning | null | undefined,
): ModelReasoning | null {
  if (!reasoning) return null;
  const dialect = DIALECTS[family] ?? GENERIC;
  const efforts = reasoning.efforts.filter((effort) => dialect.efforts.includes(effort));
  const thinking = dialect.thinking ? reasoning.thinking : [];
  const budget =
    reasoning.budget && dialect.budgetMax !== undefined && reasoning.budget.min <= dialect.budgetMax
      ? { min: reasoning.budget.min, max: Math.min(reasoning.budget.max, dialect.budgetMax) }
      : undefined;
  return efforts.length === 0 && thinking.length === 0 && budget === undefined
    ? null
    : { efforts, thinking, ...(budget ? { budget } : {}) };
}
/** Accepts only controls inside what the merged record offers and the dialect can phrase. */
export function validateModelControls(
  family: string,
  model: string,
  value: unknown,
  reasoning: ModelReasoning | null | undefined,
): ModelControls {
  if (!isRecord(value)) throw new Error("Invalid model controls");
  const controls = value;
  const supported: Partial<ModelReasoning> = dialectReasoning(family, reasoning) ?? {};
  if (
    Object.keys(controls).some((key) => !["effort", "thinking", "budget"].includes(key)) ||
    (controls["effort"] !== undefined &&
      (typeof controls["effort"] !== "string" ||
        !(supported.efforts ?? []).includes(controls["effort"]))) ||
    (controls["thinking"] !== undefined &&
      !(
        oneOf(["on", "off"], controls["thinking"]) &&
        (supported.thinking ?? []).includes(controls["thinking"])
      )) ||
    (controls["budget"] !== undefined &&
      (!supported.budget ||
        typeof controls["budget"] !== "number" ||
        !Number.isSafeInteger(controls["budget"]) ||
        controls["budget"] < supported.budget.min ||
        controls["budget"] > supported.budget.max)) ||
    (controls["thinking"] === "off" &&
      (controls["budget"] !== undefined || controls["effort"] !== undefined))
  ) {
    throw new Error(`Unsupported effort/thinking controls for ${family} model ${model}`);
  }
  return Object.freeze({ ...controls });
}
