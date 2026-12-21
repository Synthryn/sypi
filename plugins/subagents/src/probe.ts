import { expectChildSnapshot, type ChildWorkSnapshot } from "@synthryn/sypi/sdk/host";
import type { DelegateHost } from "./delegate.ts";

// A last paragraph that announces more work, with nothing after it, is a child that stopped early.
const INTENT =
  /^(?:okay[,.]?\s+|ok[,.]?\s+|now[,.]?\s+|next[,.]?\s+|first[,.]?\s+)?(?:i['’]ll|i will|i['’]m going to|i am going to|i need to|let me|let['’]s|going to)\b/iu;
const DONE = /\b(?:done|complete[d]?|finished|fixed|implemented|no changes|nothing to)\b/iu;
// Courtesy closers ("let me know", "I'll leave that to you") and stops that give their reason are finished answers.
const CLOSER =
  /\b(?:let me know|let me summari[sz]e|i['’]ll leave|i will leave|leave (?:it|that|this|the \w+) to you)\b/iu;
const REASON =
  /\b(?:because|since|denied|blocked|cannot|can['’]t|unable|not allowed|no access|needs? (?:your|you to|approval|access))\b/iu;

/** Why a child that reports `completed` has not finished: no answer, or an answer that ends on its next step. */
export function stoppedEarly(text: string | undefined): string | undefined {
  const body = (text ?? "").trim();
  if (body === "") return "it returned no answer";
  const last =
    body
      .split(/\n\s*\n/u)
      .at(-1)
      ?.trim() ?? "";
  if (/[:…]$|\.\.\.$/u.test(last)) return "its answer ends mid-thought";
  if (INTENT.test(last) && !DONE.test(last) && !CLOSER.test(last) && !REASON.test(last))
    return "its last words are about work it did not do";
  return undefined;
}

/**
 * A completed child that stopped early gets one nudge: revived on its own transcript when the host
 * allows it, awaited, and replaced by the continued run. Otherwise the result is flagged so the
 * parent does not trust it. A child that finished properly is returned untouched, with no note.
 */
export async function probeCompletion(input: {
  readonly host: DelegateHost;
  readonly occurrenceId: string;
  readonly parentRunId: string;
  readonly child: ChildWorkSnapshot;
  readonly revive: boolean;
  readonly settle: (childRunId: string) => Promise<ChildWorkSnapshot>;
}): Promise<{ child: ChildWorkSnapshot; note: string }> {
  const { child } = input;
  const reason = child.outcome === "completed" ? stoppedEarly(child.result?.text) : undefined;
  if (reason === undefined) return { child, note: "" };
  const flag = `Completion probe: the child reported completed but ${reason}; treat the result as unfinished.`;
  if (!input.revive) return { child, note: flag };
  try {
    const revived = expectChildSnapshot(
      await input.host.effect(input.occurrenceId, {
        kind: "child.revive",
        parentRunId: input.parentRunId,
        childRunId: child.child.execution.runId,
        awaited: true,
        text: `You stopped before finishing: ${reason}. Carry on and end with the final result, saying plainly what you did and what you could not do.`,
      }),
    );
    const next = await input.settle(revived.child.execution.runId);
    const again = next.outcome === "completed" ? stoppedEarly(next.result?.text) : undefined;
    return {
      child: next,
      note: `Completion probe: the child stopped early (${reason}) and was re-prompted once.${again === undefined ? "" : ` It still ${again}; treat the result as unfinished.`}`,
    };
  } catch {
    return { child, note: `${flag} Re-prompting it failed.` };
  }
}
