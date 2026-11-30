import type { ChildUsage } from "../../../protocol/src/child-work-contract.ts";

/** The counts of one provider call that a child's total sums (what `neutralUsage` returns). */
export interface ChildCall {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly costUsd: number | null;
}

/**
 * What each child's provider calls reported, by the child's session ID then call. Nothing is ever
 * dropped, so a child's total stays readable after it ends.
 */
export function createChildUsage() {
  const byChild = new Map<string, Map<string, ChildCall>>();
  return {
    /** Notes one call; noting the same `callId` again replaces it. */
    record(sessionId: string, callId: string, call: ChildCall): void {
      const calls = byChild.get(sessionId) ?? new Map<string, ChildCall>();
      calls.set(callId, call);
      byChild.set(sessionId, calls);
    },
    /** The sum over a child's calls; the cost sums only calls that reported one. `undefined` before any call. */
    of(sessionId: string): ChildUsage | undefined {
      const calls = byChild.get(sessionId);
      if (calls === undefined) return undefined;
      let [inputTokens, outputTokens, cachedInputTokens] = [0, 0, 0];
      let cost: number | undefined;
      for (const call of calls.values()) {
        inputTokens += call.inputTokens ?? 0;
        outputTokens += call.outputTokens ?? 0;
        cachedInputTokens += call.cachedInputTokens ?? 0;
        if (call.costUsd !== null) cost = (cost ?? 0) + Math.round(call.costUsd * 1e6);
      }
      return {
        inputTokens,
        outputTokens,
        cachedInputTokens,
        ...(cost === undefined ? {} : { costMicroUsd: cost }),
      };
    },
    /** `{ usage }` for a child that made calls, else `{}`, to spread into its snapshot. */
    field(sessionId: string): { usage?: ChildUsage } {
      const usage = this.of(sessionId);
      return usage === undefined ? {} : { usage };
    },
  };
}
