/**
 * sypi-budget/config — the domain's tunables, read off the active profile.
 *
 * Read defensively against a local schema; anything missing or malformed falls
 * back to the default. Core's `Profile` type does not declare `budget`, so the
 * field is reached through an unknown-shaped read rather than the typed record.
 */
import { Type } from "typebox";
import { Check } from "typebox/value";
import { activeProfile, readProfile } from "../../core/index.ts";

export interface BudgetConfig {
  /** Worst-case tokens the sealed prefix may spend at session start. */
  readonly prefixTokens: number;
  /** Cumulative worst-case tokens the live conversation window may hold. */
  readonly conversationTokens: number;
  /** Tokens held back from the window for the model's reply. */
  readonly reserveOutputTokens: number;
  /** Surface a receipt when a prefix-invalidation event fires. */
  readonly announce: boolean;
  /** Per-source value overrides for prefix ranking, keyed by source id. */
  readonly values: Readonly<Record<string, number>>;
}

export const DEFAULT_BUDGET_CONFIG: BudgetConfig = {
  prefixTokens: 32_000,
  conversationTokens: 120_000,
  reserveOutputTokens: 8_000,
  announce: true,
  values: {},
};

const BUDGET_SCHEMA = Type.Object({
  prefixTokens: Type.Optional(Type.Integer({ minimum: 0 })),
  conversationTokens: Type.Optional(Type.Integer({ minimum: 0 })),
  reserveOutputTokens: Type.Optional(Type.Integer({ minimum: 0 })),
  announce: Type.Optional(Type.Boolean()),
  values: Type.Optional(Type.Record(Type.String(), Type.Number())),
});

type RawBudget = {
  prefixTokens?: number;
  conversationTokens?: number;
  reserveOutputTokens?: number;
  announce?: boolean;
  values?: Record<string, number>;
};

export function readBudgetConfig(cwd: string): BudgetConfig {
  const profile = readProfile(activeProfile(cwd));
  if (profile === undefined) return DEFAULT_BUDGET_CONFIG;
  const raw = (profile as unknown as { budget?: unknown }).budget;
  if (raw === undefined) return DEFAULT_BUDGET_CONFIG;
  if (!Check(BUDGET_SCHEMA, raw)) return DEFAULT_BUDGET_CONFIG;
  const value = raw as RawBudget;
  return {
    prefixTokens: value.prefixTokens ?? DEFAULT_BUDGET_CONFIG.prefixTokens,
    conversationTokens: value.conversationTokens ?? DEFAULT_BUDGET_CONFIG.conversationTokens,
    reserveOutputTokens: value.reserveOutputTokens ?? DEFAULT_BUDGET_CONFIG.reserveOutputTokens,
    announce: value.announce ?? DEFAULT_BUDGET_CONFIG.announce,
    values: value.values ?? DEFAULT_BUDGET_CONFIG.values,
  };
}
