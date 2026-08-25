import type { SettingsModelFact } from "./settings-models.ts";

export function formatModelContextWindow(tokens: number | undefined): string | undefined {
  if (tokens === undefined || !Number.isFinite(tokens) || tokens <= 0) return undefined;
  if (tokens >= 1_000_000)
    return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}m context`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k context`;
  return `${Math.round(tokens)} context`;
}

export function formatModelCost(cost: SettingsModelFact["cost"]): string | undefined {
  if (cost === undefined || !Number.isFinite(cost.input) || !Number.isFinite(cost.output)) {
    return undefined;
  }
  if (cost.input === 0 && cost.output === 0) return "free";
  return `$${cost.input}/$${cost.output} per 1m`;
}
