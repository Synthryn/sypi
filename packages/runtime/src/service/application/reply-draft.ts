import type { RuntimeContext } from "./context.ts";
import { assistantDisplayKey } from "./transcript.ts";
import type { Admitted } from "./queued-execution.ts";
import type { ClientTurnProgress } from "../../sessions/client-turn-peer.ts";
import { notify } from "./rpc-frames.ts";

/** How often the text of a reply still streaming is saved. */
export const DRAFT_INTERVAL_MS = 3_000;

/**
 * Saves the newest streamed text at most every `DRAFT_INTERVAL_MS`, so a runtime that dies
 * mid-reply leaves it on disk. The first text is saved at once; `stop` ends the saving.
 */
export function replyDraft(write: (text: string) => void, failed?: (error: unknown) => void) {
  let latest = "";
  let savedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let reported = false;
  const flush = () => {
    timer = undefined;
    savedAt = Date.now();
    try {
      write(latest);
    } catch (error) {
      // The draft only helps after a crash; failing to save it must not end the turn.
      if (!reported) failed?.(error);
      reported = true;
    }
  };
  return {
    push(text: string): void {
      latest = text;
      if (stopped || timer !== undefined) return;
      const wait = savedAt + DRAFT_INTERVAL_MS - Date.now();
      if (wait <= 0) return flush();
      timer = setTimeout(flush, wait);
      timer.unref();
    },
    stop(): void {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

/** A running turn's streamed text: sent on, kept for late joiners, and drafted for a crash. */
export function liveReply(ctx: RuntimeContext, admitted: Admitted) {
  const { scope, profileId } = admitted.admission;
  const key = assistantDisplayKey({ ...scope, profileId: admitted.execution.profileId });
  const draft = replyDraft(
    (text) => ctx.views.saveDraft(scope, profileId, ctx.redactor.text("transcript", text)),
    (error) => ctx.reportFailure("a streaming reply is not being saved", error),
  );
  return {
    publish(
      send: (frame: Uint8Array) => boolean,
      progress: ClientTurnProgress,
      text: string,
    ): boolean {
      draft.push(text);
      ctx.partialReplies.set(key, text);
      return notify(send, "runtime.session.progress", {
        identity: progress.identity,
        submissionId: progress.submissionId,
        profileId: progress.profileId,
        execution: progress.actualExecution,
        text,
      });
    },
    stop(): void {
      draft.stop();
      ctx.partialReplies.delete(key);
    },
  };
}
