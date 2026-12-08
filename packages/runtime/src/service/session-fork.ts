import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type { ConversationFork } from "../storage/conversation-fork.ts";
import type { PrivateJournal } from "../storage/journal.ts";
import type { SessionViewStore } from "../storage/session-views.ts";

/**
 * Copies `source`'s history through one message into the new session `targetSessionId`, homed on
 * the source's profile, and saves the transcript lines that session opens with. Nothing the source
 * did is replayed: the copy has conversation text only, no effect receipts.
 */
export async function forkSession(
  deps: { readonly journal: PrivateJournal; readonly views: SessionViewStore },
  source: { readonly identity: EventHistoryIdentity; readonly profileId: string },
  request: {
    readonly targetSessionId: string;
    readonly messageId: string | null;
    readonly excerptChars: number;
    /** The library title of the new session; without one it stays untitled. */
    readonly title?: string;
  },
): Promise<ConversationFork> {
  const fork = await deps.journal.forkConversation({
    identity: source.identity,
    profileId: source.profileId,
    targetSessionId: request.targetSessionId,
    targetProfileId: source.profileId,
    messageId: request.messageId,
    excerptChars: request.excerptChars,
  });
  const identity = { ...source.identity, sessionId: request.targetSessionId };
  const scope = { runtimeId: identity.runtimeId, historyId: identity.historyId, clientId: null };
  try {
    await finishFork(deps, source, identity, fork, request.title);
  } catch (error) {
    // The journal copy is committed history and cannot be taken back; a copy without its saved
    // transcript is set aside (archived, untitled) so the library never lists it as a session.
    await deps.journal
      .updateSessionMetadata(scope, identity, "0", { title: null, pinned: false, archived: true })
      .catch(() => undefined);
    throw new Error(
      `${error instanceof Error ? error.message : "the session could not be forked"}; the partial copy was archived`,
      { cause: error },
    );
  }
  return fork;
}

/** Saves the transcript lines the forked session opens with, then its title. */
export async function finishFork(
  deps: { readonly journal: PrivateJournal; readonly views: SessionViewStore },
  source: { readonly profileId: string },
  identity: EventHistoryIdentity,
  fork: {
    readonly submissions: readonly Omit<
      ConversationFork["submissions"][number],
      "sourceSubmissionId"
    >[];
  },
  title: string | undefined,
): Promise<void> {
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
      profileId: source.profileId,
      sequence: copied.admissionSequence,
      // A user message copied without its reply reads as a run that stopped before answering.
      status: copied.assistantText === "" ? "stopped" : "completed",
      ...(copied.assistantText === "" ? {} : { text: copied.assistantText }),
      journal,
    });
    if (saved !== "saved") throw new Error("the forked transcript could not be saved");
  }
  if (title !== undefined) {
    await deps.journal.updateSessionMetadata(
      { runtimeId: identity.runtimeId, historyId: identity.historyId, clientId: null },
      identity,
      "0",
      { title, pinned: false, archived: false },
    );
  }
}

/**
 * Creates the session `targetSessionId`, homed on `source`'s profile, as the continuation of the one
 * `source` serves. No conversation is copied: the person seeds the new session with a summary of the old one. A session is listed
 * (and can be titled) only once it has a message, so the link is what ties the two before then.
 */
export async function linkHandoff(
  deps: { readonly journal: PrivateJournal },
  source: { readonly identity: EventHistoryIdentity; readonly profileId: string },
  request: { readonly targetSessionId: string; readonly excerpt: string },
): Promise<void> {
  await deps.journal.linkHandoff({
    identity: source.identity,
    targetSessionId: request.targetSessionId,
    targetProfileId: source.profileId,
    excerpt: request.excerpt,
  });
}
