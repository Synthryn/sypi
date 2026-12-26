import type { ReceiptsConfig } from "../../config/domains/receipts.ts";
import type { Allowance, Receipt } from "../../runtime/saved-requests.ts";
import { fill } from "../../text/template.ts";

/** The lines that describe one call of a receipt, then the spend of the whole request. */
export function callLines(ui: ReceiptsConfig, receipt: Receipt, index: number): string[] {
  const call = receipt.calls[index];
  if (call === undefined) return [ui.noCalls];
  const value = (number: number | null): string => (number === null ? ui.unknown : String(number));
  const lines = [
    fill(ui.callHeading, { n: index + 1, total: receipt.calls.length, effect: call.effectId }),
    ...(call.reviewer === undefined
      ? []
      : [
          fill(ui.reviewer, {
            model: call.reviewer.model ?? ui.unknown,
            provider: call.reviewer.provider ?? ui.unknown,
          }),
        ]),
    fill(ui.callMeta, {
      provider: call.provider,
      request: call.request,
      outcome: call.outcome ?? ui.unknown,
      status: call.status === "available" ? call.status : ui.unknown,
      sequence: call.sequence ?? ui.unknown,
    }),
    fill(ui.spend, {
      value: call.costEstimated
        ? fill(ui.spendEstimate, { value: value(call.costUsd) })
        : value(call.costUsd),
    }),
    ...call.counts.map((count) =>
      fill(ui.field, { label: ui.fields[count.field] ?? count.field, value: value(count.value) }),
    ),
  ];
  const priced = receipt.calls.filter((entry) => entry.costUsd !== null);
  const total = priced.reduce((sum, entry) => sum + (entry.costUsd ?? 0), 0);
  const estimate = priced.some((entry) => entry.costEstimated)
    ? ` · ${ui.spendIncludesEstimate}`
    : "";
  const partial = priced.length < receipt.calls.length ? ` · ${ui.spendPartial}` : "";
  lines.push(
    `${fill(ui.spendTotal, { value: priced.length === 0 ? ui.unknown : String(total) })}${partial}${partial}${estimate}`,
  );
  return lines;
}

/**
 * The allowance line: each window with its share used, or, once its reset has passed, saying the
 * share is no longer known; always with the age of the observation.
 */
export function allowanceLine(
  ui: ReceiptsConfig,
  allowance: Allowance,
  failed: boolean,
  now: number,
): string {
  const usage = allowance.usage;
  if (usage === undefined || usage.windows.length === 0) return ui.allowanceNone;
  const windows = usage.windows
    .map((window) =>
      Date.parse(window.resetsAt) <= now
        ? fill(ui.allowancePassed, { name: window.name, resets: window.resetsAt })
        : fill(ui.allowanceWindow, {
            name: window.name,
            resets: window.resetsAt,
            used:
              window.usedPercent === null
                ? ui.allowanceUnmeasured
                : fill(ui.allowanceUsed, { percent: window.usedPercent }),
          }),
    )
    .join(" · ");
  return fill(ui.allowance, {
    account:
      allowance.account === undefined
        ? ""
        : fill(ui.allowanceAccount, { account: allowance.account }),
    observed: usage.observedAt,
    age: Math.max(0, Math.floor((now - Date.parse(usage.observedAt)) / 1000)),
    failed: failed ? ui.allowanceFailed : "",
    windows,
  });
}
