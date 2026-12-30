import {
  neutralUsage,
  type ClientTurnUsageCall,
  type UsageReadback,
} from "../../../../packages/runtime/src/usage/reported.ts";
import type { Measured, SessionUsage } from "./control.ts";

const inputOf = (call: ClientTurnUsageCall): number | null => neutralUsage(call).inputTokens;
const outputOf = (call: ClientTurnUsageCall): number | null => neutralUsage(call).outputTokens;
const estimated = (call: ClientTurnUsageCall | undefined): boolean =>
  call !== undefined && neutralUsage(call).costUsd !== null && typeof call.costUsd !== "number";
/** Tokens the provider says it read from its cache; `null` where the call states none. */
const cacheReadOf = (call: ClientTurnUsageCall): number | null =>
  neutralUsage(call).cachedInputTokens;

/**
 * Adds up what providers reported: known when every call reported the number, estimated (a lower
 * bound) when only some did or older requests were left out, unavailable when none did.
 */
function total(values: readonly (number | null)[], what: string, truncated: boolean): Measured {
  const reported = values.filter((value): value is number => value !== null);
  if (reported.length === 0) {
    return { value: null, certainty: "unavailable", source: `no provider reported ${what}` };
  }
  const value = reported.reduce((sum, item) => sum + item, 0);
  if (reported.length === values.length && !truncated) {
    return { value, certainty: "known", source: `reported by the provider for every call` };
  }
  const older = truncated ? "; older requests are not listed" : "";
  return {
    value,
    certainty: "estimated",
    source: `at least: reported for ${reported.length} of ${values.length} calls${older}`,
  };
}

/** Reported cost, with listed prices filling in for calls whose provider states none. */
function costTotal(
  calls: readonly (ClientTurnUsageCall | undefined)[],
  truncated: boolean,
): Measured {
  const sum = total(
    calls.map((call) => (call === undefined ? null : neutralUsage(call).costUsd)),
    "a cost",
    truncated,
  );
  return sum.value === null || !calls.some(estimated)
    ? sum
    : { ...sum, certainty: "estimated", source: `estimated from listed prices; ${sum.source}` };
}

/** The session totals of the runtime's per-request usage readbacks. */
export function summarizeUsage(
  readbacks: readonly UsageReadback[],
  truncated: boolean,
): SessionUsage {
  // A readback is one turn's: each of its calls is a request, and one without readable calls still
  // counts as one, with unknown numbers.
  const calls = readbacks.flatMap((readback): (ClientTurnUsageCall | undefined)[] => {
    const available =
      readback.status === "available"
        ? readback.calls.filter((call) => call.usageStatus === "available")
        : [];
    return available.length === 0 ? [undefined] : available.map((call) => call.call);
  });
  return {
    requests: calls.length,
    input: total(
      calls.map((call) => (call === undefined ? null : inputOf(call))),
      "input tokens",
      truncated,
    ),
    output: total(
      calls.map((call) => (call === undefined ? null : outputOf(call))),
      "output tokens",
      truncated,
    ),
    cost: costTotal(calls, truncated),
    cacheRead: total(
      calls.map((call) => (call === undefined ? null : cacheReadOf(call))),
      "cache reads",
      truncated,
    ),
  };
}
