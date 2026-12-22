import type { ChildUsage } from "../../../protocol/src/child-work-contract.ts";

interface ChildCall {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly costUsd: number | null;
}

/** Nothing is ever dropped, so a child's total stays readable after it ends. */
export function createChildUsage() {
  const byChild = new Map<string, Map<string, ChildCall>>();
  return {
    record(sessionId: string, callId: string, call: ChildCall): void {
      const calls = byChild.get(sessionId) ?? new Map<string, ChildCall>();
      calls.set(callId, call);
      byChild.set(sessionId, calls);
    },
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
    field(sessionId: string): { usage?: ChildUsage } {
      const usage = this.of(sessionId);
      return usage === undefined ? {} : { usage };
    },
  };
}
