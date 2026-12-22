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

export function formatTokens(value: number, style: Pick<Style, "tokenFormat">): string {
  if (style.tokenFormat === "plain") return String(value);
  if (style.tokenFormat === "grouped") return value.toLocaleString("en-US");
  for (const [size, suffix] of COMPACT) {
    if (value >= size) return `${(value / size).toFixed(value >= size * 100 ? 0 : 1)}${suffix}`;
  }
  return String(value);
}

export function formatCost(usd: number, style: Style): string {
  const amount = (usd * style.currencyRate).toFixed(style.costDecimals);
  return style.symbolPosition === "before"
    ? `${style.currencySymbol}${amount}`
    : `${amount}${style.currencySymbol}`;
}

export const formatShare = (ratio: number): string => `${Math.round(ratio * 100)}%`;
