/**
 * sypi-budget/config — the domain's tunables, read off the active profile.
 *
 * Read defensively against a local schema; anything missing or malformed falls
 * back to the default. The registry declares `budget` permissively, so the
 * bounds below (integer, non-negative) are still checked here.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { resolveProfile } from "../../core/profile.ts";
import { TOKENIZER_FAMILIES, type TokenizerFamily } from "../../core/tokens.ts";
import { DEFAULT_BREAKPOINT_LIMIT } from "./breakpoints.ts";

/** When a cache-state receipt is surfaced as it happens. */
export type CacheAnnounce = "never" | "changes" | "always";

export interface BudgetConfig {
  /** Worst-case tokens the sealed prefix may spend at session start. */
  readonly prefixTokens: number;
  /** Cumulative worst-case tokens the live conversation window may hold. */
  readonly conversationTokens: number;
  /** Tokens held back from the window for the model's reply. */
  readonly reserveOutputTokens: number;
  /** Surface a receipt when a prefix-invalidation event fires. */
  readonly announce: boolean;
  /** Which cache states interrupt: `changes` stays quiet on an ordinary hit. */
  readonly announceCache: CacheAnnounce;
  /** Per-source value overrides for prefix ranking, keyed by source id. */
  readonly values: Readonly<Record<string, number>>;
  /** Tokenizer family per model, keyed by a lowercase model-id substring. */
  readonly families: Readonly<Record<string, TokenizerFamily>>;
  /** Cache breakpoints the provider allows per request. */
  readonly cacheBreakpoints: number;
  /** Window fill, 0-1, at which the cumulative budget asks for the release valve. */
  readonly compactAtPressure: number;
  /** Open the release valve automatically, rather than only naming it. */
  readonly autoCompact: boolean;
}

export const DEFAULT_BUDGET_CONFIG: BudgetConfig = {
  prefixTokens: 32_000,
  conversationTokens: 120_000,
  reserveOutputTokens: 8_000,
  announce: true,
  announceCache: "changes",
  values: {},
  families: {},
  cacheBreakpoints: DEFAULT_BREAKPOINT_LIMIT,
  compactAtPressure: 0.9,
  autoCompact: true,
};

const BUDGET_SCHEMA = Type.Object({
  prefixTokens: Type.Optional(Type.Integer({ minimum: 0 })),
  conversationTokens: Type.Optional(Type.Integer({ minimum: 0 })),
  reserveOutputTokens: Type.Optional(Type.Integer({ minimum: 0 })),
  announce: Type.Optional(Type.Boolean()),
  announceCache: Type.Optional(
    Type.Union([Type.Literal("never"), Type.Literal("changes"), Type.Literal("always")]),
  ),
  values: Type.Optional(Type.Record(Type.String(), Type.Number())),
  families: Type.Optional(Type.Record(Type.String(), Type.String())),
  cacheBreakpoints: Type.Optional(Type.Integer({ minimum: 0 })),
  compactAtPressure: Type.Optional(Type.Number({ minimum: 0, maximum: 1 })),
  autoCompact: Type.Optional(Type.Boolean()),
});

type RawBudget = {
  prefixTokens?: number;
  conversationTokens?: number;
  reserveOutputTokens?: number;
  announce?: boolean;
  announceCache?: CacheAnnounce;
  values?: Record<string, number>;
  families?: Record<string, string>;
  cacheBreakpoints?: number;
  compactAtPressure?: number;
  autoCompact?: boolean;
};

/** Keep only entries naming a family the estimator is actually calibrated for. */
function readFamilies(raw: Record<string, string> | undefined): Record<string, TokenizerFamily> {
  if (raw === undefined) return {};
  const out: Record<string, TokenizerFamily> = {};
  for (const [model, family] of Object.entries(raw)) {
    if (TOKENIZER_FAMILIES.includes(family as TokenizerFamily)) {
      out[model] = family as TokenizerFamily;
    }
  }
  return out;
}

export function readBudgetConfig(cwd: string, projectTrusted = false): BudgetConfig {
  const profile = resolveProfile(cwd, projectTrusted);
  if (profile === undefined) return DEFAULT_BUDGET_CONFIG;
  const raw: unknown = profile.budget;
  if (raw === undefined) return DEFAULT_BUDGET_CONFIG;
  if (!Check(BUDGET_SCHEMA, raw)) return DEFAULT_BUDGET_CONFIG;
  const value = raw as RawBudget;
  return {
    prefixTokens: value.prefixTokens ?? DEFAULT_BUDGET_CONFIG.prefixTokens,
    conversationTokens: value.conversationTokens ?? DEFAULT_BUDGET_CONFIG.conversationTokens,
    reserveOutputTokens: value.reserveOutputTokens ?? DEFAULT_BUDGET_CONFIG.reserveOutputTokens,
    announce: value.announce ?? DEFAULT_BUDGET_CONFIG.announce,
    announceCache: value.announceCache ?? DEFAULT_BUDGET_CONFIG.announceCache,
    values: value.values ?? DEFAULT_BUDGET_CONFIG.values,
    families: readFamilies(value.families),
    cacheBreakpoints: value.cacheBreakpoints ?? DEFAULT_BUDGET_CONFIG.cacheBreakpoints,
    compactAtPressure: value.compactAtPressure ?? DEFAULT_BUDGET_CONFIG.compactAtPressure,
    autoCompact: value.autoCompact ?? DEFAULT_BUDGET_CONFIG.autoCompact,
  };
}
