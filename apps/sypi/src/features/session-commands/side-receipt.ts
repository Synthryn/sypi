import type { SypiConfig } from "../../config/schema.ts";
import type { SideUsage } from "../../runtime/control.ts";
import { formatCount } from "../ledger/format.ts";
import { fill } from "../../text/template.ts";

/** The receipt line under a side answer; empty when the template is empty or nothing was reported. */
export function sideReceipt(
  usage: SideUsage | undefined,
  settings: SypiConfig["session"]["side"],
  locale?: string,
): string {
  if (usage === undefined || settings.receipt === "") return "";
  const count = (value: number | null) =>
    value === null ? settings.receiptUnknown : formatCount(value, locale);
  return fill(settings.receipt, {
    input: count(usage.inputTokens),
    output: count(usage.outputTokens),
    total: count(usage.totalTokens),
    cost:
      usage.costUsd === null
        ? ""
        : fill(settings.receiptCost, {
            amount: usage.costUsd.toFixed(usage.costUsd < 0.01 ? 4 : 2),
          }),
  });
}
