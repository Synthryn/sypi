/**
 * What OpenAI and Anthropic document per model and no model listing reports: service tiers, cache
 * lifetimes, hosted search and long-context billing. Check every rule here against the vendors'
 * pages together, then move the date; a model that is not named gets only what every model takes.
 *
 * OpenAI: pricing, prompt-caching, deprecations and the model pages on developers.openai.com.
 * Anthropic: pricing, fast-mode and models/overview on platform.claude.com.
 */
export const PROVIDER_RULES_CHECKED_ON = "2026-12-26";

interface OpenAiRule {
  readonly models: readonly string[];
  /** Taken at half the standard price. */
  readonly flex?: true;
  /** The price of `priority` (Fast mode) against standard; absent when the model has none. */
  readonly priority?: number;
  /**
   * How a cache lifetime is asked for: `ttl` is `prompt_cache_options.ttl`, `day` is a retention of
   * 24 hours and nothing else, `either` is a retention of in memory or 24 hours.
   */
  readonly cache?: "ttl" | "day" | "either";
  /** Top-level `instructions` go after the input, past the cache, and are billed in full every time. */
  readonly uncachedInstructions?: true;
}

const OPENAI_RULES: readonly OpenAiRule[] = [
  {
    models: ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol"],
    priority: 2,
    cache: "ttl",
    uncachedInstructions: true,
  },
  {
    models: ["gpt-6.1-sol", "gpt-6.1-terra", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna"],
    flex: true,
    priority: 2,
    cache: "ttl",
  },
  {
    models: ["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"],
    flex: true,
    priority: 2,
    cache: "ttl",
  },
  { models: ["gpt-5.5"], flex: true, priority: 2.5, cache: "day" },
  { models: ["gpt-5.5-pro"], flex: true, cache: "day" },
  { models: ["gpt-5.4", "gpt-5.2", "gpt-5.1"], flex: true, priority: 2, cache: "either" },
  { models: ["gpt-5.4-mini"], flex: true, priority: 2 },
  { models: ["gpt-5.4-pro", "gpt-5.4-nano"], flex: true },
  { models: ["gpt-5.3-codex"], priority: 2 },
  // No longer on the price list; the tiers are the last ones documented.
  { models: ["gpt-5"], flex: true, priority: 2, cache: "either" },
  { models: ["gpt-5-mini"], flex: true, priority: 2 },
  { models: ["gpt-5-nano"], flex: true },
  {
    models: ["gpt-5.1-codex-max", "gpt-5.1-codex", "gpt-5.1-codex-mini", "gpt-5.1-chat-latest"],
    cache: "either",
  },
  { models: ["gpt-4.1"], priority: 1.75, cache: "either" },
  { models: ["gpt-4.1-mini"], priority: 1.75 },
  { models: ["gpt-4o"], priority: 1.7 },
  { models: ["gpt-4o-mini"], priority: 1.67 },
];
const OPENAI_BY_MODEL = new Map(
  OPENAI_RULES.flatMap((rule) => rule.models.map((model) => [model, rule] as const)),
);

/** The rule for a model id, with or without its snapshot date. */
export const openaiRule = (model: string): Omit<OpenAiRule, "models"> | undefined =>
  OPENAI_BY_MODEL.get(model.replace(/-\d{4}-\d{2}-\d{2}$/u, ""));

/** Whether OpenAI's Responses service runs its hosted `web_search` tool for the model. */
export const openaiHostedSearch = (model: string): boolean =>
  /^gpt-(?:[56](?![0-9])|4o|4\.1(?!-nano))/u.test(model);

/** Models that take `speed: "fast"`, at twice the standard price. */
export const anthropicFast = (model: string): boolean =>
  /^claude-(?:fable-5-2|mythos-5-2|opus-5-5|opus-5)(?:-\d{8})?$/u.test(model);

/**
 * Claude 4.6 and later: the whole window without a beta header. All but Haiku 5.5 bill it at the
 * standard price; Haiku 5.5 bills a prompt over 100,000 tokens higher.
 */
export const anthropicFullWindow = (model: string): boolean =>
  /^claude-(?:(?:opus|sonnet)-4-[6-9]|(?:opus|sonnet|haiku|fable|mythos)-[5-9])(?!\d)|^claude-mythos-preview/u.test(
    model,
  );
export const anthropicLongPromptFrom = (model: string): number | undefined =>
  /^claude-haiku-5-5(?!\d)/u.test(model) ? 100_000 : undefined;
