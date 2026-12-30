import type { ContextView, RuntimeControl } from "../runtime/control.ts";

/** What a client says when it compacted because it had nobody to ask. */
export const compactedUnasked = (view: ContextView): string =>
  `compacted the conversation without asking (${view.trigger?.replaceAll("-", " ") ?? "context limit"})`;

/**
 * Calls `answer` once for each compaction the runtime asks about; the run waits until it is decided.
 * A change told while the readback is being read is read again, so no question goes unseen. Returns
 * the unsubscribe.
 */
export function onCompactionQuestion(
  control: Pick<RuntimeControl, "context" | "onContextChanged">,
  answer: (view: ContextView) => Promise<void>,
): () => void {
  let changed = false;
  let looking = false;
  let stopped = false;
  let answered: string | undefined;
  const look = async (): Promise<void> => {
    changed = true;
    if (looking) return;
    looking = true;
    try {
      while (changed) {
        changed = false;
        const view = await control.context?.().catch(() => undefined);
        // The runtime still reports the question for a moment after its answer.
        if (stopped || view?.planId === undefined || view.planId === answered) continue;
        answered = view.planId;
        await answer(view);
      }
    } finally {
      looking = false;
    }
  };
  const unsubscribe = control.onContextChanged?.(() => void look());
  return () => {
    stopped = true;
    unsubscribe?.();
  };
}
