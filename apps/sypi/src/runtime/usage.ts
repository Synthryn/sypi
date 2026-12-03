import type {
  ClientTurnUsageCall,
  UsageReadback,
} from "../../../../packages/runtime/src/usage/reported.ts";
import type { Measured, SessionUsage } from "./control.ts";

const inputOf = (call: ClientTurnUsageCall): number | null =>
  "inputTokens" in call ? call.inputTokens : call.promptTokens;

const outputOf = (call: ClientTurnUsageCall): number | null =>
  "outputTokens" in call
    ? call.outputTokens
    : "completionTokens" in call
      ? call.completionTokens
      : call.candidateTokens;

const CACHE_READ_FIELDS = [
  "cacheReadInputTokens",
  "cachedInputTokens",
  "cachedContentTokens",
  "cachedPromptTokens",
] as const;

/** Tokens the provider says it read from its cache; `null` where the call states none. */
function cacheReadOf(call: ClientTurnUsageCall): number | null {
  const raw: Readonly<Record<string, unknown>> = call;
  for (const field of CACHE_READ_FIELDS) {
    const value = raw[field];
    if (typeof value === "number") return value;
  }
  return null;
}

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

/** The session totals of the runtime's per-request usage readbacks. */
export function summarizeUsage(
  readbacks: readonly UsageReadback[],
  truncated: boolean,
): SessionUsage {
  // A request without readable calls still counts: its numbers are unknown.
  const calls = readbacks.flatMap((readback): (ClientTurnUsageCall | undefined)[] => {
    const available =
      readback.status === "available"
        ? readback.calls.filter((call) => call.usageStatus === "available")
        : [];
    return available.length === 0 ? [undefined] : available.map((call) => call.call);
  });
  return {
    requests: readbacks.length,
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
    cost: total(
      calls.map((call) => call?.costUsd ?? null),
      "a cost",
      truncated,
    ),
    cacheRead: total(
      calls.map((call) => (call === undefined ? null : cacheReadOf(call))),
      "cache reads",
      truncated,
    ),
  };
}
