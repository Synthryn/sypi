import type { StatsConfig } from "../../config/domains/stats.ts";

type Style = Pick<
  StatsConfig,
  "tokenFormat" | "currencySymbol" | "symbolPosition" | "currencyRate" | "costDecimals"
>;

const COMPACT = [
  [1e9, "B"],
  [1e6, "M"],
  [1e3, "k"],
] as const;

/** A token count in the configured style: 12,345, 12.3k or 12345. */
export function formatTokens(value: number, style: Pick<Style, "tokenFormat">): string {
  if (style.tokenFormat === "plain") return String(value);
  if (style.tokenFormat === "grouped") return value.toLocaleString("en-US");
  for (const [size, suffix] of COMPACT) {
    if (value >= size) return `${(value / size).toFixed(value >= size * 100 ? 0 : 1)}${suffix}`;
  }
  return String(value);
}

/** US dollars in the configured currency, symbol, position and decimals. */
export function formatCost(usd: number, style: Style): string {
  const amount = (usd * style.currencyRate).toFixed(style.costDecimals);
  return style.symbolPosition === "before"
    ? `${style.currencySymbol}${amount}`
    : `${amount}${style.currencySymbol}`;
}

/** A share as a whole percent. */
export const formatShare = (ratio: number): string => `${Math.round(ratio * 100)}%`;
