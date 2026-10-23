import { anthropicSubscription } from "./anthropic-subscription.ts";
import { openaiSubscription } from "./openai-subscription.ts";
import type {
  SubscriptionUsage,
  SubscriptionWindow,
} from "../../../protocol/src/subscription-usage.ts";
interface HeaderWindow {
  readonly name: SubscriptionWindow["name"];
  readonly utilization: string;
  readonly reset: string;
  readonly resetAfter?: string;
  readonly minutes?: number;
  readonly minutesHeader?: string;
}
function numeric(value: string | null): number | null {
  if (value === null || !/^\d+(?:\.\d+)?$/u.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
/** Only explicit response headers count; token usage never supplies a quota. */
export function readSubscriptionUsage(
  provider: string,
  headers: Headers,
  now = Date.now(),
): SubscriptionUsage | undefined {
  const definitions: readonly HeaderWindow[] =
    provider === "anthropic"
      ? anthropicSubscription.usageHeaders
      : provider === "openai-codex"
        ? openaiSubscription.usageHeaders
        : [];
  const windows: SubscriptionWindow[] = [];
  for (const definition of definitions) {
    const rawReset = headers.get(definition.reset);
    const epoch = numeric(rawReset);
    const after = definition.resetAfter ? numeric(headers.get(definition.resetAfter)) : null;
    const reset =
      epoch !== null
        ? epoch * 1000
        : rawReset !== null
          ? Date.parse(rawReset)
          : after !== null
            ? now + after * 1000
            : NaN;
    if (!Number.isFinite(reset) || reset < 0 || reset > 8.64e15) continue;
    const rawPercent = numeric(headers.get(definition.utilization));
    const percent =
      rawPercent === null ? null : provider === "anthropic" ? rawPercent * 100 : rawPercent;
    const minutes =
      definition.minutes ??
      (definition.minutesHeader ? numeric(headers.get(definition.minutesHeader)) : null);
    windows.push({
      name: definition.name,
      resetsAt: new Date(reset).toISOString(),
      usedPercent: percent !== null && percent >= 0 && percent <= 100 ? percent : null,
      windowMinutes:
        minutes !== null && Number.isSafeInteger(minutes) && minutes > 0 ? minutes : null,
    });
  }
  return windows.length ? { observedAt: new Date(now).toISOString(), windows } : undefined;
}
