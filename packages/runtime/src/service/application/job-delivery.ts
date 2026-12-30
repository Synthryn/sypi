import { sessionMailbox } from "../../addresses/kinds-session.ts";
import type { JobNotice } from "../../commands/jobs.ts";
import { wakeSession } from "./agent-wake.ts";
import type { RuntimeContext } from "./context.ts";
import { clientOfRun } from "./run-window.ts";

/** What the turn a finished job starts is asked; the job's own text reaches it as a labelled message. */
const JOB_WAKE_PROMPT =
  "A background command you started has news. Read it, then act on it only as it fits your task.";

/**
 * Leaves a job's news in its session's mailbox: a running turn reads it with its next request, and
 * an idle session gets a read-only turn to read it. Like any message it is labelled as the job's,
 * never the user's. False when the mailbox refused it (full, or too many messages a minute).
 */
export function deliverJobNotice(ctx: RuntimeContext, notice: JobNotice): boolean {
  const [, , sessionId] = JSON.parse(notice.sessionKey) as [string, string, string];
  try {
    ctx.runTools.addresses.inbox.post(
      sessionMailbox(sessionId),
      `job ${notice.jobId}`,
      notice.text,
      false,
      `job:${notice.jobId}`,
    );
  } catch {
    return false;
  }
  const open = [...ctx.sessions.values()].find((held) => held.identity.sessionId === sessionId);
  const going = [...ctx.activeTurns.values()].some(
    (turn) => turn.session.identity.sessionId === sessionId,
  );
  if (open !== undefined && !going)
    void wakeSession(
      ctx,
      sessionId,
      open.profile.id,
      clientOfRun(ctx, notice.scope),
      JOB_WAKE_PROMPT,
    ).catch(() => undefined);
  return true;
}
