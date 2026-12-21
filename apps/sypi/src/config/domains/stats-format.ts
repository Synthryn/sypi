import { choiceSetting, intSetting, textSetting, type SettingUi } from "../registry.ts";

const FORMAT: Pick<SettingUi, "tab" | "group"> = { tab: "Interface", group: "Stats numbers" };

export const dayBoundary = choiceSetting({
  id: "stats.dayBoundary",
  default: "local",
  options: ["local", "utc"] as const,
  description: "Whether a day starts at local midnight or at UTC midnight.",
  ui: { ...FORMAT, label: "Day boundary" },
});
export const currencySymbol = textSetting({
  id: "stats.currencySymbol",
  default: "$",
  empty: true,
  description: "Written next to a cost.",
  ui: { ...FORMAT, label: "Currency symbol" },
});
export const symbolPosition = choiceSetting({
  id: "stats.symbolPosition",
  default: "before",
  options: ["before", "after"] as const,
  description: "Whether the currency symbol comes before or after the amount.",
  ui: { ...FORMAT, label: "Symbol position" },
});
export const currencyRate = textSetting({
  id: "stats.currencyRate",
  default: "1",
  pattern: /^\d+(\.\d+)?$/u,
  expect: "a positive number such as 0.92",
  description: "Units of your currency per US dollar; providers report dollars.",
  ui: { ...FORMAT, label: "Units per US dollar" },
});
export const costDecimals = intSetting({
  id: "stats.costDecimals",
  default: 2,
  min: 0,
  max: 8,
  description: "Decimals of a cost.",
  ui: { ...FORMAT, label: "Cost decimals" },
});
export const tokenFormat = choiceSetting({
  id: "stats.tokenFormat",
  default: "grouped",
  options: ["grouped", "compact", "plain"] as const,
  description: "12,345 (grouped), 12.3k (compact) or 12345 (plain).",
  ui: { ...FORMAT, label: "Token format" },
});
