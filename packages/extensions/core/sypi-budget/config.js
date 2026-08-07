/**
 * sypi-budget/config — the domain's tunables, read off the active profile.
 *
 * Read defensively against a local schema; anything missing or malformed falls
 * back to the default. The registry declares `budget` permissively, so the
 * bounds below (integer, non-negative) are still checked here.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { TOKENIZER_FAMILIES } from "@synthryn/sypi-ai";
import { DEFAULT_BREAKPOINT_LIMIT } from "./breakpoints.js";
export const DEFAULT_BUDGET_CONFIG = {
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
/** Keep only entries naming a family the estimator is actually calibrated for. */
function readFamilies(raw) {
  if (raw === undefined) return {};
  const out = {};
  for (const [model, family] of Object.entries(raw)) {
    if (TOKENIZER_FAMILIES.includes(family)) {
      out[model] = family;
    }
  }
  return out;
}
export function readBudgetConfig(ctx) {
  const raw = ctx.readScopedSettings("budget");
  if (raw === undefined) return DEFAULT_BUDGET_CONFIG;
  if (!Check(BUDGET_SCHEMA, raw)) return DEFAULT_BUDGET_CONFIG;
  const value = raw;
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
