import type {
  ChildProgress,
  ChildWorkSnapshot,
} from "../../../../protocol/src/child-work-contract.ts";
import type { RuntimeContext } from "./context.ts";

/** What a running child is doing now; `undefined` while it is queued and once it has finished. */
export function childProgress(
  ctx: RuntimeContext,
  snapshot: ChildWorkSnapshot,
): { progress: ChildProgress } | Record<string, never> {
  const sessionId = snapshot.child.identity.sessionId;
  const started = ctx.childProgress.get(sessionId);
  if (started === undefined || snapshot.lifecycle === "terminal") return {};
  const usage = ctx.childUsage.of(sessionId);
  const intent = ctx.childIntents.get(sessionId);
  return {
    progress: {
      startedAtMs: started.startedAtMs,
      ...(intent === undefined || intent === "" ? {} : { intent: intent.slice(0, 4096) }),
      ...(started.tool === undefined ? {} : { tool: started.tool }),
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
    },
  };
}
