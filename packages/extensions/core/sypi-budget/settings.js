import { readBudgetConfig } from "./config.js";
function registrationBudgetConfig(api) {
  return readBudgetConfig({
    readScopedSettings: (name) => api.readRegistrationScopedSettings(name),
  });
}
function numericChoices(current, defaults) {
  return [...new Set([...defaults, current])].map((value) => String(value));
}
function updateBudgetNumber(ctx, key, value, minimum = 0, maximum = Number.POSITIVE_INFINITY) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < minimum || number > maximum) return;
  ctx.updateScopedSettings("budget", (current) => ({ ...current, [key]: number }));
}
export function registerBudgetSettings(api) {
  if (typeof api.registerSettingsRow !== "function") return;
  api.registerSettingsRow({
    id: "extension-budget-prefix-tokens",
    tab: "context",
    group: "context budget",
    label: "sealed prefix budget",
    description: "worst-case tokens reserved for the stable prompt prefix",
    currentValue: () => String(registrationBudgetConfig(api).prefixTokens),
    values: numericChoices(registrationBudgetConfig(api).prefixTokens, [16_000, 32_000, 64_000]),
    change: (value, ctx) => updateBudgetNumber(ctx, "prefixTokens", value),
  });
  api.registerSettingsRow({
    id: "extension-budget-conversation-tokens",
    tab: "context",
    group: "context budget",
    label: "conversation budget",
    description: "worst-case tokens retained in the live conversation window",
    currentValue: () => String(registrationBudgetConfig(api).conversationTokens),
    values: numericChoices(
      registrationBudgetConfig(api).conversationTokens,
      [60_000, 120_000, 200_000],
    ),
    change: (value, ctx) => updateBudgetNumber(ctx, "conversationTokens", value),
  });
  api.registerSettingsRow({
    id: "extension-budget-reserve-output",
    tab: "context",
    group: "context budget",
    label: "reserved output tokens",
    description: "tokens held back for the model reply before context release",
    currentValue: () => String(registrationBudgetConfig(api).reserveOutputTokens),
    values: numericChoices(
      registrationBudgetConfig(api).reserveOutputTokens,
      [4_000, 8_000, 16_000],
    ),
    change: (value, ctx) => updateBudgetNumber(ctx, "reserveOutputTokens", value),
  });
  api.registerSettingsRow({
    id: "extension-budget-pressure",
    tab: "context",
    group: "context budget",
    label: "compaction pressure",
    description: "window fill ratio that asks the budget release valve to compact",
    currentValue: () => String(registrationBudgetConfig(api).compactAtPressure),
    values: numericChoices(
      registrationBudgetConfig(api).compactAtPressure,
      [0.75, 0.85, 0.9, 0.95],
    ),
    change: (value, ctx) => updateBudgetNumber(ctx, "compactAtPressure", value, 0, 1),
  });
  api.registerSettingsRow({
    id: "extension-budget-auto-compact",
    tab: "context",
    group: "context budget",
    label: "automatic budget compaction",
    description: "open the release valve automatically when context pressure is reached",
    currentValue: () => String(registrationBudgetConfig(api).autoCompact),
    values: ["true", "false"],
    change: (value, ctx) => {
      if (value === "true" || value === "false") {
        ctx.updateScopedSettings("budget", (current) => ({
          ...current,
          autoCompact: value === "true",
        }));
      }
    },
  });
  api.registerSettingsRow({
    id: "extension-budget-cache-announcements",
    tab: "context",
    group: "cache accounting",
    label: "cache receipts",
    description: "when prompt-cache state changes appear in the session",
    currentValue: () => registrationBudgetConfig(api).announceCache,
    values: ["never", "changes", "always"],
    change: (value, ctx) => {
      if (value === "never" || value === "changes" || value === "always") {
        ctx.updateScopedSettings("budget", (current) => ({ ...current, announceCache: value }));
      }
    },
  });
  api.registerSettingsRow({
    id: "extension-budget-announcements",
    tab: "context",
    group: "cache accounting",
    label: "budget receipts",
    description: "show a receipt when a prefix invalidation changes the spend estimate",
    currentValue: () => String(registrationBudgetConfig(api).announce),
    values: ["true", "false"],
    change: (value, ctx) => {
      if (value === "true" || value === "false") {
        ctx.updateScopedSettings("budget", (current) => ({
          ...current,
          announce: value === "true",
        }));
      }
    },
  });
}
