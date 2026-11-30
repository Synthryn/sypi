import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type { ConversationFork } from "../storage/conversation-fork.ts";
import type { PrivateJournal } from "../storage/journal.ts";
import type { SessionViewStore } from "../storage/session-views.ts";

/**
 * Copies `source`'s history through one message into the session `targetProfileId` (a session is the
 * profile it runs under) and saves the transcript lines that session opens with. Nothing the source
 * did is replayed: the copy has conversation text only, no effect receipts.
 */
export async function forkSession(
  deps: { readonly journal: PrivateJournal; readonly views: SessionViewStore },
  source: { readonly identity: EventHistoryIdentity; readonly profileId: string },
  request: {
    readonly targetProfileId: string;
    readonly messageId: string | null;
    readonly excerptChars: number;
    /** The library title of the new session; without one it stays untitled. */
    readonly title?: string;
  },
): Promise<ConversationFork> {
  const fork = await deps.journal.forkConversation({
    identity: source.identity,
    profileId: source.profileId,
    targetSessionId: request.targetProfileId,
    targetProfileId: request.targetProfileId,
    messageId: request.messageId,
    excerptChars: request.excerptChars,
  });
  const identity = { ...source.identity, sessionId: request.targetProfileId };
  for (const copied of fork.submissions) {
    const journal = await deps.journal.readSubmission({
      identity,
      clientId: copied.clientId,
      submissionId: copied.submissionId,
    });
    if (journal === undefined) throw new Error("the forked submission was not recorded");
    const saved = deps.views.saveSessionView({
      identity,
      clientId: copied.clientId,
      submissionId: copied.submissionId,
      profileId: request.targetProfileId,
      sequence: copied.admissionSequence,
      // A user message copied without its reply reads as a run that stopped before answering.
      status: copied.assistantText === "" ? "stopped" : "completed",
      ...(copied.assistantText === "" ? {} : { text: copied.assistantText }),
      journal,
    });
    if (saved !== "saved") throw new Error("the forked transcript could not be saved");
  }
  if (request.title !== undefined) {
    await deps.journal.updateSessionMetadata(
      { runtimeId: identity.runtimeId, historyId: identity.historyId, clientId: null },
      identity,
      "0",
      { title: request.title, pinned: false, archived: false },
    );
  }
  return fork;
}

/**
 * Records that the new session `targetProfileId` continues the one `source` serves. No conversation
 * is copied: the person seeds the new session with a summary of the old one. A session is listed
 * (and can be titled) only once it has a message, so the link is what ties the two before then.
 */
export async function linkHandoff(
  deps: { readonly journal: PrivateJournal },
  source: { readonly identity: EventHistoryIdentity },
  request: { readonly targetProfileId: string; readonly excerpt: string },
): Promise<void> {
  await deps.journal.linkHandoff({
    parentSessionId: source.identity.sessionId,
    targetSessionId: request.targetProfileId,
    excerpt: request.excerpt,
  });
}
